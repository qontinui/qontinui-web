"""Tests for Cognito-only auth: provisioning + the single verify path.

Cognito is the sole user-authentication mechanism. Two surfaces:

* ``app.services.cognito_provision.resolve_user_for_cognito_claims`` —
  provision-or-link by Cognito ``sub`` / verified email (DB-backed,
  uses the ``async_db_session`` fixture from ``conftest.py``).
* ``app.auth.config.CognitoJWTStrategy.read_token`` — the only user-token
  verifier; it delegates to the shared
  ``app.auth.cognito_user.verify_cognito_token_and_resolve_user`` helper.
  An invalid token yields ``None`` (→ 401), and a token that could not be
  checked (no signing keys, or no Cognito settings) is a 503. There is no local HS256 / password fallback.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Callable, Iterator
from contextlib import contextmanager
from typing import Any
from unittest.mock import AsyncMock, MagicMock
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi import HTTPException
from sqlalchemy import event, func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession
from starlette.requests import Request

from app.core.refusal import RefusalHTTPException
from app.models.organization import Organization, TeamMember
from app.models.user import User
from app.services import cognito_provision, organization_service
from app.services.cognito_jwks import (
    CognitoJWKSUnavailableError,
    CognitoTokenInvalidError,
)
from app.services.cognito_provision import (
    CognitoClaimError,
    resolve_user_for_cognito_claims,
)
from app.spend.router import _resolve_session_user
from tests._committing_sessions import SessionMaker, committing_sessions
from tests._unconfigured_cognito import (
    COGNITO_TOKEN,
    NOT_COGNITO_TOKENS,
    unconfigure_cognito,
)

_ISSUER = "https://cognito-idp.us-east-1.amazonaws.com/us-east-1_rgTB9dbZ1"


def _claims(**over: Any) -> dict[str, Any]:
    base = {
        "iss": _ISSUER,
        "sub": str(uuid4()),
        "email": f"cog_{uuid4().hex[:8]}@example.com",
        "email_verified": True,
        "name": "Cognito User",
    }
    base.update(over)
    return base


# ---------------------------------------------------------------------------
# Provisioning
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_provision_creates_new_user(async_db_session: AsyncSession) -> None:
    claims = _claims()
    user = await resolve_user_for_cognito_claims(async_db_session, claims)

    assert user.cognito_sub == claims["sub"]
    assert user.email == claims["email"]
    assert user.full_name == "Cognito User"
    assert user.is_active is True
    assert user.is_verified is True  # mirrors email_verified
    # No local password column exists anymore (Cognito-only).
    assert not hasattr(user, "hashed_password")


@pytest.mark.asyncio
async def test_resolve_by_existing_sub_is_idempotent(
    async_db_session: AsyncSession,
) -> None:
    claims = _claims()
    u1 = await resolve_user_for_cognito_claims(async_db_session, claims)
    # Second call with the same sub returns the same row, no duplicate.
    u2 = await resolve_user_for_cognito_claims(async_db_session, claims)
    assert u1.id == u2.id

    rows = (
        (
            await async_db_session.execute(
                select(User).where(User.cognito_sub == claims["sub"])
            )
        )
        .scalars()
        .all()
    )
    assert len(rows) == 1


@pytest.mark.asyncio
async def test_links_existing_local_user_by_verified_email(
    async_db_session: AsyncSession,
) -> None:
    email = f"local_{uuid4().hex[:8]}@example.com"
    local = User(
        id=uuid4(),
        email=email,
        username=f"local_{uuid4().hex[:8]}",
        is_active=True,
        is_verified=True,
    )
    async_db_session.add(local)
    await async_db_session.flush()

    claims = _claims(email=email)
    resolved = await resolve_user_for_cognito_claims(async_db_session, claims)

    # Same row, now linked to the Cognito sub.
    assert resolved.id == local.id
    assert resolved.cognito_sub == claims["sub"]


@pytest.mark.asyncio
async def test_unverified_email_collision_is_rejected(
    async_db_session: AsyncSession,
) -> None:
    """An UNVERIFIED Cognito email colliding with an existing account is
    rejected — neither linked (account-takeover guard) nor created (would
    violate the unique-email constraint). The strategy turns the raised
    CognitoClaimError into a 401, never a 500.
    """
    email = f"victim_{uuid4().hex[:8]}@example.com"
    local = User(
        id=uuid4(),
        email=email,
        username=f"victim_{uuid4().hex[:8]}",
        is_active=True,
        is_verified=True,
    )
    async_db_session.add(local)
    await async_db_session.flush()

    claims = _claims(email=email, email_verified=False)
    with pytest.raises(CognitoClaimError):
        await resolve_user_for_cognito_claims(async_db_session, claims)

    # The existing account is untouched (not linked).
    await async_db_session.refresh(local)
    assert local.cognito_sub is None


@pytest.mark.asyncio
async def test_unverified_email_no_collision_creates_user(
    async_db_session: AsyncSession,
) -> None:
    """An unverified email that does NOT collide still provisions a new
    user (with is_verified=False mirroring the claim)."""
    claims = _claims(email_verified=False)
    resolved = await resolve_user_for_cognito_claims(async_db_session, claims)
    assert resolved.cognito_sub == claims["sub"]
    assert resolved.is_verified is False


@pytest.mark.asyncio
async def test_missing_sub_raises(async_db_session: AsyncSession) -> None:
    with pytest.raises(CognitoClaimError):
        await resolve_user_for_cognito_claims(async_db_session, {"email": "x@y.z"})


# ---------------------------------------------------------------------------
# Provisioning under concurrency
#
# Each request gets its own session on its own connection, and commits, as in
# the app. The rows outlive the test's transaction, so each test deletes them.
# ---------------------------------------------------------------------------


async def _request(maker: SessionMaker, claims: dict[str, Any]) -> User:
    """Resolve ``claims`` as one request does: own session, commit at the end."""
    async with maker() as session:
        user = await resolve_user_for_cognito_claims(session, claims)
        await session.commit()
        return user


async def _users_with_email(maker: SessionMaker, email: str) -> list[User]:
    async with maker() as session:
        result = await session.execute(select(User).where(User.email == email))
        return list(result.scalars().all())


async def _wait_until_blocked_on_a_user_row(maker: SessionMaker) -> None:
    """Return once a locking read of ``auth.users`` waits for another session.

    Only a locking read waits on a row, so matching the start of the query is
    enough; its end, where ``FOR UPDATE`` is, may be cut off in the view.
    """
    blocked = text(
        "SELECT count(*) FROM pg_stat_activity"
        " WHERE datname = current_database() AND wait_event_type = 'Lock'"
        " AND query LIKE 'SELECT auth.users%'"
    )
    async with asyncio.timeout(30), maker() as session:
        while not await session.scalar(blocked):
            # The view is a snapshot per transaction: end it to read afresh.
            await session.rollback()
            await asyncio.sleep(0.05)


@pytest.fixture
def meet_before_insert(monkeypatch: pytest.MonkeyPatch) -> Callable[[int], None]:
    """Force the race: hold N requests until all have read "no such user".

    Username derivation runs after both reads and before the insert. Only the
    first call of each request waits, so a retry is not held.
    """

    def _arm(requests: int) -> None:
        barrier = asyncio.Barrier(requests)
        waited: set[AsyncSession] = set()
        derive = cognito_provision._derive_unique_username

        async def _derive_then_meet(
            session: AsyncSession, *, email: str | None, sub: str
        ) -> str:
            username = await derive(session, email=email, sub=sub)
            if session not in waited:
                waited.add(session)
                await asyncio.wait_for(barrier.wait(), timeout=30)
            return username

        monkeypatch.setattr(
            cognito_provision, "_derive_unique_username", _derive_then_meet
        )

    return _arm


@pytest.mark.asyncio
async def test_concurrent_first_requests_resolve_one_user(
    test_engine: AsyncEngine,
    meet_before_insert: Callable[[int], None],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A new user's parallel first requests all resolve to one account.

    Half enter at the auth strategy, as an HTTP request does, and half at the
    shared verifier, as the endpoints that authenticate for themselves do. An
    exception that leaves either is what the caller used to see as HTTP 500.
    """
    from app.auth.cognito_user import verify_cognito_token_and_resolve_user
    from app.services import cognito_jwks

    claims = _claims()
    monkeypatch.setattr(cognito_jwks.cognito_jwks_client, "_issuer", _ISSUER)
    monkeypatch.setattr(
        cognito_jwks.cognito_jwks_client,
        "verify_token",
        AsyncMock(return_value=claims),
    )
    strategy = _strategy()
    meet_before_insert(8)
    async with committing_sessions(test_engine, claims["email"]) as maker:

        async def _via_strategy() -> User:
            async with maker() as session:
                manager = _user_manager_with_session(session)
                user = await strategy.read_token("any-token", manager)
                assert user is not None
                await session.commit()
                return user

        async def _via_verifier() -> User:
            async with maker() as session:
                user = await verify_cognito_token_and_resolve_user("any-token", session)
                await session.commit()
                return user

        requests = [_via_strategy() for _ in range(4)]
        requests += [_via_verifier() for _ in range(4)]
        users = await asyncio.gather(*requests)

        rows = await _users_with_email(maker, claims["email"])
        assert len(rows) == 1
        assert {u.id for u in users} == {rows[0].id}
        assert rows[0].cognito_sub == claims["sub"]
        async with maker() as session:
            organizations = await session.scalar(
                select(func.count())
                .select_from(Organization)
                .where(Organization.owner_id == rows[0].id)
            )
        assert organizations == 1


