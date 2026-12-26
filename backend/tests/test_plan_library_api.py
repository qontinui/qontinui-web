"""Plan & Prompt Library — CRUD + HTTP tests against real Postgres.

Phase 1 of ``2026-08-10-plan-and-prompt-library-in-web``.

Two layers, mirroring ``tests/test_devenv_environments.py``:

* **Layer 1 — CRUD against the shared async session.** Covers the upsert
  contract (no-op on unchanged digest, version append on change), the
  divergence read, edge creation in both directions, opaque-status
  acceptance and a dangling ``work_unit_slug``.
* **Layer 2 — full HTTP.** ``httpx.AsyncClient`` + ``ASGITransport`` (NOT
  ``TestClient``) so the handler runs in the SAME asyncio loop as the shared
  session, with ``get_async_db`` and ``current_active_user`` overridden.

Also asserts the thing that cannot be assumed: these are the FIRST ORM models
bound to the ``agent`` schema, so ``test_agent_schema_binding_is_real``
checks the tables actually landed in ``agent`` rather than in ``public``.
"""

from __future__ import annotations

import io
import json
import zipfile
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, patch
from uuid import UUID, uuid4

import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI, HTTPException
from fastapi.routing import APIRoute
from sqlalchemy import select, text
from sqlalchemy.exc import InvalidRequestError, OperationalError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.strict_query import StrictQueryRoute, accepted_query_keys
from app.core.bounded_read import KeysetPosition
from app.crud import work_artifact as crud
from app.models.work_artifact import WorkArtifact, WorkArtifactVersion
from app.schemas.plan_library import WorkArtifactSummary
from app.services.plan_library import coord_probe
from app.services.plan_library.cursors import (
    candidates_fingerprint,
    followups_fingerprint,
    list_fingerprint,
    reconciliation_fingerprint,
)
from tests._plan_library_sql_capture import assert_loaded_without_body, captured_sql

API_PREFIX = "/api/v1/plan-library"

pytestmark = pytest.mark.asyncio


def _slug(stem: str) -> str:
    """A unique slug — the session rolls back, but be independent anyway."""
    return f"{stem}-{uuid4().hex[:10]}"


async def _upsert(
    db: AsyncSession,
    *,
    org_id: UUID | None,
    kind: str = "plan",
    slug: str,
    body: str,
    title: str = "A plan",
    status: str = "",
    source_repo: str | None = None,
    work_unit_slug: str | None = None,
    repos: list[str] | None = None,
    intent_refs: list[str] | None = None,
    change_description: str | None = None,
) -> tuple[WorkArtifact, bool, bool]:
    return await crud.upsert_artifact(
        db,
        org_id=org_id,
        user_id=None,
        kind=kind,
        slug=slug,
        title=title,
        status=status,
        body=body,
        source_path=None,
        source_repo=source_repo,
        work_unit_slug=work_unit_slug,
        repos=repos or [],
        intent_refs=intent_refs,
        authored_at=None,
        captured_by="agent",
        change_description=change_description,
        created_by="test",
    )


# ===========================================================================
# Layer 0 — the agent-schema binding itself
# ===========================================================================


class TestAgentSchemaBinding:
    """``__table_args__ = {"schema": "agent"}`` is new territory for the ORM."""

    async def test_agent_schema_binding_is_real(
        self, async_db_session: AsyncSession
    ) -> None:
        """The three tables exist in ``agent``, not ``public``."""
        rows = (
            (
                await async_db_session.execute(
                    text(
                        """
                    SELECT table_name
                      FROM information_schema.tables
                     WHERE table_schema = 'agent'
                       AND table_name IN (
                           'work_artifacts',
                           'work_artifact_versions',
                           'work_artifact_edges'
                       )
                     ORDER BY table_name
                    """
                    )
                )
            )
            .scalars()
            .all()
        )
        assert list(rows) == [
            "work_artifact_edges",
            "work_artifact_versions",
            "work_artifacts",
        ]

    async def test_metadata_declares_agent_schema(self) -> None:
        """Metadata agrees with the database (guards a silent rename)."""
        assert WorkArtifact.__table__.schema == "agent"
        assert WorkArtifactVersion.__table__.schema == "agent"


# ===========================================================================
# Layer 1 — the upsert contract
# ===========================================================================


class TestUpsertContract:
    async def test_first_upsert_creates_head_and_version_one(
        self, async_db_session: AsyncSession
    ) -> None:
        slug = _slug("create")
        row, created, changed = await _upsert(
            async_db_session, org_id=None, slug=slug, body="# hello"
        )

        assert created is True
        assert changed is True
        assert row.current_version == 1
        assert row.content_sha256 == crud.compute_content_sha256("# hello")

        versions = await crud.list_versions(async_db_session, row.id)
        assert len(versions) == 1
        assert versions[0].version_number == 1
        assert versions[0].content_sha256 == row.content_sha256
        snapshot = await crud.get_version(async_db_session, row.id, 1)
        assert snapshot is not None
        assert snapshot.body == "# hello"

    async def test_identical_repost_is_a_noop(
        self, async_db_session: AsyncSession
    ) -> None:
        """The 304-equivalent: no version bump, no appended snapshot."""
        slug = _slug("noop")
        first, _, _ = await _upsert(
            async_db_session, org_id=None, slug=slug, body="stable body"
        )
        assert first.current_version == 1
        touched = first.updated_at

        second, created, changed = await _upsert(
            async_db_session, org_id=None, slug=slug, body="stable body"
        )

        assert created is False
        assert changed is False
        assert second.id == first.id
        assert second.current_version == 1
        assert second.updated_at == touched, "a no-op must not touch the row"

        versions = await crud.list_versions(async_db_session, first.id)
        assert len(versions) == 1, "a no-op must not append a version row"

    async def test_unchanged_sha_still_stores_the_metadata(
        self, async_db_session: AsyncSession
    ) -> None:
        """Same body, corrected metadata: stored, reported, NOT versioned.

        Phase 5 of ``2026-09-03-plan-library-write-door-nonce-authorized-and-body-sync-on-by-default``.
        The version log is the BODY's history, so ``current_version`` stays
        put and no snapshot is appended — but a ``status`` correction POSTed
        against an already-stored body used to be dropped on the floor while
        the response said ``changed=false``, which was true of the body and
        false of the request (finding 43479836).
        """
        slug = _slug("meta")
        first, _, _ = await _upsert(
            async_db_session, org_id=None, slug=slug, body="stable body"
        )
        assert first.current_version == 1

        second, created, changed = await _upsert(
            async_db_session,
            org_id=None,
            slug=slug,
            body="stable body",
            # Metadata differs — the digest does not.
            title="A DIFFERENT title",
            status="SHIPPED 2026-09-05",
        )

        assert created is False
        assert changed is True, "the request moved the row; say so"
        assert second.id == first.id
        assert second.title == "A DIFFERENT title"
        assert second.status == "SHIPPED 2026-09-05"
        assert second.current_version == 1, "metadata is not a version"

        count = (
            (
                await async_db_session.execute(
                    select(WorkArtifactVersion).where(
                        WorkArtifactVersion.document_id == first.id
                    )
                )
            )
            .scalars()
            .all()
        )
        assert len(count) == 1, "metadata must not append a version row"

    async def test_changed_sha_bumps_version_and_appends(
        self, async_db_session: AsyncSession
    ) -> None:
        slug = _slug("bump")
        first, _, _ = await _upsert(
            async_db_session, org_id=None, slug=slug, body="v1 body"
        )
        second, created, changed = await _upsert(
            async_db_session,
            org_id=None,
            slug=slug,
            body="v2 body",
            change_description="rewrote section 3",
        )

        assert created is False
        assert changed is True
        assert second.id == first.id
        assert second.current_version == 2
        assert second.body == "v2 body"
        assert second.content_sha256 == crud.compute_content_sha256("v2 body")

        versions = await crud.list_versions(async_db_session, first.id)
        assert [v.version_number for v in versions] == [1, 2]
        assert versions[1].change_description == "rewrote section 3"
        v1 = await crud.get_version(async_db_session, first.id, 1)
        v2 = await crud.get_version(async_db_session, first.id, 2)
        assert v1 is not None
        assert v2 is not None
        assert v1.body == "v1 body"
        assert v2.body == "v2 body"

    async def test_version_log_is_read_without_bodies(
        self, async_db_session: AsyncSession
    ) -> None:
        """The bodies must stay in the database, not merely off the wire."""
        row, _, _ = await _upsert(
            async_db_session, org_id=None, slug=_slug("log"), body="v1 body"
        )
        artifact_id = row.id
        # Rows the upsert left in the session would keep their loaded bodies.
        await async_db_session.flush()
        async_db_session.expunge_all()

        with captured_sql(await async_db_session.connection()) as statements:
            versions = await crud.list_versions(async_db_session, artifact_id)

        assert [v.version_number for v in versions] == [1]
        assert any("agent.work_artifact_versions" in sql for sql in statements)
        assert not any("work_artifact_versions.body" in sql for sql in statements)
        with pytest.raises(InvalidRequestError, match="raiseload"):
            _ = versions[0].body

    async def test_source_repo_is_part_of_identity(
        self, async_db_session: AsyncSession
    ) -> None:
        """Same (kind, slug) in two repos are two DISTINCT artifacts."""
        slug = _slug("mirrored")
        a, created_a, _ = await _upsert(
            async_db_session,
            org_id=None,
            slug=slug,
            body="copy A",
            source_repo="qontinui-web",
        )
        b, created_b, _ = await _upsert(
            async_db_session,
            org_id=None,
            slug=slug,
            body="copy B",
            source_repo="qontinui-runner",
        )
        assert created_a is True
        assert created_b is True
        assert a.id != b.id

    async def test_null_source_repo_collapses_to_one_row(
        self, async_db_session: AsyncSession
    ) -> None:
        """coalesce(source_repo,'') means NULL is a single bucket, not many.

        Without the functional index a plain UNIQUE would admit unlimited
        NULL-repo duplicates; this is the regression test for that.
        """
        slug = _slug("norepo")
        a, created_a, _ = await _upsert(
            async_db_session, org_id=None, slug=slug, body="one"
        )
        b, created_b, changed_b = await _upsert(
            async_db_session, org_id=None, slug=slug, body="two"
        )
        assert created_a is True
        assert created_b is False
        assert changed_b is True
        assert a.id == b.id


# ===========================================================================
# Layer 1 — opaque status, dangling work unit, org scoping
# ===========================================================================


class TestOpaqueStatus:
    @pytest.mark.parametrize(
        "value",
        [
            "VETTED",
            "IN PROGRESS",
            "shipped",
            "🚧 half-done",
            "a status nobody has ever used before",
            "",
        ],
    )
    async def test_any_status_string_is_accepted(
        self, async_db_session: AsyncSession, value: str
    ) -> None:
        """No vocabulary, no CHECK, no rejection — the store mirrors reality."""
        row, created, _ = await _upsert(
            async_db_session,
            org_id=None,
            slug=_slug("status"),
            body=f"body for {value}",
            status=value,
        )
        assert created is True
        assert row.status == value

    async def test_unknown_status_filter_returns_empty_not_error(
        self, async_db_session: AsyncSession
    ) -> None:
        rows, total = await crud.list_artifacts(
            async_db_session, org_id=None, status="NO-SUCH-STATUS-EVER"
        )
        assert rows == []
        assert total == 0


class TestDanglingWorkUnitSlug:
    async def test_read_tolerates_a_work_unit_that_does_not_exist(
        self, async_db_session: AsyncSession
    ) -> None:
        """The soft link has no FK and is never resolved — it may dangle."""
        dangling = f"no-such-work-unit-{uuid4().hex[:8]}"
        row, created, _ = await _upsert(
            async_db_session,
            org_id=None,
            slug=_slug("dangling"),
            body="plan referencing a phantom work unit",
            work_unit_slug=dangling,
        )
        assert created is True
        assert row.work_unit_slug == dangling

        fetched = await crud.get_artifact(async_db_session, row.id, org_id=None)
        assert fetched is not None
        assert fetched.work_unit_slug == dangling

        rows, total = await crud.list_artifacts(
            async_db_session, org_id=None, work_unit_slug=dangling
        )
        assert total == 1
        assert rows[0].id == row.id


