"""Tests for Cognito-only auth: provisioning + the single verify path.

Cognito is the sole user-authentication mechanism. Two surfaces:

* ``app.services.cognito_provision.resolve_user_for_cognito_claims`` —
  provision-or-link by Cognito ``sub`` / verified email (DB-backed,
  uses the ``async_db_session`` fixture from ``conftest.py``).
* ``app.auth.config.CognitoJWTStrategy.read_token`` — the only user-token
  verifier; it delegates to the shared
  ``app.auth.cognito_user.verify_cognito_token_and_resolve_user`` helper.
  An invalid / unverifiable token yields ``None`` (→ 401). There is no
  local HS256 / password fallback.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from typing import Any
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from sqlalchemy import delete, func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.models.organization import Organization
from app.models.user import User
from app.services import cognito_provision
from app.services.cognito_provision import (
    CognitoClaimError,
    resolve_user_for_cognito_claims,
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

SessionMaker = async_sessionmaker[AsyncSession]


@asynccontextmanager
async def _committing_sessions(
    engine: AsyncEngine, *emails: str
) -> AsyncIterator[SessionMaker]:
    """A session factory; deletes the users of ``emails`` afterwards."""
    maker = async_sessionmaker(engine, expire_on_commit=False)
    try:
        yield maker
    finally:
        async with maker() as cleanup:
            ids = select(User.id).where(User.email.in_(emails))
            # Organization.owner_id has no cascade: organizations go first.
            await cleanup.execute(
                delete(Organization).where(Organization.owner_id.in_(ids))
            )
            await cleanup.execute(delete(User).where(User.email.in_(emails)))
            await cleanup.commit()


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
    async with _committing_sessions(test_engine, claims["email"]) as maker:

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
    async with _committing_sessions(test_engine, claims["email"]) as maker:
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
    async with _committing_sessions(test_engine, first["email"]) as maker:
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
    async with _committing_sessions(test_engine, first["email"]) as maker:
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
    async with _committing_sessions(test_engine, first["email"]) as maker:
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
    async with _committing_sessions(test_engine, claims["email"]) as maker:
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
    async with _committing_sessions(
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
    async with _committing_sessions(
        test_engine, first["email"], second["email"]
    ) as maker:
        users = await asyncio.gather(_request(maker, first), _request(maker, second))

        assert [u.email for u in users] == [first["email"], second["email"]]
        assert len({u.id for u in users}) == 2
        assert len({u.username for u in users}) == 2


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
async def test_strategy_returns_none_when_cognito_not_configured(monkeypatch) -> None:
    """If Cognito is not configured the strategy authenticates no one
    (fails closed → None), rather than falling back to any local path."""
    from app.services import cognito_jwks

    # Empty issuer → ``configured`` is False.
    monkeypatch.setattr(cognito_jwks.cognito_jwks_client, "_issuer", "")

    strategy = _strategy()
    result = await strategy.read_token("some-token", MagicMock())
    assert result is None


@pytest.mark.asyncio
async def test_strategy_returns_none_on_missing_token() -> None:
    strategy = _strategy()
    assert await strategy.read_token(None, MagicMock()) is None
