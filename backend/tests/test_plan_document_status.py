"""The plan library's own word for a plan: the query, and the service around it.

``crud.work_artifact.latest_status_by_work_unit_slug`` answers for many plans
with one statement. Several documents can hold one plan, and then the one
created last counts, as in the library's own list. A document without a link
speaks for the plan of its own name. ``services.plan_document_status`` asks for
the caller's organization and keeps two things apart that look alike: the
library has no document for a plan, and the library could not be read.

Which document counts is tested against PostgreSQL. The compiled statement is
checked as well, so a machine without a database still sees a broken rule.
"""

from __future__ import annotations

from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import UUID, uuid4

import pytest
from sqlalchemy.dialects import postgresql
from sqlalchemy.ext.asyncio import AsyncSession

from app.crud import work_artifact as crud
from app.models.organization import Organization
from app.models.work_artifact import WorkArtifact

_MONDAY = datetime(2026, 11, 30, 8, 0, tzinfo=UTC)
_DAY = timedelta(days=1)


def _name(stem: str) -> str:
    """A plan name that no other test uses."""
    return f"{stem}-{uuid4().hex[:10]}"


def _document(
    plan: str,
    status: str,
    *,
    org_id: UUID | None = None,
    kind: str = "plan",
    source_repo: str | None = None,
    updated_at: datetime = _MONDAY,
    created_at: datetime = _MONDAY,
    artifact_id: UUID | None = None,
) -> WorkArtifact:
    """One document of the library for ``plan``."""
    return WorkArtifact(
        id=artifact_id or uuid4(),
        organization_id=org_id,
        kind=kind,
        slug=plan,
        work_unit_slug=plan,
        title=plan,
        status=status,
        body="",
        content_sha256="0" * 64,
        source_repo=source_repo,
        created_at=created_at,
        updated_at=updated_at,
    )


# ---------------------------------------------------------------------------
# The statement, without a database
# ---------------------------------------------------------------------------


class _Recorder:
    """A session that keeps every statement and answers with no rows."""

    def __init__(self) -> None:
        self.statements: list[Any] = []

    async def execute(self, statement: Any) -> Any:
        self.statements.append(statement)
        return MagicMock(all=MagicMock(return_value=[]))


@pytest.mark.asyncio
class TestTheStatement:
    async def test_it_keeps_one_row_per_plan_and_the_newest_comes_first(self) -> None:
        db = _Recorder()
        await crud.latest_status_by_work_unit_slug(
            db,  # type: ignore[arg-type]
            org_id=None,
            slugs=["a", "b"],
            kind="plan",
        )

        [statement] = db.statements
        sql = " ".join(str(statement.compile(dialect=postgresql.dialect())).split())
        plan = (
            "coalesce(agent.work_artifacts.work_unit_slug, agent.work_artifacts.slug)"
        )
        assert f"SELECT DISTINCT ON ({plan})" in sql
        assert sql.partition(" ORDER BY ")[2] == (
            f"{plan}, "
            "agent.work_artifacts.work_unit_slug IS NULL, "
            "agent.work_artifacts.created_at DESC, "
            "agent.work_artifacts.id DESC"
        )

    async def test_many_plans_cost_one_statement(self) -> None:
        db = _Recorder()
        await crud.latest_status_by_work_unit_slug(
            db,  # type: ignore[arg-type]
            org_id=None,
            slugs=[f"plan-{n}" for n in range(500)],
            kind="plan",
        )
        assert len(db.statements) == 1

    async def test_no_plans_ask_nothing(self) -> None:
        db = _Recorder()
        found = await crud.latest_status_by_work_unit_slug(
            db,  # type: ignore[arg-type]
            org_id=None,
            slugs=[],
            kind="plan",
        )
        assert found == {}
        assert db.statements == []