class TestOrgScoping:
    async def test_rows_are_invisible_across_organization_buckets(
        self, async_db_session: AsyncSession
    ) -> None:
        org_a = uuid4()
        org_b = uuid4()
        slug = _slug("scoped")

        row_a, _, _ = await _upsert(
            async_db_session, org_id=org_a, slug=slug, body="A's plan"
        )
        row_b, created_b, _ = await _upsert(
            async_db_session, org_id=org_b, slug=slug, body="B's plan"
        )
        # Same (kind, slug) in two orgs — two distinct rows.
        assert created_b is True
        assert row_a.id != row_b.id

        assert await crud.get_artifact(async_db_session, row_b.id, org_id=org_a) is None
        rows, total = await crud.list_artifacts(async_db_session, org_id=org_a)
        assert total >= 1
        assert all(r.organization_id == org_a for r in rows)


# ===========================================================================
# Layer 1 — filters, divergence, edges
# ===========================================================================


class TestFilters:
    @pytest.mark.parametrize("q", [None, "zanzibar"])
    async def test_list_artifacts_selects_no_body(
        self, async_db_session: AsyncSession, q: str | None
    ) -> None:
        """A page of summaries never loads the bodies it does not serve."""
        org = uuid4()
        artifact, _, _ = await _upsert(
            async_db_session,
            org_id=org,
            slug=_slug("body-free-list"),
            title="The zanzibar plan",
            body="a body the list never serves",
        )
        artifact_id = artifact.id
        # A row the upsert left in the session would keep its loaded body.
        await async_db_session.flush()
        async_db_session.expunge_all()

        with captured_sql(await async_db_session.connection()) as statements:
            rows, total = await crud.list_artifacts(async_db_session, org_id=org, q=q)

        assert total == 1
        assert [(r.id, r.title) for r in rows] == [(artifact_id, "The zanzibar plan")]
        assert_loaded_without_body(statements, rows)

    async def test_full_text_search_over_title_and_body(
        self, async_db_session: AsyncSession
    ) -> None:
        org = uuid4()
        await _upsert(
            async_db_session,
            org_id=org,
            slug=_slug("fts-hit"),
            title="Merge train wedge",
            body="the orchestrator stalled on a candidate ref",
        )
        await _upsert(
            async_db_session,
            org_id=org,
            slug=_slug("fts-miss"),
            title="Unrelated",
            body="nothing about that subject at all",
        )

        rows, total = await crud.list_artifacts(
            async_db_session, org_id=org, q="orchestrator"
        )
        assert total == 1
        assert rows[0].title == "Merge train wedge"

        rows, total = await crud.list_artifacts(async_db_session, org_id=org, q="wedge")
        assert total == 1

    async def test_q_finds_a_hyphenated_phrase_whose_words_are_in_prose(
        self, async_db_session: AsyncSession
    ) -> None:
        """The regression fixture: ``q="devops-unfiltered-push-trigger"``.

        ``plainto_tsquery`` reads a hyphenated token as one compound and ANDs
        the whole-compound lexeme with its parts, so before the fix this query
        returned nothing for a plan whose prose says "unfiltered push trigger"
        — and whose slug, which carries the exact string, was never searched.
        """
        org = uuid4()
        hit, _, _ = await _upsert(
            async_db_session,
            org_id=org,
            slug="2026-08-31-devops-unfiltered-push-trigger-duplicates-every-pr-ci-run",
            title="DevOps: an unfiltered push trigger duplicates every PR CI run",
            body="The workflow's unfiltered push trigger fires beside pull_request.",
        )
        await _upsert(
            async_db_session,
            org_id=org,
            slug=_slug("fts-miss"),
            title="Unrelated",
            body="nothing about that subject at all",
        )

        for q in ("devops-unfiltered-push-trigger", "unfiltered push"):
            rows, total = await crud.list_artifacts(async_db_session, org_id=org, q=q)
            assert total == 1, q
            assert rows[0].id == hit.id, q

    async def test_q_full_text_arm_alone_matches_a_hyphenated_phrase(
        self, async_db_session: AsyncSession
    ) -> None:
        """The normalization is pinned WITHOUT the slug arm's help.

        The slug shares no word with the query, so only the full-text arm can
        answer — and it does only if the hyphens were folded to spaces.
        """
        org = uuid4()
        hit, _, _ = await _upsert(
            async_db_session,
            org_id=org,
            slug=_slug("opaque"),
            title="CI duplication",
            body="an unfiltered push trigger runs the suite twice",
        )

        for q in ("unfiltered-push-trigger", "unfiltered_push/trigger"):
            rows, total = await crud.list_artifacts(async_db_session, org_id=org, q=q)
            assert total == 1, q
            assert rows[0].id == hit.id, q

    async def test_q_finds_a_pasted_slug_absent_from_title_and_body(
        self, async_db_session: AsyncSession
    ) -> None:
        """The slug arm: an identifier lookup the vector cannot answer."""
        org = uuid4()
        slug = f"2026-09-19-zymurgy-quokka-{uuid4().hex[:10]}"
        hit, _, _ = await _upsert(
            async_db_session,
            org_id=org,
            slug=slug,
            title="A plan",
            body="prose that repeats none of its own filename",
        )
        await _upsert(
            async_db_session,
            org_id=org,
            slug=_slug("other"),
            title="Another plan",
            body="prose about something else",
        )

        for q in (
            slug,
            f"{slug}.md",
            f"plans/{slug}.md",
            slug.upper(),
            f"  {slug.upper()}.MD ",
            "zymurgy-quokka",
        ):
            rows, total = await crud.list_artifacts(async_db_session, org_id=org, q=q)
            assert total == 1, q
            assert rows[0].id == hit.id, q

    async def test_q_like_metacharacters_match_literally(
        self, async_db_session: AsyncSession
    ) -> None:
        org = uuid4()
        await _upsert(async_db_session, org_id=org, slug="plainslug", body="first body")
        await _upsert(
            async_db_session, org_id=org, slug="plainXslug", body="second body"
        )
        underscored, _, _ = await _upsert(
            async_db_session, org_id=org, slug="plain_slug", body="third body"
        )
        percent, _, _ = await _upsert(
            async_db_session, org_id=org, slug="fifty%off", body="fourth body"
        )
        await _upsert(
            async_db_session, org_id=org, slug="fiftyXXoff", body="fifth body"
        )

        # An unescaped ``%`` would be ``ILIKE '%fifty%off%'``, matching any
        # slug with `fifty` before `off` — so `fiftyXXoff` too.
        #
        # The needle carries the metacharacter rather than BEING it: a bare
        # `q="%"` is one punctuation character, which `_slug_needle` refuses
        # outright (see `test_a_short_or_punctuation_q_never_sweeps_the_corpus`).
        # That refusal is a stronger guarantee than escaping, and it is a
        # different one — this case pins the escaping, which is what protects
        # every needle long enough to reach the arm at all.
        rows, total = await crud.list_artifacts(
            async_db_session, org_id=org, q="fifty%off"
        )
        assert total == 1
        assert rows[0].id == percent.id

        # An unescaped ``_`` would match any one character, so ``plain_slug``
        # would also return ``plainXslug``.
        rows, total = await crud.list_artifacts(
            async_db_session, org_id=org, q="plain_slug"
        )
        assert total == 1
        assert rows[0].id == underscored.id

    async def test_q_that_matches_nothing_returns_nothing(
        self, async_db_session: AsyncSession
    ) -> None:
        org = uuid4()
        await _upsert(
            async_db_session,
            org_id=org,
            slug=_slug("present"),
            title="Merge train wedge",
            body="the orchestrator stalled on a candidate ref",
        )

        # A plain miss, then the inputs that leave NEITHER arm anything to ask
        # for — which must read as "nothing", never as "no filter".
        #
        # `-` and `--` are the load-bearing cases and they are NOT the same
        # test as `---`: the fixture slug (`present-<hex>`) contains a single
        # hyphen, and every real plan slug is date-prefixed, so an ungated
        # slug arm turns `q="-"` into `ILIKE '%-%'` over the whole corpus.
        # A single letter and a stopword are the same defect in prose
        # clothing: `plainto_tsquery` drops them, so before the gate they
        # reached the slug arm alone and swept the corpus.
        for q in (
            "no-such-subject-anywhere",
            "-",
            "--",
            "---",
            "_",
            "%",
            " / ",
            "   ",
            ".md",
            "a",
            "the",
            "20",
        ):
            rows, total = await crud.list_artifacts(async_db_session, org_id=org, q=q)
            assert total == 0, repr(q)
            assert rows == [], repr(q)

    async def test_a_short_or_punctuation_q_never_sweeps_the_corpus(
        self, async_db_session: AsyncSession
    ) -> None:
        """The regression pin for the ungated slug arm, stated as a count.

        The test above asserts a miss against fixtures chosen to miss. This
        one asserts the property that actually matters — that such a `q`
        cannot return rows it was never meant to reach — against a corpus of
        date-prefixed slugs, every one of which contains `-`, `2` and `0`.
        Remove the `_slug_needle` gate and each `q` below returns all four.
        """
        org = uuid4()
        for n in range(4):
            await _upsert(
                async_db_session,
                org_id=org,
                slug=f"2026-09-1{n}-corpus-sweep-probe-{uuid4().hex[:8]}",
                title="Probe",
                body="prose that shares no word with the queries below",
            )

        for q in ("-", "2", "0", "-2", "20", "a", "the", "_", "%", "2026"[:2]):
            rows, total = await crud.list_artifacts(async_db_session, org_id=org, q=q)
            assert total == 0, f"{q!r} swept {total} rows"
            assert rows == []

        # ...and the gate must not have disabled the arm itself: a needle of
        # exactly the minimum length still resolves.
        hit, _, _ = await _upsert(
            async_db_session,
            org_id=org,
            slug=f"2026-09-19-zzq-{uuid4().hex[:8]}",
            title="Probe",
            body="prose that shares no word with the query below",
        )
        rows, total = await crud.list_artifacts(async_db_session, org_id=org, q="zzq")
        assert total == 1
        assert rows[0].id == hit.id

    async def test_repo_filter_matches_array_or_source_repo(
        self, async_db_session: AsyncSession
    ) -> None:
        org = uuid4()
        await _upsert(
            async_db_session,
            org_id=org,
            slug=_slug("via-array"),
            body="touches two repos",
            repos=["qontinui-web", "coord"],
        )
        await _upsert(
            async_db_session,
            org_id=org,
            slug=_slug("via-source"),
            body="lives in the runner",
            source_repo="qontinui-runner",
        )

        _, total_web = await crud.list_artifacts(
            async_db_session, org_id=org, repo="qontinui-web"
        )
        _, total_runner = await crud.list_artifacts(
            async_db_session, org_id=org, repo="qontinui-runner"
        )
        _, total_none = await crud.list_artifacts(
            async_db_session, org_id=org, repo="nope"
        )
        assert total_web == 1
        assert total_runner == 1
        assert total_none == 0

    async def test_intent_ref_filter_is_exact_containment(
        self, async_db_session: AsyncSession
    ) -> None:
        """``?intent_ref=`` returns exactly the rows whose ``intent_refs``
        contain it — zero, one and many, enumerated.

        Plan ``2026-09-06-work-artifacts-kinds-and-edges-cannot-express-a-refutation``:
        the query the GIN index exists to serve. Containment, not prefix —
        ``success_metric/dev`` must NOT match ``success_metric/development-speed``.
        """
        org = uuid4()
        shared = "success_metric/development-speed"
        only_on_one = "domain_spec/merge-train"
        await _upsert(
            async_db_session,
            org_id=org,
            kind="diagnostic",
            slug=_slug("diag-a"),
            body="pr_fix is inert",
            intent_refs=[shared, only_on_one],
        )
        await _upsert(
            async_db_session,
            org_id=org,
            kind="diagnostic",
            slug=_slug("diag-b"),
            body="red_main_fix is inert",
            intent_refs=[shared],
        )
        await _upsert(
            async_db_session,
            org_id=org,
            slug=_slug("plain-plan"),
            body="cites nothing",
        )

        rows_many, total_many = await crud.list_artifacts(
            async_db_session, org_id=org, intent_ref=shared
        )
        assert total_many == 2
        assert all(shared in r.intent_refs for r in rows_many)

        rows_one, total_one = await crud.list_artifacts(
            async_db_session, org_id=org, intent_ref=only_on_one
        )
        assert total_one == 1
        assert rows_one[0].intent_refs == [shared, only_on_one]

        _, total_zero = await crud.list_artifacts(
            async_db_session, org_id=org, intent_ref="success_metric/nothing-cites-me"
        )
        assert total_zero == 0

        # Exact member, not a prefix.
        _, total_prefix = await crud.list_artifacts(
            async_db_session, org_id=org, intent_ref="success_metric/dev"
        )
        assert total_prefix == 0

        # Unfiltered, all three are there — the filter is what narrowed it.
        _, total_all = await crud.list_artifacts(async_db_session, org_id=org)
        assert total_all == 3

    async def test_since_filter(self, async_db_session: AsyncSession) -> None:
        org = uuid4()
        await _upsert(async_db_session, org_id=org, slug=_slug("recent"), body="fresh")
        future = datetime.now(UTC) + timedelta(days=1)
        past = datetime.now(UTC) - timedelta(days=1)

        _, total_future = await crud.list_artifacts(
            async_db_session, org_id=org, since=future
        )
        _, total_past = await crud.list_artifacts(
            async_db_session, org_id=org, since=past
        )
        assert total_future == 0
        assert total_past == 1

    async def test_paging(self, async_db_session: AsyncSession) -> None:
        org = uuid4()
        for i in range(5):
            await _upsert(
                async_db_session, org_id=org, slug=_slug(f"page{i}"), body=f"b{i}"
            )
        page, total = await crud.list_artifacts(async_db_session, org_id=org, limit=2)
        assert total == 5
        assert len(page) == 2
        # Keyset: the next page resumes strictly after the last row, and its
        # count is from its own start — the pages tile the corpus exactly once.
        last = page[-1]
        rest, rest_total = await crud.list_artifacts(
            async_db_session,
            org_id=org,
            after=KeysetPosition(at=last.created_at, id=last.id),
            limit=10,
        )
        assert rest_total == 3
        assert {r.id for r in page}.isdisjoint({r.id for r in rest})
        assert len(page) + len(rest) == 5