@pytest.mark.asyncio
async def test_same_identity_committed_between_the_two_reads(
    test_engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The by-sub read misses, the winner commits, the by-email read hits.

    That row is the caller's own, so it is returned even though the email is
    unverified.
    """
    claims = _claims(email_verified=False)
    async with committing_sessions(test_engine, claims["email"]) as maker:
        winner: list[User] = []
        async with maker() as session:
            execute = session.execute
            reads = 0

            async def _execute(*args: Any, **kwargs: Any) -> Any:
                nonlocal reads
                reads += 1
                if reads == 2:
                    winner.append(await _request(maker, claims))
                return await execute(*args, **kwargs)

            monkeypatch.setattr(session, "execute", _execute)
            loser = await resolve_user_for_cognito_claims(session, claims)

        assert loser.id == winner[0].id
        assert len(await _users_with_email(maker, claims["email"])) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("second_verified", [True, False])
async def test_second_identity_is_refused_the_linked_account(
    test_engine: AsyncEngine, second_verified: bool
) -> None:
    """An account stays with its first Cognito identity.

    A verified email used to move the account to the newer ``sub``.
    """
    first = _claims()
    second = _claims(email=first["email"], email_verified=second_verified)
    async with committing_sessions(test_engine, first["email"]) as maker:
        owner = await _request(maker, first)

        with pytest.raises(CognitoClaimError):
            await _request(maker, second)

        (row,) = await _users_with_email(maker, first["email"])
        assert (row.id, row.cognito_sub) == (owner.id, first["sub"])


@pytest.mark.asyncio
async def test_two_identities_racing_for_one_email(
    test_engine: AsyncEngine, meet_before_insert: Callable[[int], None]
) -> None:
    """Exactly one of two racing identities gets the account."""
    first = _claims()
    second = _claims(email=first["email"])
    meet_before_insert(2)
    async with committing_sessions(test_engine, first["email"]) as maker:
        results = await asyncio.gather(
            _request(maker, first), _request(maker, second), return_exceptions=True
        )

        winners = [r for r in results if isinstance(r, User)]
        losers = [r for r in results if not isinstance(r, User)]
        assert len(winners) == 1, results
        assert [type(r) for r in losers] == [CognitoClaimError]
        (row,) = await _users_with_email(maker, first["email"])
        assert (row.id, row.cognito_sub) == (winners[0].id, winners[0].cognito_sub)


@pytest.mark.asyncio
async def test_two_identities_racing_to_link_one_account(
    test_engine: AsyncEngine,
) -> None:
    """The second identity waits for the first link, then is refused.

    Without the row lock both read the account as unlinked, and the later
    link overwrites the earlier one.
    """
    first = _claims()
    second = _claims(email=first["email"])
    async with committing_sessions(test_engine, first["email"]) as maker:
        async with maker() as setup:
            setup.add(
                User(
                    id=uuid4(),
                    email=first["email"],
                    username=f"local_{uuid4().hex[:8]}",
                    is_active=True,
                    is_verified=True,
                )
            )
            await setup.commit()

        async with maker() as linking:
            await resolve_user_for_cognito_claims(linking, first)
            waiting = asyncio.create_task(_request(maker, second))
            await _wait_until_blocked_on_a_user_row(maker)
            await linking.commit()

        with pytest.raises(CognitoClaimError):
            await asyncio.wait_for(waiting, timeout=30)
        (row,) = await _users_with_email(maker, first["email"])
        assert row.cognito_sub == first["sub"]


async def _add_unlinked_user(maker: SessionMaker, email: str) -> User:
    async with maker() as session:
        user = User(
            id=uuid4(),
            email=email,
            username=f"local_{uuid4().hex[:8]}",
            is_active=True,
            is_verified=True,
        )
        session.add(user)
        await session.commit()
        return user


@pytest.mark.asyncio
async def test_parallel_requests_of_one_identity_link_an_existing_account(
    test_engine: AsyncEngine,
) -> None:
    """The second request waits for the link, then gets the same account."""
    claims = _claims()
    async with committing_sessions(test_engine, claims["email"]) as maker:
        account = await _add_unlinked_user(maker, claims["email"])

        async with maker() as linking:
            linked = await resolve_user_for_cognito_claims(linking, claims)
            waiting = asyncio.create_task(_request(maker, claims))
            await _wait_until_blocked_on_a_user_row(maker)
            await linking.commit()

        waited = await asyncio.wait_for(waiting, timeout=30)
        assert linked.id == waited.id == account.id
        (row,) = await _users_with_email(maker, claims["email"])
        assert row.cognito_sub == claims["sub"]


@pytest.mark.asyncio
async def test_link_that_loses_the_sub_is_undone(
    test_engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The identity got another account between the by-sub read and the link.

    The link hits the unique ``cognito_sub``. The retry returns the account
    that has it, and the one we tried to link stays unlinked.
    """
    claims = _claims()
    elsewhere = _claims(sub=claims["sub"])
    async with committing_sessions(
        test_engine, claims["email"], elsewhere["email"]
    ) as maker:
        await _add_unlinked_user(maker, claims["email"])
        winner: list[User] = []
        async with maker() as session:
            execute = session.execute
            reads = 0

            async def _execute(*args: Any, **kwargs: Any) -> Any:
                nonlocal reads
                reads += 1
                if reads == 2:
                    winner.append(await _request(maker, elsewhere))
                return await execute(*args, **kwargs)

            monkeypatch.setattr(session, "execute", _execute)
            resolved = await resolve_user_for_cognito_claims(session, claims)
            await session.commit()

        assert resolved.id == winner[0].id
        (row,) = await _users_with_email(maker, claims["email"])
        assert row.cognito_sub is None


@pytest.mark.asyncio
async def test_only_a_unique_violation_is_retried(
    async_db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A NOT NULL violation is a defect, not a lost race: it is raised at once."""
    no_username = AsyncMock(return_value=None)
    monkeypatch.setattr(cognito_provision, "_derive_unique_username", no_username)

    with pytest.raises(IntegrityError):
        await resolve_user_for_cognito_claims(async_db_session, _claims())

    assert no_username.await_count == 1


@pytest.mark.asyncio
async def test_two_users_racing_for_one_username(
    test_engine: AsyncEngine, meet_before_insert: Callable[[int], None]
) -> None:
    """Different users with the same email local-part both get an account."""
    local_part = f"same_{uuid4().hex[:8]}"
    first = _claims(email=f"{local_part}@one.example.com")
    second = _claims(email=f"{local_part}@two.example.com")
    meet_before_insert(2)
    async with committing_sessions(
        test_engine, first["email"], second["email"]
    ) as maker:
        users = await asyncio.gather(_request(maker, first), _request(maker, second))

        assert [u.email for u in users] == [first["email"], second["email"]]
        assert len({u.id for u in users}) == 2
        assert len({u.username for u in users}) == 2


# ---------------------------------------------------------------------------
# The personal organization cannot be created
#
# The user and the organization share one commit, so a failure leaves neither.
# The request must then fail: a returned user would have no row. The failures
# are forced in the database, so the rollback under test is a real one.
# ---------------------------------------------------------------------------


@pytest.fixture
def service_log(monkeypatch: pytest.MonkeyPatch) -> MagicMock:
    log = MagicMock()
    monkeypatch.setattr(organization_service, "logger", log)
    return log


def _assert_insert_failed(service_log: MagicMock, table: str) -> None:
    """The bootstrap failed on the insert the test broke, not on something else."""
    (call,) = service_log.error.call_args_list
    assert call.args == ("personal_org_creation_failed",)
    assert call.kwargs["error_type"] == "IntegrityError"
    assert f'table "{table}"' in call.kwargs["error"]


def _fail_organization_inserts(
    monkeypatch: pytest.MonkeyPatch, *, times: int | None = None
) -> list[UUID]:
    """Break the NOT NULL ``name`` of the first ``times`` inserts (all if None).

    Returns the ids of the users whose insert was broken, filled as they fail.
    """
    service = organization_service.organization_service
    generate = service._generate_personal_org_name
    broken: list[UUID] = []

    def _name(user: User) -> str | None:
        if times is not None and len(broken) >= times:
            return generate(user)
        broken.append(user.id)
        return None

    monkeypatch.setattr(service, "_generate_personal_org_name", _name)
    return broken


@contextmanager
def _failing_membership_inserts() -> Iterator[list[UUID]]:
    """Point new memberships at a user that does not exist (foreign key)."""
    broken: list[UUID] = []

    def _before_insert(_mapper: Any, _connection: Any, target: TeamMember) -> None:
        broken.append(target.user_id)
        target.user_id = uuid4()

    event.listen(TeamMember, "before_insert", _before_insert)
    try:
        yield broken
    finally:
        event.remove(TeamMember, "before_insert", _before_insert)


def _assert_retryable_503(exc: BaseException) -> None:
    assert isinstance(exc, HTTPException), repr(exc)
    assert exc.status_code == 503
    assert exc.headers == {"Retry-After": "5"}


async def _organizations_for(maker: SessionMaker, user_id: UUID) -> int:
    """Organizations made for ``user_id``, by slug: it needs no user row."""
    async with maker() as session:
        count = await session.scalar(
            select(func.count())
            .select_from(Organization)
            .where(Organization.slug == f"user-{user_id}")
        )
    return count or 0


async def _assert_one_account(maker: SessionMaker, claims: dict[str, Any]) -> User:
    """One user, and one organization that the user owns and belongs to."""
    (row,) = await _users_with_email(maker, claims["email"])
    async with maker() as session:
        organizations = (
            await session.scalars(
                select(Organization).where(Organization.owner_id == row.id)
            )
        ).all()
        members = (
            await session.scalars(
                select(TeamMember.organization_id).where(TeamMember.user_id == row.id)
            )
        ).all()
    assert [o.id for o in organizations] == list(members)
    assert len(organizations) == 1
    return row


@pytest.mark.asyncio
async def test_failed_organization_insert_fails_the_request_and_a_retry_heals(
    test_engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
    service_log: MagicMock,
) -> None:
    claims = _claims()
    async with committing_sessions(test_engine, claims["email"]) as maker:
        with monkeypatch.context() as patch:
            broken = _fail_organization_inserts(patch)
            with pytest.raises(HTTPException) as failure:
                await _request(maker, claims)

        _assert_retryable_503(failure.value)
        _assert_insert_failed(service_log, "organizations")
        assert await _users_with_email(maker, claims["email"]) == []
        (attempted,) = broken
        assert await _organizations_for(maker, attempted) == 0

        healed = await _request(maker, claims)
        assert (await _assert_one_account(maker, claims)).id == healed.id


@pytest.mark.asyncio
async def test_failed_membership_insert_fails_the_request_and_a_retry_heals(
    test_engine: AsyncEngine, service_log: MagicMock
) -> None:
    claims = _claims()
    async with committing_sessions(test_engine, claims["email"]) as maker:
        with _failing_membership_inserts() as broken:
            with pytest.raises(HTTPException) as failure:
                await _request(maker, claims)

        _assert_retryable_503(failure.value)
        _assert_insert_failed(service_log, "team_members")
        assert await _users_with_email(maker, claims["email"]) == []
        (attempted,) = broken
        assert await _organizations_for(maker, attempted) == 0

        healed = await _request(maker, claims)
        assert (await _assert_one_account(maker, claims)).id == healed.id


@pytest.mark.asyncio
async def test_failure_after_the_commit_keeps_the_account_for_the_retry(
    test_engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The rows are saved but the request fails; the next one finds them."""
    claims = _claims()
    async with committing_sessions(test_engine, claims["email"]) as maker:
        refresh = AsyncMock(side_effect=ConnectionError("lost after the commit"))
        with monkeypatch.context() as patch:
            patch.setattr(AsyncSession, "refresh", refresh)
            with pytest.raises(HTTPException) as failure:
                await _request(maker, claims)

        _assert_retryable_503(failure.value)
        refresh.assert_awaited_once()
        saved = await _assert_one_account(maker, claims)

        assert (await _request(maker, claims)).id == saved.id
        await _assert_one_account(maker, claims)


@pytest.mark.asyncio
async def test_parallel_request_provisions_when_the_first_bootstrap_fails(
    test_engine: AsyncEngine,
    meet_before_insert: Callable[[int], None],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The waiting request must not see a user without an organization.

    That holds only while the user and the organization share one commit.
    """
    claims = _claims()
    meet_before_insert(2)
    _fail_organization_inserts(monkeypatch, times=1)
    async with committing_sessions(test_engine, claims["email"]) as maker:
        results = await asyncio.gather(
            _request(maker, claims), _request(maker, claims), return_exceptions=True
        )

        (user,) = [r for r in results if isinstance(r, User)]
        (failure,) = [r for r in results if isinstance(r, BaseException)]
        _assert_retryable_503(failure)
        assert (await _assert_one_account(maker, claims)).id == user.id


def _accept_any_token(monkeypatch: pytest.MonkeyPatch, claims: dict[str, Any]) -> None:
    from app.services import cognito_jwks

    monkeypatch.setattr(cognito_jwks.cognito_jwks_client, "_issuer", _ISSUER)
    monkeypatch.setattr(
        cognito_jwks.cognito_jwks_client,
        "verify_token",
        AsyncMock(return_value=claims),
    )


async def _enter_by_strategy(maker: SessionMaker, token: str = "any-token") -> Any:
    async with maker() as session:
        manager = _user_manager_with_session(session)
        return await _strategy().read_token(token, manager)


async def _enter_by_registry(maker: SessionMaker, token: str = "any-token") -> Any:
    from app.api.v1.endpoints.agent_registry import get_registry_user

    headers = [(b"authorization", f"Bearer {token}".encode())]
    return await get_registry_user(Request({"type": "http", "headers": headers}))


async def _enter_by_spend(maker: SessionMaker, token: str = "any-token") -> Any:
    from app.spend.router import _resolve_session_user

    async with maker() as session:
        return await _resolve_session_user(token, session)


async def _enter_by_websocket(maker: SessionMaker, token: str = "any-token") -> Any:
    from app.api.deps import get_current_user_from_ws

    return await get_current_user_from_ws(token)


_ENTRY_POINTS = [
    _enter_by_strategy,
    _enter_by_registry,
    _enter_by_spend,
    _enter_by_websocket,
]


@pytest.mark.asyncio
@pytest.mark.parametrize("enter", _ENTRY_POINTS)
async def test_no_entry_point_reports_a_failed_bootstrap_as_a_bad_token(
    test_engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch, enter: Callable[..., Any]
) -> None:
    """The token is valid: a 401 would tell the user to sign in again.

    For WebSockets this covers the shared helper only. How the routes close on
    its 503 is covered by ``test_ws_auth_failure.py``.
    """
    claims = _claims()
    _accept_any_token(monkeypatch, claims)
    _fail_organization_inserts(monkeypatch)
    async with committing_sessions(test_engine, claims["email"]) as maker:
        # agent_registry binds the name at import, deps imports it per call.
        monkeypatch.setattr(
            "app.api.v1.endpoints.agent_registry.AsyncSessionLocal", maker
        )
        monkeypatch.setattr("app.db.session.AsyncSessionLocal", maker)

        with pytest.raises(HTTPException) as failure:
            await enter(maker)

        _assert_retryable_503(failure.value)


def _fail_every_check(monkeypatch: pytest.MonkeyPatch, error: Exception) -> None:
    from app.services import cognito_jwks

    client = cognito_jwks.cognito_jwks_client
    monkeypatch.setattr(client, "_issuer", _ISSUER)
    monkeypatch.setattr(client, "verify_token", AsyncMock(side_effect=error))


@pytest.mark.asyncio
@pytest.mark.parametrize("enter", _ENTRY_POINTS)
async def test_no_entry_point_reports_unreadable_keys_as_a_bad_token(
    test_engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch, enter: Callable[..., Any]
) -> None:
    """The token was never checked: a 401 would end the user's session."""
    _fail_every_check(monkeypatch, CognitoJWKSUnavailableError("timeout"))
    async with committing_sessions(test_engine, "nobody@example.com") as maker:
        with pytest.raises(RefusalHTTPException) as failure:
            await enter(maker)

    assert failure.value.status_code == 503
    assert failure.value.headers == {"Retry-After": "10"}
    assert failure.value.refusal.discriminator == "cognito_sign_in_unavailable"


@pytest.mark.asyncio
@pytest.mark.parametrize("enter", _ENTRY_POINTS)
async def test_every_entry_point_still_refuses_an_invalid_token(
    test_engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch, enter: Callable[..., Any]
) -> None:
    _fail_every_check(monkeypatch, CognitoTokenInvalidError("bad signature"))
    async with committing_sessions(test_engine, "nobody@example.com") as maker:
        if enter in (_enter_by_strategy, _enter_by_spend):
            assert await enter(maker) is None
            return
        with pytest.raises(HTTPException) as failure:
            await enter(maker)
    assert failure.value.status_code == 401


@pytest.mark.asyncio
async def test_unreadable_keys_over_http(
    async_db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.db.session import get_async_db
    from app.main import app

    _fail_every_check(monkeypatch, CognitoJWKSUnavailableError("timeout"))
    monkeypatch.setitem(
        app.dependency_overrides, get_async_db, lambda: async_db_session
    )
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        response = await client.get(
            "/api/v1/users/me", headers={"Authorization": "Bearer any-token"}
        )
    assert response.status_code == 503, response.text
    assert response.headers["Retry-After"] == "10"
    assert response.json()["refusal"]["discriminator"] == "cognito_sign_in_unavailable"


@pytest.mark.asyncio
async def test_linking_an_identity_whose_keys_cannot_be_read_is_retryable(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.api.v1.endpoints.auth import identities

    _fail_every_check(monkeypatch, CognitoJWKSUnavailableError("timeout"))
    with pytest.raises(HTTPException) as failure:
        await identities.link_identity(
            body=identities.LinkRequest(id_token="any-token"),
            db=MagicMock(),
            current_user=MagicMock(),
        )
    assert failure.value.status_code == 503
    assert failure.value.headers == {"Retry-After": "10"}


# ---------------------------------------------------------------------------
# A server without Cognito settings
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("enter", _ENTRY_POINTS)
async def test_no_entry_point_reports_a_missing_configuration_as_a_bad_token(
    test_engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch, enter: Callable[..., Any]
) -> None:
    """A deployment fault: a 401 would sign every user out."""
    cognito = unconfigure_cognito(monkeypatch)
    log = MagicMock()
    monkeypatch.setattr("app.auth.cognito_user.logger", log)
    async with committing_sessions(test_engine, "nobody@example.com") as maker:
        with pytest.raises(RefusalHTTPException) as failure:
            await enter(maker, COGNITO_TOKEN)

    assert failure.value.status_code == 503
    assert failure.value.headers == {"Retry-After": "10"}
    assert failure.value.refusal.discriminator == "cognito_sign_in_unavailable"
    log.error.assert_called_once()
    assert log.error.call_args.args == ("cognito_not_configured",)
    assert cognito.fetches == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("token", NOT_COGNITO_TOKENS.values(), ids=NOT_COGNITO_TOKENS)
@pytest.mark.parametrize("enter", _ENTRY_POINTS)
async def test_an_unconfigured_server_still_refuses_what_is_not_a_cognito_token(
    test_engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
    enter: Callable[..., Any],
    token: str,
) -> None:
    """Fails closed, and a route that also takes device tokens tries it there."""
    cognito = unconfigure_cognito(monkeypatch)
    async with committing_sessions(test_engine, "nobody@example.com") as maker:
        if enter in (_enter_by_strategy, _enter_by_spend):
            assert await enter(maker, token) is None
        else:
            with pytest.raises(HTTPException) as failure:
                await enter(maker, token)
            assert failure.value.status_code == 401
    assert cognito.fetches == 0


@pytest.mark.asyncio
async def test_an_unconfigured_server_answers_503_for_a_cognito_token(
    async_db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.db.session import get_async_db
    from app.main import app

    cognito = unconfigure_cognito(monkeypatch)
    monkeypatch.setitem(
        app.dependency_overrides, get_async_db, lambda: async_db_session
    )
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        response = await client.get(
            "/api/v1/users/me", headers={"Authorization": f"Bearer {COGNITO_TOKEN}"}
        )
    assert response.status_code == 503, response.text
    assert response.headers["Retry-After"] == "10"
    assert response.json()["refusal"]["discriminator"] == "cognito_sign_in_unavailable"
    assert cognito.fetches == 0


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("token", "status_code", "headers"),
    [
        (COGNITO_TOKEN, 503, {"Retry-After": "10"}),
        *((token, 400, None) for token in NOT_COGNITO_TOKENS.values()),
    ],
    ids=["cognito", *NOT_COGNITO_TOKENS],
)
async def test_linking_an_identity_on_an_unconfigured_server(
    monkeypatch: pytest.MonkeyPatch,
    token: str,
    status_code: int,
    headers: dict[str, str] | None,
) -> None:
    from app.api.v1.endpoints.auth import identities

    cognito = unconfigure_cognito(monkeypatch)
    with pytest.raises(HTTPException) as failure:
        await identities.link_identity(
            body=identities.LinkRequest(id_token=token),
            db=MagicMock(),
            current_user=MagicMock(),
        )
    assert failure.value.status_code == status_code
    assert failure.value.headers == headers
    assert cognito.fetches == 0


@pytest.mark.asyncio
async def test_failed_bootstrap_over_http(
    test_engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The browser gets a readable 503: typed body, Retry-After and CORS."""
    from app.db.session import get_async_db
    from app.main import app, origins

    claims = _claims()
    _accept_any_token(monkeypatch, claims)
    _fail_organization_inserts(monkeypatch)
    origin = str(origins[0])
    async with committing_sessions(test_engine, claims["email"]) as maker:

        async def _db() -> AsyncIterator[AsyncSession]:
            async with maker() as session:
                yield session

        monkeypatch.setitem(app.dependency_overrides, get_async_db, _db)
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(
            transport=transport, base_url="http://test"
        ) as client:
            response = await client.get(
                "/api/v1/users/me",
                headers={"Authorization": "Bearer any-token", "Origin": origin},
            )

        assert response.status_code == 503, response.text
        assert response.headers["Retry-After"] == "5"
        assert response.headers["Access-Control-Allow-Origin"] == origin
        refusal = response.json()["refusal"]
        assert refusal["discriminator"] == "account_provisioning_failed"
        assert await _users_with_email(maker, claims["email"]) == []


# ---------------------------------------------------------------------------
# The single Cognito verify path (CognitoJWTStrategy)
# ---------------------------------------------------------------------------


def _strategy():
    from app.auth import config as auth_config

    # secret is unused — the strategy never decodes locally.
    return auth_config.CognitoJWTStrategy(secret="x" * 32, lifetime_seconds=3600)


def _user_manager_with_session(session: AsyncSession) -> MagicMock:
    """A fastapi-users user_manager mock exposing a real SQLAlchemy
    user_db.session so the shared helper can provision against it."""
    from fastapi_users_db_sqlalchemy import SQLAlchemyUserDatabase

    user_db = MagicMock(spec=SQLAlchemyUserDatabase)
    user_db.session = session
    manager = MagicMock()
    manager.user_db = user_db
    return manager


@pytest.mark.asyncio
async def test_strategy_resolves_valid_cognito_token(
    monkeypatch, async_db_session: AsyncSession
) -> None:
    """A verifiable Cognito token resolves to a provisioned User via the
    one shared verify+provision helper."""
    from app.services import cognito_jwks

    claims = _claims()
    monkeypatch.setattr(cognito_jwks.cognito_jwks_client, "_issuer", _ISSUER)
    monkeypatch.setattr(
        cognito_jwks.cognito_jwks_client,
        "verify_token",
        AsyncMock(return_value=claims),
    )

    strategy = _strategy()
    manager = _user_manager_with_session(async_db_session)
    result = await strategy.read_token("any-token", manager)

    assert result is not None
    assert result.cognito_sub == claims["sub"]
    assert result.email == claims["email"]


@pytest.mark.asyncio
async def test_strategy_returns_none_on_invalid_token(monkeypatch) -> None:
    """A token that fails Cognito verification yields None (→ 401), never
    an exception that escapes the dependency. There is NO local fallback."""
    from app.services import cognito_jwks
    from app.services.cognito_jwks import CognitoTokenInvalidError

    monkeypatch.setattr(cognito_jwks.cognito_jwks_client, "_issuer", _ISSUER)

    async def _raise(token):  # noqa: ANN001
        raise CognitoTokenInvalidError("bad sig")

    monkeypatch.setattr(
        cognito_jwks.cognito_jwks_client, "verify_token", AsyncMock(side_effect=_raise)
    )

    strategy = _strategy()
    result = await strategy.read_token("bad-token", MagicMock())
    assert result is None


@pytest.mark.asyncio
async def test_spend_lets_the_503_for_unreadable_keys_through(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Not ``None``: that is a 401, and the token was never checked."""
    _fail_every_check(monkeypatch, CognitoJWKSUnavailableError("timeout"))

    with pytest.raises(HTTPException) as failure:
        await _resolve_session_user("some-token", MagicMock())
    assert failure.value.status_code == 503


@pytest.mark.asyncio
async def test_strategy_returns_none_on_missing_token() -> None:
    strategy = _strategy()
    assert await strategy.read_token(None, MagicMock()) is None