# ---------------------------------------------------------------------------
# The query against PostgreSQL
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
class TestTheQueryAgainstPostgres:
    async def _statuses(
        self,
        db: AsyncSession,
        documents: Sequence[WorkArtifact],
        plans: Sequence[str],
        *,
        org_id: UUID | None = None,
        kind: str = "plan",
    ) -> dict[str, str]:
        """Store ``documents`` in this order, then ask for ``plans``."""
        for document in documents:
            db.add(document)
            await db.flush()
        return await crud.latest_status_by_work_unit_slug(
            db, org_id=org_id, slugs=plans, kind=kind
        )

    async def test_a_known_plan_has_its_word_and_an_unknown_one_is_absent(
        self, async_db_session: AsyncSession
    ) -> None:
        known, other, unknown = _name("known"), _name("other"), _name("unknown")
        found = await self._statuses(
            async_db_session,
            [_document(known, "SHIPPED 2026-12-30"), _document(other, "VETTED")],
            [known, unknown],
        )
        # `other` was not asked for, so it is not in the answer either.
        assert found == {known: "SHIPPED 2026-12-30"}

    @pytest.mark.parametrize("stored_first", ["the older", "the newer"])
    async def test_of_two_documents_the_one_created_last_counts(
        self, async_db_session: AsyncSession, stored_first: str
    ) -> None:
        """A page shows the text of the first document in the library's list."""
        plan = _name("two-rows")
        low, high = sorted([uuid4(), uuid4()])
        # Everything but the time it was created points to the older one: it
        # was written again later and has the larger id.
        older = _document(
            plan,
            "DRAFT",
            source_repo="repo-a",
            updated_at=_MONDAY + 3 * _DAY,
            created_at=_MONDAY,
            artifact_id=high,
        )
        newer = _document(
            plan,
            "SHIPPED 2026-12-30",
            source_repo="repo-b",
            updated_at=_MONDAY + _DAY,
            created_at=_MONDAY + _DAY,
            artifact_id=low,
        )
        pair = [older, newer] if stored_first == "the older" else [newer, older]
        found = await self._statuses(async_db_session, pair, [plan])
        assert found == {plan: "SHIPPED 2026-12-30"}
        listed, _ = await crud.list_artifacts(
            async_db_session, org_id=None, kind="plan", work_unit_slug=plan, limit=1
        )
        assert [d.status for d in listed] == ["SHIPPED 2026-12-30"]

    async def test_a_document_without_a_link_speaks_for_the_plan_of_its_name(
        self, async_db_session: AsyncSession
    ) -> None:
        """The scanner writes the link. A document sent by hand may lack it."""
        plan = _name("no-link")
        document = _document(plan, "SHIPPED 2026-12-30")
        document.work_unit_slug = None
        found = await self._statuses(async_db_session, [document], [plan])
        assert found == {plan: "SHIPPED 2026-12-30"}

    async def test_a_linked_document_wins_over_one_that_only_has_the_name(
        self, async_db_session: AsyncSession
    ) -> None:
        plan = _name("link-wins")
        linked = _document(plan, "VETTED", source_repo="repo-a")
        linked.slug = _name("another-file-name")
        only_the_name = _document(
            plan, "DRAFT", source_repo="repo-b", created_at=_MONDAY + _DAY
        )
        only_the_name.work_unit_slug = None
        found = await self._statuses(async_db_session, [linked, only_the_name], [plan])
        assert found == {plan: "VETTED"}

    async def test_a_document_of_another_plan_does_not_speak_for_this_one(
        self, async_db_session: AsyncSession
    ) -> None:
        plan, another = _name("this-one"), _name("another-one")
        document = _document(plan, "SHIPPED 2026-12-30")
        document.work_unit_slug = another
        found = await self._statuses(async_db_session, [document], [plan, another])
        assert found == {another: "SHIPPED 2026-12-30"}

    async def test_with_equal_times_the_larger_id_counts(
        self, async_db_session: AsyncSession
    ) -> None:
        plan = _name("equal-times")
        low, high = sorted([uuid4(), uuid4()])
        found = await self._statuses(
            async_db_session,
            [
                _document(plan, "VETTED", source_repo="repo-a", artifact_id=high),
                _document(plan, "DRAFT", source_repo="repo-b", artifact_id=low),
            ],
            [plan],
        )
        assert found == {plan: "VETTED"}

    async def test_only_the_asked_organization_is_read(
        self, async_db_session: AsyncSession
    ) -> None:
        """Also with no organization, which is a place of its own."""
        plan = _name("three-owners")
        mine, theirs = uuid4(), uuid4()
        documents = [
            _document(plan, "DRAFT", org_id=mine),
            _document(plan, "SHIPPED", org_id=theirs, updated_at=_MONDAY + _DAY),
            _document(plan, "VETTED", updated_at=_MONDAY + 2 * _DAY),
        ]
        assert await self._statuses(
            async_db_session, documents, [plan], org_id=mine
        ) == {plan: "DRAFT"}
        assert await self._statuses(async_db_session, [], [plan], org_id=theirs) == {
            plan: "SHIPPED"
        }
        assert await self._statuses(async_db_session, [], [plan], org_id=None) == {
            plan: "VETTED"
        }

    async def test_a_document_of_another_kind_does_not_speak_for_the_plan(
        self, async_db_session: AsyncSession
    ) -> None:
        plan = _name("two-kinds")
        found = await self._statuses(
            async_db_session,
            [
                _document(plan, "VETTED"),
                _document(plan, "DONE", kind="report", updated_at=_MONDAY + _DAY),
            ],
            [plan],
        )
        assert found == {plan: "VETTED"}

    async def test_a_document_without_a_status_has_an_empty_word(
        self, async_db_session: AsyncSession
    ) -> None:
        """There is a document, and that is not the same as none."""
        plan = _name("no-status")
        found = await self._statuses(async_db_session, [_document(plan, "")], [plan])
        assert found == {plan: ""}

    async def test_two_thousand_names_fit_into_the_one_statement(
        self, async_db_session: AsyncSession
    ) -> None:
        """Coord's largest page has 2,000 plans."""
        plan = _name("in-a-long-list")
        found = await self._statuses(
            async_db_session,
            [_document(plan, "VETTED")],
            [*(_name("absent") for _ in range(1999)), plan],
        )
        assert found == {plan: "VETTED"}