class TestDivergence:
    async def test_find_divergent_selects_no_body(
        self, async_db_session: AsyncSession
    ) -> None:
        org = uuid4()
        slug = _slug("body-free-divergent")
        for repo in ("acme/one", "acme/two"):
            await _upsert(
                async_db_session,
                org_id=org,
                slug=slug,
                body=f"the copy in {repo}",
                source_repo=repo,
            )
        await async_db_session.flush()
        async_db_session.expunge_all()

        with captured_sql(await async_db_session.connection()) as statements:
            groups = await crud.find_divergent(async_db_session, org_id=org)

        assert [(kind, group_slug) for kind, group_slug, _ in groups] == [
            ("plan", slug)
        ]
        variants = groups[0][2]
        assert sorted(v.source_repo or "" for v in variants) == ["acme/one", "acme/two"]
        assert_loaded_without_body(statements, variants)

    async def test_same_kind_slug_with_differing_sha_is_divergent(
        self, async_db_session: AsyncSession
    ) -> None:
        org = uuid4()
        slug = _slug("drifted")
        await _upsert(
            async_db_session,
            org_id=org,
            slug=slug,
            body="version living in web",
            source_repo="qontinui-web",
        )
        await _upsert(
            async_db_session,
            org_id=org,
            slug=slug,
            body="DIFFERENT version living in the runner",
            source_repo="qontinui-runner",
        )

        groups = await crud.find_divergent(async_db_session, org_id=org)
        assert len(groups) == 1
        kind, group_slug, variants = groups[0]
        assert kind == "plan"
        assert group_slug == slug
        assert len(variants) == 2
        assert len({v.content_sha256 for v in variants}) == 2

    async def test_identical_copies_are_not_divergent(
        self, async_db_session: AsyncSession
    ) -> None:
        org = uuid4()
        slug = _slug("agreed")
        body = "byte-identical in both repos"
        await _upsert(
            async_db_session,
            org_id=org,
            slug=slug,
            body=body,
            source_repo="qontinui-web",
        )
        await _upsert(
            async_db_session,
            org_id=org,
            slug=slug,
            body=body,
            source_repo="qontinui-runner",
        )
        assert await crud.find_divergent(async_db_session, org_id=org) == []


class TestEdges:
    async def test_edges_are_visible_from_both_ends(
        self, async_db_session: AsyncSession
    ) -> None:
        org = uuid4()
        prompt, _, _ = await _upsert(
            async_db_session,
            org_id=org,
            kind="investigation_prompt",
            slug=_slug("inv-prompt"),
            body="go find out why the train wedged",
        )
        report, _, _ = await _upsert(
            async_db_session,
            org_id=org,
            kind="investigation_report",
            slug=_slug("inv-report"),
            body="it wedged because the candidate ref already existed",
        )

        edge, created = await crud.create_edge(
            async_db_session,
            from_artifact=prompt,
            to_artifact=report,
            relation="produced_report",
            note="phase 1",
            created_by="test",
        )
        assert created is True

        from_side = await crud.list_edges(async_db_session, prompt.id)
        assert len(from_side) == 1
        assert from_side[0][1] == "outgoing"
        assert from_side[0][2] is not None
        assert from_side[0][2].id == report.id

        to_side = await crud.list_edges(async_db_session, report.id)
        assert len(to_side) == 1
        assert to_side[0][1] == "incoming"
        assert to_side[0][2] is not None
        assert to_side[0][2].id == prompt.id

        assert edge.relation == "produced_report"

    async def test_peers_load_without_their_bodies(
        self, async_db_session: AsyncSession
    ) -> None:
        """A peer is its identity: nothing bounds how many edges a row has."""
        org = uuid4()
        prompt, _, _ = await _upsert(
            async_db_session,
            org_id=org,
            kind="investigation_prompt",
            slug=_slug("peer-prompt"),
            title="The prompt",
            body="a prompt body",
        )
        report_slug = _slug("peer-report")
        report, _, _ = await _upsert(
            async_db_session,
            org_id=org,
            kind="investigation_report",
            slug=report_slug,
            title="The report",
            body="a report body",
        )
        await crud.create_edge(
            async_db_session,
            from_artifact=prompt,
            to_artifact=report,
            relation="produced_report",
            note=None,
            created_by="test",
        )
        prompt_id = prompt.id
        # Rows the upserts left in the session would keep their loaded bodies.
        await async_db_session.flush()
        async_db_session.expunge_all()

        with captured_sql(await async_db_session.connection()) as statements:
            edges = await crud.list_edges(async_db_session, prompt_id)

        peer = edges[0][2]
        assert peer is not None
        assert (peer.kind, peer.slug, peer.title) == (
            "investigation_report",
            report_slug,
            "The report",
        )
        assert any("agent.work_artifacts" in sql for sql in statements)
        assert not any("work_artifacts.body" in sql for sql in statements)
        with pytest.raises(InvalidRequestError, match="raiseload"):
            _ = peer.body

    async def test_duplicate_edge_is_idempotent(
        self, async_db_session: AsyncSession
    ) -> None:
        org = uuid4()
        a, _, _ = await _upsert(
            async_db_session, org_id=org, slug=_slug("edge-a"), body="a"
        )
        b, _, _ = await _upsert(
            async_db_session, org_id=org, slug=_slug("edge-b"), body="b"
        )
        first, created_first = await crud.create_edge(
            async_db_session,
            from_artifact=a,
            to_artifact=b,
            relation="supersedes",
            note=None,
            created_by="test",
        )
        second, created_second = await crud.create_edge(
            async_db_session,
            from_artifact=a,
            to_artifact=b,
            relation="supersedes",
            note=None,
            created_by="test",
        )
        assert created_first is True
        assert created_second is False
        assert first.id == second.id


# ===========================================================================
# Layer 2 — full HTTP (real DB, auth overridden)
# ===========================================================================


def _build_app(*, db_session: AsyncSession, user) -> FastAPI:
    """Mount the plan-library router with db + auth dependencies overridden.

    BOTH Cognito dependencies are overridden, because the routes no longer
    share one. All of them except ``PATCH /{id}/kind`` resolve their principal
    through ``get_audit_actor_user`` (dual-auth: Cognito OR the runner's coord
    device JWT), which reads ``current_active_user_optional``; the kind
    correction stays on the strict ``current_active_user``. Overriding only the
    strict one would 401 every other route here and turn this whole file into a
    test of the auth wiring instead of the handlers. The wiring itself is
    tested in ``tests/test_plan_library_device_auth.py``.
    """
    from app.api.deps import (
        current_active_user,
        current_active_user_optional,
        get_async_db,
    )
    from app.api.v1.endpoints.plan_library import router as plan_library_router

    app = FastAPI()
    app.dependency_overrides[current_active_user] = lambda: user
    app.dependency_overrides[current_active_user_optional] = lambda: user

    async def _db_override():
        yield db_session

    app.dependency_overrides[get_async_db] = _db_override
    app.include_router(plan_library_router, prefix=API_PREFIX)
    return app


@pytest_asyncio.fixture()
async def api_user(async_db_session: AsyncSession):
    """A real ``auth.users`` row to authenticate as."""
    from app.models.user import User

    user = User(
        email=f"planlib_{uuid4().hex[:8]}@example.com",
        username=f"planlib_{uuid4().hex[:8]}",
        full_name="Plan Library Tester",
        is_active=True,
        is_verified=True,
    )
    async_db_session.add(user)
    await async_db_session.commit()
    await async_db_session.refresh(user)
    return user


@pytest_asyncio.fixture()
async def client(async_db_session: AsyncSession, api_user):
    app = _build_app(db_session=async_db_session, user=api_user)
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(
        transport=transport, base_url="http://test"
    ) as http_client:
        yield http_client


def _payload(**overrides) -> dict:
    body = {
        "kind": "plan",
        "slug": _slug("http"),
        "title": "HTTP plan",
        "status": "VETTED",
        "body": "# plan body",
    }
    body.update(overrides)
    return body