# ---------------------------------------------------------------------------
# The service
# ---------------------------------------------------------------------------

_SERVICE = "app.services.plan_document_status"
_SOMEBODY = SimpleNamespace(id=uuid4())


async def _resolve(
    plans: Sequence[object],
    *,
    user: object | None = _SOMEBODY,
    organization: AsyncMock,
    library: AsyncMock,
    count: AsyncMock | None = None,
) -> Any:
    """Call the service with its reads replaced. The library holds something."""
    from app.services.plan_document_status import resolve_document_statuses

    count = count or AsyncMock(return_value=1)
    with (
        patch(f"{_SERVICE}.resolve_personal_organization", organization),
        patch(f"{_SERVICE}.crud.latest_status_by_work_unit_slug", library),
        patch(f"{_SERVICE}.crud.count_artifacts", count),
    ):
        return await resolve_document_statuses(
            object(),  # type: ignore[arg-type]
            user,  # type: ignore[arg-type]
            slugs=plans,
        )


@pytest.mark.asyncio
class TestTheService:
    async def test_it_asks_for_the_callers_organization(self) -> None:
        organization = SimpleNamespace(id=uuid4())
        library = AsyncMock(return_value={"known": "SHIPPED"})
        statuses = await _resolve(
            ["known", "unknown"],
            organization=AsyncMock(return_value=organization),
            library=library,
        )

        library.assert_awaited_once()
        assert library.await_args is not None
        assert library.await_args.kwargs == {
            "org_id": organization.id,
            "slugs": ["known", "unknown"],
            "kind": "plan",
        }
        assert statuses.read is True
        assert statuses.fields_for("known") == {
            "document_status": "SHIPPED",
            "document_status_read": True,
        }
        # No document. That the library was read is what gives the null a
        # meaning.
        assert statuses.fields_for("unknown") == {
            "document_status": None,
            "document_status_read": True,
        }

    async def test_a_caller_without_an_organization_reads_the_shared_documents(
        self,
    ) -> None:
        """No organization is an answer, not a failure."""
        library = AsyncMock(return_value={"known": "VETTED"})
        statuses = await _resolve(
            ["known"], organization=AsyncMock(return_value=None), library=library
        )
        assert library.await_args is not None
        assert library.await_args.kwargs["org_id"] is None
        assert statuses.read is True
        assert statuses.status_of("known") == "VETTED"

    async def test_without_a_user_nothing_is_asked_and_nothing_was_read(self) -> None:
        """Not the shared documents: they would pass for the caller's own."""
        organization, library = AsyncMock(), AsyncMock()
        statuses = await _resolve(
            ["a"], user=None, organization=organization, library=library
        )
        organization.assert_not_awaited()
        library.assert_not_awaited()
        assert statuses.fields_for("a") == {
            "document_status": None,
            "document_status_read": False,
        }

    async def test_an_organization_without_any_plan_document_was_not_read(
        self,
    ) -> None:
        """Its runner may write under another account. Then no null is a fact."""
        organization = SimpleNamespace(id=uuid4())
        count = AsyncMock(return_value=0)
        statuses = await _resolve(
            ["a"],
            organization=AsyncMock(return_value=organization),
            library=AsyncMock(return_value={}),
            count=count,
        )
        assert statuses.fields_for("a") == {
            "document_status": None,
            "document_status_read": False,
        }
        assert count.await_args is not None
        assert count.await_args.kwargs == {"org_id": organization.id, "kind": "plan"}

    async def test_the_documents_are_counted_only_when_none_was_found(self) -> None:
        count = AsyncMock(return_value=1)
        for found in ({"a": "VETTED"}, {}):
            statuses = await _resolve(
                ["a"],
                organization=AsyncMock(return_value=None),
                library=AsyncMock(return_value=found),
                count=count,
            )
            assert statuses.read is True
        assert count.await_count == 1

    async def test_a_failed_organization_lookup_means_not_read(self) -> None:
        library = AsyncMock()
        statuses = await _resolve(
            ["a"],
            organization=AsyncMock(side_effect=RuntimeError("statement timeout")),
            library=library,
        )
        library.assert_not_awaited()
        assert statuses.fields_for("a") == {
            "document_status": None,
            "document_status_read": False,
        }

    async def test_a_failed_query_means_not_read(self) -> None:
        statuses = await _resolve(
            ["a"],
            organization=AsyncMock(return_value=None),
            library=AsyncMock(side_effect=RuntimeError("pool exhausted")),
        )
        assert statuses.fields_for("a") == {
            "document_status": None,
            "document_status_read": False,
        }

    async def test_a_user_that_cannot_be_read_any_more_means_not_read(self) -> None:
        """A user object can expire with its session. Reading it then raises."""

        class Expired:
            @property
            def id(self) -> UUID:
                raise RuntimeError("greenlet_spawn has not been called")

        library = AsyncMock()
        statuses = await _resolve(
            ["a"],
            user=Expired(),
            organization=AsyncMock(return_value=None),
            library=library,
        )
        library.assert_not_awaited()
        assert statuses.read is False

    async def test_each_name_is_asked_once_and_only_names_are_asked(self) -> None:
        library = AsyncMock(return_value={})
        statuses = await _resolve(
            ["b", "a", "b", "", None, 7],
            organization=AsyncMock(return_value=None),
            library=library,
        )
        assert library.await_args is not None
        assert library.await_args.kwargs["slugs"] == ["a", "b"]
        # What is no name has no document, and asking for it raises nothing.
        for no_name in ("", None, 7, ["a"], {}):
            assert statuses.status_of(no_name) is None

    async def test_an_empty_list_of_plans_asks_nothing(self) -> None:
        organization, library, count = AsyncMock(), AsyncMock(), AsyncMock()
        statuses = await _resolve(
            [None], organization=organization, library=library, count=count
        )
        assert statuses.read is True
        for read in (organization, library, count):
            read.assert_not_awaited()


@pytest.mark.asyncio
async def test_the_service_reads_the_callers_own_documents(
    async_db_session: AsyncSession, test_user: Any
) -> None:
    """The whole way with real rows: user, organization, documents."""
    from app.services.plan_document_status import resolve_document_statuses

    own = Organization(
        id=uuid4(),
        name="A personal organization",
        slug=_name("personal"),
        owner_id=test_user.id,
        settings={"is_personal": True},
    )
    async_db_session.add(own)
    await async_db_session.flush()
    plan, unknown = _name("mine"), _name("nobodys")
    async_db_session.add_all(
        [
            _document(plan, "DRAFT", org_id=own.id, source_repo="repo-a"),
            _document(
                plan,
                "SHIPPED 2026-12-30",
                org_id=own.id,
                source_repo="repo-b",
                created_at=_MONDAY + _DAY,
            ),
            # Created later still, by somebody else and by nobody in particular.
            _document(plan, "STOPPED", org_id=uuid4(), created_at=_MONDAY + 2 * _DAY),
            _document(plan, "VETTED", created_at=_MONDAY + 3 * _DAY),
        ]
    )
    await async_db_session.flush()

    statuses = await resolve_document_statuses(
        async_db_session, test_user, slugs=[plan, unknown]
    )

    assert statuses.fields_for(plan) == {
        "document_status": "SHIPPED 2026-12-30",
        "document_status_read": True,
    }
    assert statuses.fields_for(unknown) == {
        "document_status": None,
        "document_status_read": True,
    }