class TestHttpSurface:
    async def test_list_page_serves_every_summary_field_without_a_body(
        self, async_db_session: AsyncSession, client: httpx.AsyncClient
    ) -> None:
        """The served item is complete when its row was loaded without a body."""
        slug = _slug("every-field")
        sent = {
            "title": "Every field",
            "status": "IN PROGRESS",
            "source_path": "plans/every-field.md",
            "source_repo": "acme/plans",
            "work_unit_slug": "every-field-unit",
            "repos": ["acme/widgets"],
            "intent_refs": ["initiative/every-field"],
        }
        created = await client.post(
            API_PREFIX,
            json={
                "kind": "plan",
                "slug": slug,
                "body": "the body of every field",
                "authored_at": "2026-01-02T03:04:05Z",
                **sent,
            },
        )
        assert created.status_code == 201, created.text
        posted = created.json()["artifact"]
        await async_db_session.flush()
        for row in list(async_db_session.sync_session.identity_map.values()):
            if isinstance(row, WorkArtifact):
                async_db_session.expunge(row)

        listed = await client.get(API_PREFIX, params={"slug": slug})

        assert listed.status_code == 200, listed.text
        assert len(listed.json()["items"]) == 1
        item = listed.json()["items"][0]
        assert "body" not in item
        assert {field: item[field] for field in sent} == sent
        assert datetime.fromisoformat(item["authored_at"]) == datetime(
            2026, 1, 2, 3, 4, 5, tzinfo=UTC
        )
        assert item["content_sha256"] == (
            "eacb0becb07b84ce62ebda4d8b5be8c2efc297c5690922d1f72711aae54c85ec"
        )
        assert item["current_version"] == 1
        # `status_currency` is a reading taken per response, not a column.
        rest = set(WorkArtifactSummary.model_fields) - {*sent, "status_currency"}
        assert {"id", "created_at", "difficulty"} <= rest
        assert {field: item[field] for field in rest} == {
            field: posted[field] for field in rest
        }

    async def test_upsert_then_get_then_noop(self, client: httpx.AsyncClient) -> None:
        payload = _payload()

        created = await client.post(API_PREFIX, json=payload)
        assert created.status_code == 201, created.text
        body = created.json()
        assert body["created"] is True
        assert body["changed"] is True
        assert body["artifact"]["current_version"] == 1
        artifact_id = body["artifact"]["id"]

        detail = await client.get(f"{API_PREFIX}/{artifact_id}")
        assert detail.status_code == 200, detail.text
        assert detail.json()["body"] == "# plan body"
        assert len(detail.json()["versions"]) == 1
        assert detail.json()["edges"] == []

        again = await client.post(API_PREFIX, json=payload)
        assert again.status_code == 200
        assert again.json()["changed"] is False
        assert again.json()["artifact"]["current_version"] == 1
        assert again.headers.get("X-Artifact-Unchanged") == "true"
        assert again.headers.get("ETag")

        changed = await client.post(
            API_PREFIX, json={**payload, "body": "# plan body, revised"}
        )
        assert changed.status_code == 200
        assert changed.json()["changed"] is True
        assert changed.json()["artifact"]["current_version"] == 2

        detail2 = await client.get(f"{API_PREFIX}/{artifact_id}")
        assert len(detail2.json()["versions"]) == 2

    async def test_detail_serves_the_version_log_without_bodies(
        self, client: httpx.AsyncClient
    ) -> None:
        """The version log is metadata; only the head's body is served.

        One long-lived plan had 153 snapshots, and the detail read shipped the
        body of every one of them.
        """
        payload = _payload(body="first body")
        created = await client.post(API_PREFIX, json=payload)
        assert created.status_code == 201, created.text
        artifact_id = created.json()["artifact"]["id"]
        for body, why in (("second body", "revised"), ("third body", None)):
            resp = await client.post(
                API_PREFIX,
                json={**payload, "body": body, "change_description": why},
            )
            assert resp.status_code == 200, resp.text

        detail = await client.get(
            f"/api/v1/plan-library/{artifact_id}", params={"include_coord": "false"}
        )
        assert detail.status_code == 200, detail.text
        served = detail.json()
        assert served["body"] == "third body"

        versions = served["versions"]
        for version in versions:
            assert set(version) == {
                "id",
                "document_id",
                "version_number",
                "content_sha256",
                "change_description",
                "created_by",
                "created_at",
            }
        assert [v["version_number"] for v in versions] == [1, 2, 3]
        assert [v["change_description"] for v in versions] == [
            "initial capture",
            "revised",
            None,
        ]
        assert [v["content_sha256"] for v in versions] == [
            crud.compute_content_sha256(body)
            for body in ("first body", "second body", "third body")
        ]
        assert {v["document_id"] for v in versions} == {artifact_id}
        assert len({v["id"] for v in versions}) == 3
        assert all(v["created_by"] and v["created_at"] for v in versions)

    async def test_detail_reads_only_the_heads_body(
        self, async_db_session: AsyncSession, client: httpx.AsyncClient
    ) -> None:
        """One detail read loads ONE body, whatever the versions and edges."""
        ids = []
        for kind in ("investigation_prompt", "investigation_report"):
            resp = await client.post(API_PREFIX, json=_payload(kind=kind))
            assert resp.status_code == 201, resp.text
            ids.append(resp.json()["artifact"]["id"])
        edge = await client.post(
            f"{API_PREFIX}/{ids[0]}/edges",
            json={"to_id": ids[1], "relation": "produced_report"},
        )
        assert edge.status_code == 201, edge.text

        with captured_sql(await async_db_session.connection()) as statements:
            detail = await client.get(
                f"/api/v1/plan-library/{ids[0]}",
                params={"include_coord": "false"},
            )

        assert detail.status_code == 200, detail.text
        served = detail.json()
        assert [v["version_number"] for v in served["versions"]] == [1]
        assert [e["peer_kind"] for e in served["edges"]] == ["investigation_report"]
        body_reads = [
            sql
            for sql in statements
            if "work_artifacts.body" in sql or "work_artifact_versions.body" in sql
        ]
        assert len(body_reads) == 1, body_reads

    async def test_organization_id_in_the_body_is_refused(
        self, client: httpx.AsyncClient
    ) -> None:
        """A caller-supplied org must never reach the row (scope escalation).

        Until plan ``2026-09-03-wrong-key-reads-cannot-yield-a-silent-zero``
        Phase 4 the key was silently DROPPED and the write returned 201 under
        the caller's real organization; now ``extra="forbid"`` refuses it by
        name, so a caller that thought it was writing into another
        organization learns that it was not, instead of reading a 201.
        """
        forged = str(uuid4())
        resp = await client.post(API_PREFIX, json=_payload(organization_id=forged))
        assert resp.status_code == 422, resp.text
        locs = [
            tuple(err["loc"])
            for err in resp.json()["detail"]
            if err["type"] == "extra_forbidden"
        ]
        assert locs == [("body", "organization_id")]

    async def test_unknown_status_is_stored_not_rejected(
        self, client: httpx.AsyncClient
    ) -> None:
        resp = await client.post(
            API_PREFIX, json=_payload(status="SOMETHING NOBODY DEFINED")
        )
        assert resp.status_code == 201, resp.text
        assert resp.json()["artifact"]["status"] == "SOMETHING NOBODY DEFINED"

    async def test_unknown_kind_is_a_422_not_a_500(
        self, client: httpx.AsyncClient
    ) -> None:
        resp = await client.post(API_PREFIX, json=_payload(kind="not_a_kind"))
        assert resp.status_code == 422

    async def test_mismatched_client_digest_is_rejected(
        self, client: httpx.AsyncClient
    ) -> None:
        resp = await client.post(API_PREFIX, json=_payload(content_sha256="0" * 64))
        assert resp.status_code == 422
        assert "content_sha256" in resp.text

    async def test_dangling_work_unit_slug_reads_fine(
        self, client: httpx.AsyncClient
    ) -> None:
        dangling = f"phantom-{uuid4().hex[:8]}"
        created = await client.post(API_PREFIX, json=_payload(work_unit_slug=dangling))
        assert created.status_code == 201, created.text
        artifact_id = created.json()["artifact"]["id"]

        # `include_coord=false` keeps this a local read — the coord-resolution
        # behaviour has its own tests below, with the probe stubbed.
        detail = await client.get(
            f"{API_PREFIX}/{artifact_id}", params={"include_coord": "false"}
        )
        assert detail.status_code == 200
        assert detail.json()["work_unit_slug"] == dangling

        listed = await client.get(API_PREFIX, params={"work_unit_slug": dangling})
        assert listed.status_code == 200
        assert listed.json()["total"] == 1
        assert listed.json()["count"] == len(listed.json()["items"]) == 1

    async def test_list_page_count_is_the_page_length_not_the_total(
        self, client: httpx.AsyncClient
    ) -> None:
        """``count`` is ``len(items)`` for THIS page (plan
        ``2026-09-03-wrong-key-reads-cannot-yield-a-silent-zero`` D4);
        ``total`` counts from the page's start (the shared bounded-read
        contract), so on the first page it is the whole filter. A bounded page
        must say how long it is, and an empty page must say ``0``."""
        stem = _slug("count")
        for n in range(3):
            resp = await client.post(
                API_PREFIX, json=_payload(slug=f"{stem}-{n}", work_unit_slug=stem)
            )
            assert resp.status_code == 201, resp.text

        page = await client.get(
            API_PREFIX, params={"work_unit_slug": stem, "limit": "2"}
        )
        assert page.status_code == 200, page.text
        body = page.json()
        assert body["count"] == len(body["items"]) == 2
        assert body["total"] == 3
        assert body["truncated"] is True
        assert body["next_cursor"]

        rest = await client.get(
            API_PREFIX,
            params={
                "work_unit_slug": stem,
                "limit": "2",
                "cursor": body["next_cursor"],
            },
        )
        assert rest.json()["count"] == len(rest.json()["items"]) == 1
        assert rest.json()["total"] == 1
        assert rest.json()["truncated"] is False
        assert rest.json()["next_cursor"] is None

        empty = await client.get(
            API_PREFIX, params={"work_unit_slug": f"{stem}-absent"}
        )
        assert empty.status_code == 200, empty.text
        assert empty.json()["count"] == 0
        assert empty.json()["items"] == []

    @pytest.mark.parametrize(
        ("method", "path", "body", "extra"),
        [
            ("POST", "", _payload(), "organisation_id"),
            ("POST", "", _payload(), "work_unit_slig"),
            ("PATCH", "/{id}/kind", {"kind": "plan"}, "kind_locked"),
            (
                "POST",
                "/{id}/edges",
                {"to_id": str(uuid4()), "relation": "feeds"},
                "notes",
            ),
            ("PATCH", "/edges/{id}", {"to_id": str(uuid4())}, "from_id"),
        ],
    )
    async def test_every_write_body_refuses_an_unknown_key(
        self,
        client: httpx.AsyncClient,
        method: str,
        path: str,
        body: dict,
        extra: str,
    ) -> None:
        """Every request model carries ``extra="forbid"``: an unknown body
        key is a 422 whose ``loc`` names the key, never a field that is
        silently dropped on the way into the row. ``{id}`` is a random UUID
        because the refusal must happen BEFORE any lookup."""
        resp = await client.request(
            method,
            f"{API_PREFIX}{path.replace('{id}', str(uuid4()))}",
            json={**body, extra: "anything"},
        )
        assert resp.status_code == 422, resp.text
        locs = [
            tuple(err["loc"])
            for err in resp.json()["detail"]
            if err["type"] == "extra_forbidden"
        ]
        assert locs == [("body", extra)]

    async def test_edges_both_directions_over_http(
        self, client: httpx.AsyncClient
    ) -> None:
        prompt = (
            await client.post(
                API_PREFIX,
                json=_payload(kind="investigation_prompt", body="investigate"),
            )
        ).json()["artifact"]
        report = (
            await client.post(
                API_PREFIX,
                json=_payload(kind="investigation_report", body="findings"),
            )
        ).json()["artifact"]
        plan = (await client.post(API_PREFIX, json=_payload(body="the plan"))).json()[
            "artifact"
        ]

        outgoing = await client.post(
            f"{API_PREFIX}/{prompt['id']}/edges",
            json={"to_id": report["id"], "relation": "produced_report"},
        )
        assert outgoing.status_code == 201, outgoing.text
        assert outgoing.json()["direction"] == "outgoing"
        assert outgoing.json()["peer_slug"] == report["slug"]

        incoming = await client.post(
            f"{API_PREFIX}/{plan['id']}/edges",
            json={"from_id": report["id"], "relation": "feeds"},
        )
        assert incoming.status_code == 201, incoming.text
        assert incoming.json()["direction"] == "incoming"
        assert incoming.json()["from_id"] == report["id"]
        assert incoming.json()["to_id"] == plan["id"]

        # The report sits in the middle: one incoming, one outgoing.
        detail = await client.get(f"{API_PREFIX}/{report['id']}")
        directions = sorted(e["direction"] for e in detail.json()["edges"])
        assert directions == ["incoming", "outgoing"]

    async def test_edge_requires_exactly_one_endpoint(
        self, client: httpx.AsyncClient
    ) -> None:
        a = (await client.post(API_PREFIX, json=_payload(body="a"))).json()["artifact"]
        b = (await client.post(API_PREFIX, json=_payload(body="b"))).json()["artifact"]

        neither = await client.post(
            f"{API_PREFIX}/{a['id']}/edges", json={"relation": "feeds"}
        )
        assert neither.status_code == 422

        both = await client.post(
            f"{API_PREFIX}/{a['id']}/edges",
            json={"to_id": b["id"], "from_id": b["id"], "relation": "feeds"},
        )
        assert both.status_code == 422

    async def test_edge_to_itself_is_refused(self, client: httpx.AsyncClient) -> None:
        """A self-edge makes a plan its own permanently-unmet dependency.

        ``/candidates`` walks ``depends_on`` to decide readiness, so
        ``A depends_on A`` removes A from every candidate page forever with no
        visible cause. Both spellings are refused — the outgoing one and the
        incoming one, which produce the identical row.
        """
        a = (await client.post(API_PREFIX, json=_payload(body="self"))).json()[
            "artifact"
        ]

        outgoing = await client.post(
            f"{API_PREFIX}/{a['id']}/edges",
            json={"to_id": a["id"], "relation": "depends_on"},
        )
        assert outgoing.status_code == 422, outgoing.text
        assert "itself" in outgoing.text

        incoming = await client.post(
            f"{API_PREFIX}/{a['id']}/edges",
            json={"from_id": a["id"], "relation": "depends_on"},
        )
        assert incoming.status_code == 422, incoming.text

        # And nothing was written by either attempt.
        detail = await client.get(
            f"{API_PREFIX}/{a['id']}", params={"include_coord": "false"}
        )
        assert detail.json()["edges"] == []

    async def test_edge_to_missing_artifact_is_404(
        self, client: httpx.AsyncClient
    ) -> None:
        a = (await client.post(API_PREFIX, json=_payload(body="anchor"))).json()[
            "artifact"
        ]
        resp = await client.post(
            f"{API_PREFIX}/{a['id']}/edges",
            json={"to_id": str(uuid4()), "relation": "feeds"},
        )
        assert resp.status_code == 404

    async def test_divergent_route_over_http(self, client: httpx.AsyncClient) -> None:
        slug = _slug("http-drift")
        await client.post(
            API_PREFIX,
            json=_payload(slug=slug, body="web copy", source_repo="qontinui-web"),
        )
        await client.post(
            API_PREFIX,
            json=_payload(slug=slug, body="runner copy", source_repo="qontinui-runner"),
        )

        resp = await client.get(f"{API_PREFIX}/divergent")
        assert resp.status_code == 200, resp.text
        groups = [g for g in resp.json()["groups"] if g["slug"] == slug]
        assert len(groups) == 1
        assert groups[0]["variant_count"] == 2

    async def test_divergent_variants_carry_their_capture_source(
        self, client: httpx.AsyncClient
    ) -> None:
        """Each copy says HOW it got into the store — the fork view's
        "scanner copy vs. hand-posted copy" cue reads it off the wire."""
        slug = _slug("captured-by-drift")
        await client.post(
            API_PREFIX,
            json=_payload(
                slug=slug,
                body="scanned copy",
                source_repo="qontinui-web",
                captured_by="runner_scan",
            ),
        )
        await client.post(
            API_PREFIX,
            json=_payload(
                slug=slug,
                body="operator copy",
                source_repo="qontinui-runner",
                captured_by="operator",
            ),
        )

        resp = await client.get(f"{API_PREFIX}/divergent")
        assert resp.status_code == 200, resp.text
        (group,) = [g for g in resp.json()["groups"] if g["slug"] == slug]
        by_repo = {v["source_repo"]: v["captured_by"] for v in group["variants"]}
        assert by_repo == {"qontinui-web": "runner_scan", "qontinui-runner": "operator"}

    async def test_get_missing_artifact_is_404(self, client: httpx.AsyncClient) -> None:
        resp = await client.get(f"{API_PREFIX}/{uuid4()}")
        assert resp.status_code == 404

    async def test_diagnostic_kind_and_intent_refs_round_trip(
        self, client: httpx.AsyncClient
    ) -> None:
        """A ``diagnostic`` upsert is a 201 and ``intent_refs`` echoes back.

        Plan ``2026-09-06-work-artifacts-kinds-and-edges-cannot-express-a-refutation``.
        Before ``plan_library_04_diagnostic_refutes`` the kind was a 422 at the
        ``Literal`` and a CHECK violation beneath it, and there was no column
        to put the citation in.
        """
        ref = "success_metric/development-speed"
        created = await client.post(
            API_PREFIX,
            json=_payload(
                kind="diagnostic",
                title="pr_fix / red_main_fix are inert",
                body="25,253 consults, 0 dispatched",
                intent_refs=[ref, "domain_spec/merge-train"],
            ),
        )
        assert created.status_code == 201, created.text
        artifact = created.json()["artifact"]
        assert artifact["kind"] == "diagnostic"
        assert artifact["intent_refs"] == [ref, "domain_spec/merge-train"]
        # An explicit (non-heuristic) write locks the kind, as for every kind.
        assert artifact["kind_locked"] is True

        detail = await client.get(f"{API_PREFIX}/{artifact['id']}")
        assert detail.status_code == 200, detail.text
        assert detail.json()["kind"] == "diagnostic"
        assert detail.json()["intent_refs"] == [ref, "domain_spec/merge-train"]

        listed = await client.get(API_PREFIX, params={"intent_ref": ref})
        assert listed.status_code == 200, listed.text
        assert [i["id"] for i in listed.json()["items"]] == [artifact["id"]]
        assert listed.json()["items"][0]["intent_refs"] == [
            ref,
            "domain_spec/merge-train",
        ]

        none = await client.get(
            API_PREFIX, params={"intent_ref": "success_metric/uncited"}
        )
        assert none.status_code == 200, none.text
        assert none.json()["total"] == 0

    async def test_intent_refs_are_metadata_and_move_without_a_version(
        self, client: httpx.AsyncClient
    ) -> None:
        """Correcting the citation on an unchanged body is stored, not versioned.

        ``intent_refs`` rides in the same metadata tuple as ``repos``: a
        re-post with the same body and a different citation answers
        ``changed=true`` with ``current_version`` untouched, and a byte-identical
        re-post (same citation) is the full no-op.
        """
        payload = _payload(
            kind="diagnostic", body="stable body", intent_refs=["success_metric/a"]
        )
        first = await client.post(API_PREFIX, json=payload)
        assert first.status_code == 201, first.text
        artifact_id = first.json()["artifact"]["id"]

        corrected = await client.post(
            API_PREFIX, json={**payload, "intent_refs": ["success_metric/b"]}
        )
        # 200, not 201: the row already existed and was updated in place.
        assert corrected.status_code == 200, corrected.text
        assert corrected.json()["changed"] is True
        assert corrected.json()["artifact"]["id"] == artifact_id
        assert corrected.json()["artifact"]["intent_refs"] == ["success_metric/b"]
        assert corrected.json()["artifact"]["current_version"] == 1

        same = await client.post(
            API_PREFIX, json={**payload, "intent_refs": ["success_metric/b"]}
        )
        assert same.status_code == 200, same.text
        assert same.json()["changed"] is False
        assert same.headers.get("x-artifact-unchanged") == "true"

        moved_to_b = await client.get(
            API_PREFIX, params={"intent_ref": "success_metric/b"}
        )
        assert [i["id"] for i in moved_to_b.json()["items"]] == [artifact_id]
        left_a = await client.get(API_PREFIX, params={"intent_ref": "success_metric/a"})
        assert left_a.json()["total"] == 0

    async def _create_cited(self, client: httpx.AsyncClient) -> tuple[dict, str]:
        """Create a row citing ``success_metric/a``; return the same payload
        WITHOUT the ``intent_refs`` key, and the row's id."""
        payload = _payload(kind="diagnostic", body="stable body")
        assert "intent_refs" not in payload
        created = await client.post(
            API_PREFIX, json={**payload, "intent_refs": ["success_metric/a"]}
        )
        assert created.status_code == 201, created.text
        assert created.json()["artifact"]["intent_refs"] == ["success_metric/a"]
        return payload, created.json()["artifact"]["id"]

    async def _stored_and_filtered(
        self, client: httpx.AsyncClient, artifact_id: str
    ) -> tuple[list[str], list[str]]:
        """The row's stored list, and the ids the ``intent_ref`` filter serves."""
        detail = await client.get(f"{API_PREFIX}/{artifact_id}")
        assert detail.status_code == 200, detail.text
        listed = await client.get(API_PREFIX, params={"intent_ref": "success_metric/a"})
        assert listed.status_code == 200, listed.text
        return detail.json()["intent_refs"], [i["id"] for i in listed.json()["items"]]

    async def test_an_upsert_without_intent_refs_keeps_the_stored_list(
        self, client: httpx.AsyncClient
    ) -> None:
        """An absent key says nothing about citations, so it clears none.

        The runner's scanner and its loopback write door never send the key;
        every re-push of theirs used to empty a list another door had set.
        """
        payload, artifact_id = await self._create_cited(client)

        again = await client.post(API_PREFIX, json=payload)
        assert again.status_code == 200, again.text
        assert again.json()["changed"] is False

        stored, filtered = await self._stored_and_filtered(client, artifact_id)
        assert stored == ["success_metric/a"]
        assert filtered == [artifact_id]

    async def test_a_new_version_without_intent_refs_keeps_the_stored_list(
        self, client: httpx.AsyncClient
    ) -> None:
        """The same rule on the arm that appends a version."""
        payload, artifact_id = await self._create_cited(client)

        revised = await client.post(API_PREFIX, json={**payload, "body": "new body"})
        assert revised.status_code == 200, revised.text
        assert revised.json()["changed"] is True
        assert revised.json()["artifact"]["current_version"] == 2

        stored, filtered = await self._stored_and_filtered(client, artifact_id)
        assert stored == ["success_metric/a"]
        assert filtered == [artifact_id]

    async def test_a_scanner_status_correction_keeps_the_stored_list(
        self, client: httpx.AsyncClient
    ) -> None:
        """What a runner scan posts: a heuristic ``kind`` guess that disagrees
        with the locked row, a moved ``status`` and no ``intent_refs``. The
        status lands; the locked kind and the list stay."""
        payload, artifact_id = await self._create_cited(client)

        rescanned = await client.post(
            API_PREFIX,
            json={
                **payload,
                "kind": "plan",
                "kind_is_heuristic": True,
                "captured_by": "runner_scan",
                "status": "shipped",
            },
        )
        assert rescanned.status_code == 200, rescanned.text
        assert rescanned.json()["changed"] is True
        artifact = rescanned.json()["artifact"]
        assert artifact["id"] == artifact_id
        assert artifact["kind"] == "diagnostic"
        assert artifact["status"] == "shipped"
        assert artifact["current_version"] == 1

        stored, filtered = await self._stored_and_filtered(client, artifact_id)
        assert stored == ["success_metric/a"]
        assert filtered == [artifact_id]

    async def test_an_explicit_empty_intent_refs_clears_the_list(
        self, client: httpx.AsyncClient
    ) -> None:
        payload, artifact_id = await self._create_cited(client)

        cleared = await client.post(API_PREFIX, json={**payload, "intent_refs": []})
        assert cleared.status_code == 200, cleared.text
        assert cleared.json()["changed"] is True

        stored, filtered = await self._stored_and_filtered(client, artifact_id)
        assert stored == []
        assert filtered == []

    async def test_a_null_intent_refs_is_refused_and_writes_nothing(
        self, client: httpx.AsyncClient
    ) -> None:
        payload, artifact_id = await self._create_cited(client)

        refused = await client.post(API_PREFIX, json={**payload, "intent_refs": None})
        assert refused.status_code == 422, refused.text

        stored, filtered = await self._stored_and_filtered(client, artifact_id)
        assert stored == ["success_metric/a"]
        assert filtered == [artifact_id]

    async def test_a_first_write_without_intent_refs_starts_empty(
        self, client: httpx.AsyncClient
    ) -> None:
        payload = _payload(kind="diagnostic", body="uncited")
        assert "intent_refs" not in payload
        created = await client.post(API_PREFIX, json=payload)
        assert created.status_code == 201, created.text

        detail = await client.get(f"{API_PREFIX}/{created.json()['artifact']['id']}")
        assert detail.status_code == 200, detail.text
        assert detail.json()["intent_refs"] == []

    async def test_list_filters_over_http(self, client: httpx.AsyncClient) -> None:
        await client.post(
            API_PREFIX,
            json=_payload(
                kind="handoff",
                title="Handoff for the merge train",
                body="context transfer notes",
                repos=["coord"],
            ),
        )
        by_kind = await client.get(API_PREFIX, params={"kind": "handoff"})
        assert by_kind.status_code == 200
        assert by_kind.json()["total"] >= 1
        assert all(i["kind"] == "handoff" for i in by_kind.json()["items"])

        by_repo = await client.get(API_PREFIX, params={"repo": "coord"})
        assert by_repo.json()["total"] >= 1

        by_q = await client.get(API_PREFIX, params={"q": "transfer"})
        assert by_q.json()["total"] >= 1

        # A hyphenated phrase whose words are prose in the body, and a pasted
        # filename whose text is in neither title nor body — both through the
        # route. The token keeps the match to this test's own row.
        token = f"zq{uuid4().hex[:10]}"
        slug = f"2026-08-31-devops-{token}"
        created = await client.post(
            API_PREFIX,
            json=_payload(
                slug=slug,
                title="CI duplication",
                body=f"an unfiltered push trigger {token} runs the suite twice",
            ),
        )
        artifact_id = created.json()["artifact"]["id"]
        for q in (f"unfiltered-push-trigger-{token}", f"plans/{slug.upper()}.md"):
            found = await client.get(API_PREFIX, params={"q": q})
            assert found.status_code == 200, found.text
            assert [i["id"] for i in found.json()["items"]] == [artifact_id], q


class TestWorkUnitSlugIsExact:
    """``work_unit_slug=`` is exact equality, pinned over HTTP.

    Phase 4 of ``2026-09-03-coord-agent-doors-honour-or-refuse-every-parameter``.
    The dossier (``agent-door-filters-silently-ignored``) recorded an absurd
    stem returning ONE row on 2026-08-28. That did not reproduce on the
    deployed build (``total: 0`` on 2026-09-03), and ``crud/work_artifact.py``
    filters ``WorkArtifact.work_unit_slug == work_unit_slug`` — but a live
    zero on a frozen corpus is only *consistent with* exactness. This is the
    proof: two artifacts whose stems share a prefix (``abc`` / ``abc-longer``),
    and the shorter one must select exactly one row on every route that takes
    the filter (the list and ``/export`` — ``/candidates`` does not implement
    it, which the strict-query contract now says out loud with a 422 instead
    of returning an unfiltered page; see ``tests/test_strict_query.py``).
    """

    @staticmethod
    async def _two_prefixed_stems(db: AsyncSession) -> tuple[str, str]:
        """Two plans on stems ``<abc>`` and ``<abc>-longer``.

        Returns ``(short_stem, short_slug)`` — the stem a test filters on and
        the artifact slug that filter must select alone. The longer stem's
        artifact exists only to be the row a prefix or LIKE match would also
        return.
        """
        short_stem = _slug("abc")
        short_slug = _slug("exact-short")
        await _upsert(
            db,
            org_id=None,
            slug=short_slug,
            body="# the short stem",
            work_unit_slug=short_stem,
        )
        await _upsert(
            db,
            org_id=None,
            slug=_slug("exact-long"),
            body="# the longer stem",
            work_unit_slug=f"{short_stem}-longer",
        )
        return short_stem, short_slug

    async def test_list_selects_only_the_exact_stem(
        self, async_db_session: AsyncSession, client: httpx.AsyncClient
    ) -> None:
        short_stem, short_slug = await self._two_prefixed_stems(async_db_session)

        resp = await client.get(
            API_PREFIX, params={"kind": "plan", "work_unit_slug": short_stem}
        )
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["total"] == 1
        assert [i["slug"] for i in body["items"]] == [short_slug]
        assert body["items"][0]["work_unit_slug"] == short_stem

    async def test_list_absurd_stem_is_zero_rows(
        self, async_db_session: AsyncSession, client: httpx.AsyncClient
    ) -> None:
        await self._two_prefixed_stems(async_db_session)

        resp = await client.get(
            API_PREFIX,
            params={
                "kind": "plan",
                "work_unit_slug": f"absurd-stem-that-cannot-exist-{uuid4().hex}",
            },
        )
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert (
            body["items"],
            body["count"],
            body["total"],
            body["truncated"],
            body["next_cursor"],
            body["limit"],
        ) == ([], 0, 0, False, None, 50)
        # The zero is not the whole answer: the corpus is NOT empty, so this
        # reads as "no such stem" rather than "no plans at all" (D1 of
        # 2026-08-27-plan-corpus-read-path-is-dark).
        assert body["corpus_health"]["plan_count"] == 2

    async def test_export_manifest_selects_only_the_exact_stem(
        self, async_db_session: AsyncSession, client: httpx.AsyncClient
    ) -> None:
        short_stem, short_slug = await self._two_prefixed_stems(async_db_session)

        resp = await client.get(
            f"{API_PREFIX}/export",
            params={"kind": "plan", "work_unit_slug": short_stem},
        )
        assert resp.status_code == 200, resp.text
        assert json.loads(resp.headers["x-bounded-read"])["count"] == 1
        manifest = json.loads(
            zipfile.ZipFile(io.BytesIO(resp.content)).read("manifest.json")
        )
        assert [a["slug"] for a in manifest["artifacts"]] == [short_slug]
        assert manifest["truncated"] is False

    async def test_export_absurd_stem_is_an_empty_manifest(
        self, async_db_session: AsyncSession, client: httpx.AsyncClient
    ) -> None:
        await self._two_prefixed_stems(async_db_session)

        resp = await client.get(
            f"{API_PREFIX}/export",
            params={
                "kind": "plan",
                "work_unit_slug": f"absurd-stem-that-cannot-exist-{uuid4().hex}",
            },
        )
        assert resp.status_code == 200, resp.text
        assert json.loads(resp.headers["x-bounded-read"])["count"] == 0
        manifest = json.loads(
            zipfile.ZipFile(io.BytesIO(resp.content)).read("manifest.json")
        )
        assert manifest["artifacts"] == []
        assert manifest["truncated"] is False


class TestSlugFilter:
    """``?slug=`` — the exact by-stem door that finds a plan whoever wrote it.

    Phase 3 of ``2026-08-27-plan-corpus-read-path-is-dark`` (D4). ``slug`` is
    the artifact's OWN identifier (part of the unique key, never null); the
    scanner writes the file stem into it and a hand-``POST`` writes what it
    sends. ``work_unit_slug`` is the nullable soft link the scanner writes for
    ``kind=plan`` only — so a hand-``POST``ed row without it was unreachable
    by stem, and an agent had to page ``?kind=plan&limit=200`` and match the
    ``slug`` field itself.
    """

    @staticmethod
    async def _scanner_and_hand_posted(db: AsyncSession) -> tuple[str, str]:
        """A scanner-written plan (stem in BOTH columns) and a hand-POSTed
        one (stem in ``slug`` only). Returns the two stems."""
        scanned = _slug("2026-09-05-scanned")
        posted = _slug("2026-09-05-posted")
        await crud.upsert_artifact(
            db,
            org_id=None,
            user_id=None,
            kind="plan",
            slug=scanned,
            title="scanned",
            status="VETTED",
            body="# scanned",
            source_path=f"plans/{scanned}.md",
            source_repo="qontinui-dev-notes/plans",
            work_unit_slug=scanned,
            repos=[],
            authored_at=None,
            captured_by="runner_scan",
            change_description=None,
            created_by="scanner",
            kind_is_heuristic=True,
        )
        await _upsert(db, org_id=None, slug=posted, body="# posted")
        # A prefix neighbour, so exactness is proven rather than assumed.
        await _upsert(db, org_id=None, slug=f"{posted}-longer", body="# longer")
        return scanned, posted

    async def test_slug_finds_scanner_written_and_hand_posted_rows(
        self, async_db_session: AsyncSession, client: httpx.AsyncClient
    ) -> None:
        scanned, posted = await self._scanner_and_hand_posted(async_db_session)

        for stem in (scanned, posted):
            resp = await client.get(API_PREFIX, params={"kind": "plan", "slug": stem})
            assert resp.status_code == 200, resp.text
            body = resp.json()
            assert body["total"] == 1, stem
            assert [i["slug"] for i in body["items"]] == [stem]

    async def test_work_unit_slug_finds_only_the_scanner_written_row(
        self, async_db_session: AsyncSession, client: httpx.AsyncClient
    ) -> None:
        scanned, posted = await self._scanner_and_hand_posted(async_db_session)

        hit = await client.get(
            API_PREFIX, params={"kind": "plan", "work_unit_slug": scanned}
        )
        assert hit.json()["total"] == 1
        assert hit.json()["items"][0]["slug"] == scanned

        # The hand-POSTed row declares no work unit, so the soft-link door
        # cannot see it — which is the gap `slug` closes.
        miss = await client.get(
            API_PREFIX, params={"kind": "plan", "work_unit_slug": posted}
        )
        assert miss.status_code == 200, miss.text
        assert miss.json()["total"] == 0
        assert miss.json()["items"] == []

    async def test_slug_is_exact_not_a_prefix(
        self, async_db_session: AsyncSession, client: httpx.AsyncClient
    ) -> None:
        _, posted = await self._scanner_and_hand_posted(async_db_session)
        resp = await client.get(API_PREFIX, params={"slug": posted})
        assert [i["slug"] for i in resp.json()["items"]] == [posted]

        resp = await client.get(API_PREFIX, params={"slug": posted[:-3]})
        assert resp.json()["total"] == 0

    async def test_export_honours_the_slug_filter(
        self, async_db_session: AsyncSession, client: httpx.AsyncClient
    ) -> None:
        """The export shares ``_apply_filters`` with the list, verbatim."""
        _, posted = await self._scanner_and_hand_posted(async_db_session)
        resp = await client.get(f"{API_PREFIX}/export", params={"slug": posted})
        assert resp.status_code == 200, resp.text
        assert json.loads(resp.headers["x-bounded-read"])["count"] == 1
        manifest = json.loads(
            zipfile.ZipFile(io.BytesIO(resp.content)).read("manifest.json")
        )
        assert [a["slug"] for a in manifest["artifacts"]] == [posted]


async def _seed_scan_roots(
    db: AsyncSession, *, behinds: tuple[int, ...], org_id: UUID | None = None
) -> list[UUID]:
    """One fresh, exact ``measured`` reading per ``behinds`` entry.

    Written through the real upsert into ``org_id`` — by default the NULL
    organization bucket, which is where ``api_user`` (no personal
    organization) reads.
    """
    from app.crud import plan_scan_root as scan_root_crud

    now = datetime.now(UTC)
    device_ids: list[UUID] = []
    for behind in behinds:
        device_id = uuid4()
        await scan_root_crud.upsert_observation(
            db,
            org_id=org_id,
            device_id=device_id,
            fields={
                "state": "measured",
                "plans_dir": "/w/qontinui-dev-notes/plans",
                "repo_root": "/w/qontinui-dev-notes",
                "source_repo": "qontinui-dev-notes/plans",
                "default_ref": "origin/main",
                "ref_sha": "a" * 40,
                "head_sha": "b" * 40,
                "behind": behind,
                "ahead": 0,
                "ref_age_secs": 120,
                "counts_are_floors": False,
                "detail": None,
                "observed_at": now,
            },
        )
        device_ids.append(device_id)
    return device_ids


async def _get_scan_roots_route(db: AsyncSession, user) -> dict:
    """``GET /plan-library/scan-roots`` for ``user``, on its own app.

    Its own app because mounting that router AFTER ``plan_library``'s would
    let ``GET /{artifact_id}`` swallow the path (see the route-order note in
    ``plan_library_scan_roots.py``).
    """
    from app.api.deps import current_active_user_optional, get_async_db
    from app.api.v1.endpoints.plan_library_scan_roots import router

    app = FastAPI()
    app.dependency_overrides[current_active_user_optional] = lambda: user

    async def _db_override():
        yield db

    app.dependency_overrides[get_async_db] = _db_override
    app.include_router(router, prefix=API_PREFIX)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as http_client:
        resp = await http_client.get(f"{API_PREFIX}/scan-roots")
    assert resp.status_code == 200, resp.text
    return resp.json()


def _without_request_clock(scan_roots: dict) -> dict:
    """Drop the one field two reads a moment apart may legitimately differ on."""
    return {
        **scan_roots,
        "rows": [
            {k: v for k, v in row.items() if k != "observation_age_secs"}
            for row in scan_roots["rows"]
        ],
    }


def _without_coverage(scan_roots: dict) -> dict:
    """Drop the pair the two renderings DELIBERATELY differ on.

    D2 of ``2026-09-15-captured-vs-authored-coverage-is-a-set-difference``: the
    dedicated ``GET /plan-library/scan-roots`` computes the coverage set
    difference and the ``corpus_health`` rendering does not, because that block
    rides every ``/plan-library`` list page and ``/candidates`` — an anti-join
    over every authored stem would be charged to each of them.

    Before coverage existed the two blocks were identical and the test asserted
    exactly that. They are still identical in every reading and every roll-up;
    they differ in this pair alone. This helper removes it from the equality so
    the caller can pin the divergence EXPLICITLY rather than let a blanket
    comparison hide which fields moved and why.
    """
    return {
        k: v for k, v in scan_roots.items() if k not in ("coverage", "coverage_detail")
    }


class TestCorpusHealth:
    """``corpus_health`` rides on every list page (Phase 2 of
    ``2026-08-27-plan-corpus-read-path-is-dark``, D1).

    The read that was dark: a ``200`` with ``items: []`` from a corpus the
    body sync had never populated read exactly like "no such plan". With
    ``plan_count`` beside it, a zero on a frozen corpus and a zero on a real
    absence are different findings — and ``newest_updated_at`` says how long
    ago the corpus last moved at all.
    """

    async def test_empty_corpus_says_so(self, client: httpx.AsyncClient) -> None:
        resp = await client.get(API_PREFIX, params={"kind": "plan"})
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["items"] == []
        health = body["corpus_health"]
        assert health["artifact_count"] == 0
        assert health["plan_count"] == 0
        # Empty is null, never an epoch: "frozen since 1970" is a different
        # (and wrong) claim from "nothing here".
        assert health["newest_updated_at"] is None
        # The capture census is the /capture-health shape, zeros included.
        assert health["capture"]["total"] == 0
        assert {d["captured_by"] for d in health["capture"]["doors"]} >= {
            "runner_scan",
            "agent",
            "operator",
        }
        assert health["capture"]["newest_updated_at"] is None

    async def test_seeded_corpus_reports_counts_and_freshness(
        self, client: httpx.AsyncClient
    ) -> None:
        await client.post(API_PREFIX, json=_payload(kind="plan"))
        await client.post(API_PREFIX, json=_payload(kind="plan"))
        newest = await client.post(
            API_PREFIX, json=_payload(kind="handoff", captured_by="runner_scan")
        )
        assert newest.status_code == 201, newest.text

        # A FILTERED page whose filter matches nothing still reports the
        # unfiltered corpus: the filter is what was asked, the health is what
        # it was asked of.
        resp = await client.get(
            API_PREFIX, params={"kind": "plan", "slug": "nothing-like-this"}
        )
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["items"] == []
        health = body["corpus_health"]
        assert health["artifact_count"] == 3
        assert health["plan_count"] == 2
        assert health["newest_updated_at"] == newest.json()["artifact"]["updated_at"]
        assert health["capture"]["total"] == 3
        doors = {d["captured_by"]: d for d in health["capture"]["doors"]}
        assert doors["agent"]["count"] == 2
        assert doors["runner_scan"]["count"] == 1
        assert health["capture"]["newest_updated_at"] == health["newest_updated_at"]

    async def test_capture_health_and_list_census_agree(
        self, client: httpx.AsyncClient
    ) -> None:
        """Same query, same numbers — the two reads cannot disagree."""
        await client.post(API_PREFIX, json=_payload(captured_by="runner_scan"))
        await client.post(API_PREFIX, json=_payload(captured_by="agent"))

        via_list = (await client.get(API_PREFIX)).json()["corpus_health"]["capture"]
        via_route = (await client.get(f"{API_PREFIX}/capture-health")).json()
        assert via_list == via_route
        assert via_route["newest_updated_at"] is not None

    async def test_scan_roots_is_unknown_when_no_device_has_reported(
        self, client: httpx.AsyncClient
    ) -> None:
        """No readings is UNKNOWN on the list page too, never "all current".

        Plan ``2026-09-11-the-plan-corpus-scan-root-does-not-report-its-own-drift``:
        a runner whose build predates the report sends nothing, and that
        silence must not read as a corpus whose feeders are in step.
        """
        scan_roots = (await client.get(API_PREFIX)).json()["corpus_health"][
            "scan_roots"
        ]
        assert scan_roots["state"] == "unknown"
        assert scan_roots["detail"].startswith("no_observation:")
        assert scan_roots["rows"] == []
        assert scan_roots["by_source_repo"] == []

    async def test_scan_roots_carries_every_reading_and_the_rollup(
        self,
        client: httpx.AsyncClient,
        async_db_session: AsyncSession,
        api_user,
    ) -> None:
        """Each device's reading rides on the page, folded per scan source.

        And it is ``GET /plan-library/scan-roots`` — the same builder — so
        the two reads agree on everything but the per-request age.
        """
        current, lagging = await _seed_scan_roots(async_db_session, behinds=(3, 254))

        # A filtered page that matches nothing still carries the whole
        # corpus's feeders: the filter is what was asked, not what of.
        resp = await client.get(API_PREFIX, params={"slug": "nothing-like-this"})
        assert resp.status_code == 200, resp.text
        scan_roots = resp.json()["corpus_health"]["scan_roots"]

        assert scan_roots["state"] == "reported"
        assert scan_roots["count"] == scan_roots["fresh_count"] == 2
        assert {r["device_id"] for r in scan_roots["rows"]} == {
            str(current),
            str(lagging),
        }
        (rollup,) = scan_roots["by_source_repo"]
        assert rollup["source_repo"] == "qontinui-dev-notes/plans"
        assert rollup["state"] == "measured"
        assert rollup["min_behind"] == 3
        assert rollup["min_behind_is_floor"] is False
        assert rollup["least_behind_device_ids"] == [str(current)]
        assert rollup["lagging_device_ids"] == [str(lagging)]

        via_route = await _get_scan_roots_route(async_db_session, api_user)

        # The two renderings agree on every reading and every roll-up...
        assert _without_coverage(
            _without_request_clock(scan_roots)
        ) == _without_coverage(_without_request_clock(via_route))

        # ...and differ on exactly the coverage pair, by D2. Pinned here rather
        # than dropped silently, because "the corpus-health block does not
        # compute coverage" and "coverage came back empty" are different facts
        # and the whole feature exists to stop an empty reading being mistaken
        # for a complete one.
        assert scan_roots["coverage"] == []
        assert scan_roots["coverage_detail"] is not None
        assert scan_roots["coverage_detail"].startswith("not_computed_here:")

        # The dedicated route DOES compute it. These feeders carry no census,
        # so the entry is `unknown` with a reason — never a zero, and never an
        # omitted key.
        assert via_route["coverage_detail"] is None
        assert [e["source_repo"] for e in via_route["coverage"]] == [
            "qontinui-dev-notes/plans"
        ]
        (entry,) = via_route["coverage"]
        assert entry["state"] == "unknown"
        assert entry["detail"] is not None and entry["detail"].startswith("no_census:")
        assert entry["captured"] is None
        assert entry["authored_not_captured"] is None
        assert entry["out_of_scope_artifact_count"] is None

    async def test_scan_roots_never_carries_another_organizations_devices(
        self, async_db_session: AsyncSession
    ) -> None:
        """Device ids, paths and SHAs of another tenant's feeders stay out.

        Every other test here reads as ``api_user``, whose scope IS the NULL
        bucket, so dropping the org scope from the corpus-health read changes
        nothing for them. This caller has a real personal organization, and
        readings sit in BOTH the NULL bucket and a third organization — so an
        unscoped read shows up here as extra rows. Mutation-proved: passing
        ``org_id=None`` to the read in ``_load_corpus_health`` fails this test.
        """
        from app.models.organization import Organization
        from app.models.user import User

        user = User(
            email=f"planlib_org_{uuid4().hex[:8]}@example.com",
            username=f"planlib_org_{uuid4().hex[:8]}",
            full_name="Plan Library Org Tester",
            is_active=True,
            is_verified=True,
        )
        async_db_session.add(user)
        await async_db_session.commit()
        await async_db_session.refresh(user)
        org = Organization(
            name=f"Personal {uuid4().hex[:6]}",
            slug=f"personal-{uuid4().hex[:10]}",
            owner_id=user.id,
            settings={"is_personal": True},
        )
        async_db_session.add(org)
        await async_db_session.commit()
        await async_db_session.refresh(org)

        (mine,) = await _seed_scan_roots(async_db_session, behinds=(3,), org_id=org.id)
        await _seed_scan_roots(async_db_session, behinds=(1,))
        await _seed_scan_roots(async_db_session, behinds=(2,), org_id=uuid4())

        app = _build_app(db_session=async_db_session, user=user)
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as org_client:
            resp = await org_client.get(API_PREFIX)
        assert resp.status_code == 200, resp.text
        scan_roots = resp.json()["corpus_health"]["scan_roots"]

        assert [r["device_id"] for r in scan_roots["rows"]] == [str(mine)]
        assert scan_roots["count"] == 1
        (rollup,) = scan_roots["by_source_repo"]
        assert rollup["min_behind"] == 3

    async def test_a_failed_scan_root_read_degrades_to_unknown_not_a_500(
        self,
        client: httpx.AsyncClient,
        async_db_session: AsyncSession,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        """The drift report is report-only beside the corpus read.

        A failing read of it must neither fail the page nor pass as "no
        drift": the page is served, its counts intact, and ``scan_roots``
        says ``read_failed``.

        The failure is a REAL failing statement on the request's session, not a
        Python exception raised before any SQL: an aborted Postgres transaction
        rejects every later statement, and that — not the exception — is what
        the savepoint exists to contain. So the session is used again
        afterwards. Mutation-proved: removing only ``begin_nested()`` (keeping
        the ``except``) fails the second request.
        """
        from app.services.plan_library import corpus_health

        await client.post(API_PREFIX, json=_payload(kind="plan"))
        await _seed_scan_roots(async_db_session, behinds=(3,))

        async def _broken(db: AsyncSession, **_kwargs: object) -> None:
            await db.execute(text("SELECT 1 / 0"))

        monkeypatch.setattr(corpus_health.scan_root_crud, "list_observations", _broken)

        resp = await client.get(API_PREFIX)
        assert resp.status_code == 200, resp.text
        health = resp.json()["corpus_health"]
        assert health["plan_count"] == 1
        assert health["scan_roots"]["state"] == "unknown"
        assert health["scan_roots"]["detail"].startswith("read_failed:")
        assert health["scan_roots"]["rows"] == []
        assert "division" not in health["scan_roots"]["detail"]

        # The failed statement was contained: the session still answers.
        again = await client.get(API_PREFIX)
        assert again.status_code == 200, again.text
        assert again.json()["corpus_health"]["plan_count"] == 1


class TestStrictQueryKeepsEveryDeclaredKey:
    """The strict route class refuses UNKNOWN keys only — never a declared one.

    The refusal half (422, body shape, alias handling) is DB-free and lives in
    ``tests/test_strict_query.py``. This half needs the handlers to actually
    run, so it is here with the real database: every GET route on the router
    is called with EVERY query key its own dependant declares, and must not
    422. The keys are read from the mounted route, not retyped, so declaring
    a new ``Query(...)`` on a handler without exercising it here fails this
    test rather than silently narrowing coverage.
    """

    @staticmethod
    def _get_routes(app: FastAPI) -> dict[str, APIRoute]:
        routes: dict[str, APIRoute] = {}
        for route in app.routes:
            if isinstance(route, APIRoute) and "GET" in route.methods:
                assert isinstance(route, StrictQueryRoute), route.path
                routes[route.path] = route
        return routes

    async def test_every_declared_key_is_still_accepted(
        self, async_db_session: AsyncSession, api_user
    ) -> None:
        app = _build_app(db_session=async_db_session, user=api_user)
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            await self._exercise_every_route(app, client)

    async def _exercise_every_route(
        self, app: FastAPI, client: httpx.AsyncClient
    ) -> None:
        created = await client.post(API_PREFIX, json=_payload(body="strict keys"))
        assert created.status_code == 201, created.text
        artifact_id = created.json()["artifact"]["id"]
        org_id = created.json()["artifact"]["organization_id"]
        org = UUID(org_id) if org_id else None
        # ``cursor`` is a declared key on every paged route, and a token is
        # bound to the filters it was minted under — so each route gets a
        # REAL token for exactly the filters sent beside it (the position is
        # arbitrary: past it there are simply no rows).
        position = KeysetPosition(at=datetime(2000, 1, 1, tzinfo=UTC), id=uuid4())

        # Real values for every declared key, per route. ``since`` is a
        # datetime, the ints have bounds, ``include_coord`` is a bool — a
        # single generic value would 422 on TYPE, not on the key.
        since = (datetime.now(UTC) - timedelta(days=1)).isoformat()
        corpus_filter = {
            "kind": "plan",
            "status": "VETTED",
            "repo": "qontinui-web",
            "q": "strict",
            "since": since,
            "work_unit_slug": "any-stem",
            "slug": "any-slug",
        }
        sent: dict[str, dict[str, str]] = {
            f"{API_PREFIX}": {
                **corpus_filter,
                "intent_ref": "success_metric/development-speed",
                "spec_ref": "REQ-0001",
                "cursor": list_fingerprint(
                    org,
                    kind="plan",
                    status="VETTED",
                    repo="qontinui-web",
                    q="strict",
                    since=datetime.fromisoformat(since),
                    work_unit_slug="any-stem",
                    intent_ref="success_metric/development-speed",
                    slug="any-slug",
                    spec_ref="REQ-0001",
                    tenant_id=UUID("11111111-1111-4111-8111-111111111111"),
                    tenant_source="declared",
                ).encode(position),
                # The tenant axis. Declared on the LIST route only — the
                # export deliberately does not take them, so they are not in
                # ``corpus_filter``.
                "tenant_id": "11111111-1111-4111-8111-111111111111",
                "tenant_source": "declared",
                "limit": "5",
            },
            f"{API_PREFIX}/divergent": {"kind": "plan"},
            f"{API_PREFIX}/capture-health": {},
            f"{API_PREFIX}/export": {**corpus_filter, "limit": "5"},
            f"{API_PREFIX}/candidates": {
                "cursor": candidates_fingerprint(org, include_coord=False).encode(
                    position
                ),
                "limit": "5",
                "include_coord": "false",
            },
            f"{API_PREFIX}/reconciliation": {
                "cursor": reconciliation_fingerprint(
                    org, include_coord=False, q="strict"
                ).encode(position),
                "limit": "5",
                "include_coord": "false",
                "q": "strict",
                "include_custody": "true",
            },
            f"{API_PREFIX}/followups": {
                "cursor": followups_fingerprint(
                    org,
                    state="fixing",
                    repo="acme/widgets",
                    size_class="trivial",
                    anchored=True,
                ).encode(position),
                "limit": "5",
                "state": "fixing",
                "repo": "acme/widgets",
                "size_class": "trivial",
                "anchored": "true",
            },
            f"{API_PREFIX}/difficulty": {},
            f"{API_PREFIX}/model-routing": {},
            f"{API_PREFIX}/vocabulary": {},
            f"{API_PREFIX}/{{artifact_id}}": {"include_coord": "false"},
            f"{API_PREFIX}/{{artifact_id}}/export": {"version_number": "1"},
        }

        routes = self._get_routes(app)
        assert set(routes) == set(sent), "a GET route was added; exercise it here"
        for path, route in routes.items():
            params = sent[path]
            declared = accepted_query_keys(route.dependant)
            assert set(params) == set(declared), (path, declared)
            resp = await client.get(
                path.replace("{artifact_id}", artifact_id), params=params
            )
            assert resp.status_code == 200, (path, resp.status_code, resp.text)


class TestOrgScopeFailsClosed:
    """A broken org lookup must not degrade into the shared NULL bucket.

    ``organization_id = NULL`` is a REAL scope here — the bucket unprovisioned
    principals write into — so "the lookup returned nothing" and "the lookup
    blew up" cannot be allowed to produce the same answer. A statement timeout
    on a fully-provisioned operator would otherwise file their artifact in a
    bucket shared with every other principal that degraded the same way, and
    the two causes emit an identical log line.
    """

    async def test_a_failed_org_lookup_is_503_not_the_null_bucket(
        self, client: httpx.AsyncClient
    ) -> None:
        with patch(
            "app.api.v1.endpoints.plan_library.resolve_personal_organization",
            new=AsyncMock(side_effect=OperationalError("SELECT 1", {}, Exception())),
        ):
            resp = await client.post(API_PREFIX, json=_payload(body="scoped write"))

        assert resp.status_code == 503, resp.text
        assert "organization scope" in resp.text

    async def test_a_failed_org_lookup_fails_reads_too(
        self, client: httpx.AsyncClient
    ) -> None:
        """Reads share the scope, so a silent fall-through would show the
        NULL bucket's rows to a caller who owns an organization."""
        with patch(
            "app.api.v1.endpoints.plan_library.resolve_personal_organization",
            new=AsyncMock(side_effect=OperationalError("SELECT 1", {}, Exception())),
        ):
            resp = await client.get(API_PREFIX)

        assert resp.status_code == 503, resp.text

    async def test_genuine_absence_still_scopes_to_the_null_bucket(
        self, client: httpx.AsyncClient
    ) -> None:
        """The degenerate case is unchanged: no org row is not an error."""
        with patch(
            "app.api.v1.endpoints.plan_library.resolve_personal_organization",
            new=AsyncMock(return_value=None),
        ):
            resp = await client.post(API_PREFIX, json=_payload(body="null bucket"))

        assert resp.status_code == 201, resp.text
        assert resp.json()["artifact"]["organization_id"] is None


class TestCaptureHealth:
    """`GET /plan-library/capture-health` — which door is feeding the store.

    The panel exists to answer one question: is the agent write door being
    used, or is the deterministic scan the only thing writing? So the read
    must report an UNUSED door as an explicit zero. A door that is simply
    absent from the list reads as a feature that does not exist, which is a
    different (and wrong) claim.
    """

    async def test_every_known_door_appears_even_at_zero(
        self, client: httpx.AsyncClient
    ) -> None:
        await client.post(API_PREFIX, json=_payload(captured_by="runner_scan"))

        resp = await client.get(f"{API_PREFIX}/capture-health")
        assert resp.status_code == 200, resp.text
        doors = {d["captured_by"]: d for d in resp.json()["doors"]}
        assert set(doors) >= {"runner_scan", "agent", "operator"}
        assert doors["runner_scan"]["count"] >= 1
        # The load-bearing assertion: the unused doors are present, at zero.
        assert doors["operator"]["count"] == 0
        assert doors["operator"]["known"] is True
        assert doors["operator"]["last_touched_at"] is None

    async def test_counts_and_recency_split_by_door(
        self, client: httpx.AsyncClient
    ) -> None:
        await client.post(API_PREFIX, json=_payload(captured_by="runner_scan"))
        await client.post(API_PREFIX, json=_payload(captured_by="runner_scan"))
        await client.post(API_PREFIX, json=_payload(captured_by="agent"))

        body = (await client.get(f"{API_PREFIX}/capture-health")).json()
        doors = {d["captured_by"]: d for d in body["doors"]}
        assert doors["runner_scan"]["count"] >= 2
        assert doors["agent"]["count"] >= 1
        # A door with rows must date itself — "40 artifacts, none since March"
        # and "40 artifacts, one an hour ago" are different findings. The field
        # is `last_touched_at` (max(updated_at)), not a last-capture stamp: a
        # kind correction bumps it, so it is named for what it measures.
        assert doors["agent"]["last_touched_at"] is not None
        assert doors["agent"]["first_at"] is not None
        assert body["total"] == sum(d["count"] for d in body["doors"])

    async def test_capture_health_is_not_swallowed_by_the_id_route(
        self, client: httpx.AsyncClient
    ) -> None:
        """The literal path must beat `/{artifact_id}` — else this is a 422."""
        resp = await client.get(f"{API_PREFIX}/capture-health")
        assert resp.status_code == 200


class TestDetailCoordBlock:
    """The detail read's `coord` block — four states, never collapsed.

    This is where the page can most easily lie to an operator. "No linked work
    unit", "coord doesn't have that unit", "coord couldn't be reached" and
    "coord has no route to list citations" are four different facts, and three
    of them are routinely rendered as an innocuous empty state by code that
    treats absence as zero.
    """

    async def test_no_slug_is_unlinked_not_an_error(
        self, client: httpx.AsyncClient
    ) -> None:
        created = await client.post(API_PREFIX, json=_payload())
        artifact_id = created.json()["artifact"]["id"]

        detail = await client.get(f"{API_PREFIX}/{artifact_id}")
        assert detail.status_code == 200, detail.text
        coord = detail.json()["coord"]
        # A first-class normal state. Most artifacts have no work unit.
        assert coord["work_unit_state"] == "unlinked"
        assert coord["linked_prs_state"] == "unlinked"
        assert coord["unavailable_reason"] is None

    async def test_include_coord_false_reports_unavailable_not_unlinked(
        self, client: httpx.AsyncClient
    ) -> None:
        """ "We did not look" is not the same answer as "there is nothing"."""
        slug = f"phantom-{uuid4().hex[:8]}"
        created = await client.post(API_PREFIX, json=_payload(work_unit_slug=slug))
        artifact_id = created.json()["artifact"]["id"]

        detail = await client.get(
            f"{API_PREFIX}/{artifact_id}", params={"include_coord": "false"}
        )
        coord = detail.json()["coord"]
        assert coord["work_unit_state"] == "unavailable"
        assert coord["linked_prs_state"] == "unavailable"
        assert "include_coord=false" in coord["unavailable_reason"]

    async def test_a_404_from_coord_is_dangling_and_prs_are_a_real_zero(
        self, client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        async def _404(path, **kwargs):
            raise HTTPException(status_code=404, detail="no such work unit")

        monkeypatch.setattr(coord_probe, "_proxy_coord_get", _404)

        slug = f"phantom-{uuid4().hex[:8]}"
        created = await client.post(API_PREFIX, json=_payload(work_unit_slug=slug))
        artifact_id = created.json()["artifact"]["id"]

        coord = (await client.get(f"{API_PREFIX}/{artifact_id}")).json()["coord"]
        # The link is FK-less by design and MAY dangle — normal, never a 404.
        assert coord["work_unit_state"] == "dangling"
        # Citations hang off the unit by a HARD FK, so no unit really is no
        # citations. This is the ONE case where empty is a genuine zero.
        assert coord["linked_prs_state"] == "unlinked"

    async def test_an_unreachable_coord_is_unavailable_not_empty(
        self, client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        async def _boom(path, **kwargs):
            raise HTTPException(status_code=502, detail="coord is not reachable")

        monkeypatch.setattr(coord_probe, "_proxy_coord_get", _boom)

        slug = f"unit-{uuid4().hex[:8]}"
        created = await client.post(API_PREFIX, json=_payload(work_unit_slug=slug))
        artifact_id = created.json()["artifact"]["id"]

        resp = await client.get(f"{API_PREFIX}/{artifact_id}")
        # A coord outage must not fail the whole read of a LOCAL artifact.
        assert resp.status_code == 200, resp.text
        coord = resp.json()["coord"]
        assert coord["work_unit_state"] == "unavailable"
        assert coord["linked_prs_state"] == "unavailable"
        assert coord["unavailable_reason"]

    async def test_a_missing_citation_route_is_unavailable_not_no_prs(
        self, client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """Today's deployed coord has no HTTP citation LIST route (MCP-only)."""

        async def _unit_ok_citations_404(path, **kwargs):
            if path.endswith("/citations"):
                raise HTTPException(status_code=404, detail="no such route")
            return {"work_unit": {"status": "vetted", "title": "The unit"}}

        monkeypatch.setattr(coord_probe, "_proxy_coord_get", _unit_ok_citations_404)

        slug = f"unit-{uuid4().hex[:8]}"
        created = await client.post(API_PREFIX, json=_payload(work_unit_slug=slug))
        artifact_id = created.json()["artifact"]["id"]

        coord = (await client.get(f"{API_PREFIX}/{artifact_id}")).json()["coord"]
        assert coord["work_unit_state"] == "linked"
        assert coord["work_unit_status"] == "vetted"
        # The load-bearing assertion: an unaskable question is NOT a zero.
        assert coord["linked_prs_state"] == "unavailable"
        assert coord["linked_prs"] == []

    async def test_citations_are_projected_with_their_merged_state(
        self, client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        async def _both_ok(path, **kwargs):
            if path.endswith("/citations"):
                return {
                    "citations": [
                        {
                            "repo": "qontinui-web",
                            "pr_number": 1425,
                            "merged": True,
                            "branch": "feat/x",
                        },
                        {"repo": "qontinui-coord", "pr_number": 900, "merged": False},
                    ]
                }
            return {"work_unit": {"status": "in_progress", "title": "The unit"}}

        monkeypatch.setattr(coord_probe, "_proxy_coord_get", _both_ok)

        slug = f"unit-{uuid4().hex[:8]}"
        created = await client.post(API_PREFIX, json=_payload(work_unit_slug=slug))
        artifact_id = created.json()["artifact"]["id"]

        coord = (await client.get(f"{API_PREFIX}/{artifact_id}")).json()["coord"]
        assert coord["linked_prs_state"] == "available"
        assert [pr["state"] for pr in coord["linked_prs"]] == ["merged", "unmerged"]
