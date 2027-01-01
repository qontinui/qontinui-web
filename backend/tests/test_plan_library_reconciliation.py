"""Plan & Prompt Library — ``GET /plan-library/reconciliation`` (Phase 4).

Plan ``2026-09-03-plan-status-three-way-reconciler-surface``. Three writers
share one fact — "is this plan done?" — and none of them reads the others:

* **axis A** — coord ``work_units.status``, the STORED column.
* **axis B** — the plan document's status stamp. On THIS surface that is the
  ARTIFACT STORE, not a git ref, and every response says so.
* **axis C** — coord's DERIVED ``delivery`` verdict, forwarded verbatim.

Two things these tests exist to hold, and they are not the same thing:

1. **The vendored spec must not drift.** The classifier and its vectors are
   COPIES of qontinui-dev-notes' ``scripts/`` originals — two repos cannot
   share a file — so ``TestVendoredSpec`` pins both digests and replays every
   vector through the vendored cascade. A divergence on either side reds this
   suite on the next run (D7).
2. **A sparse or frozen document layer must never read as agreement.**
   ``agent.work_artifacts`` fills only under an opt-in body sync
   (``QONTINUI_PLAN_LIBRARY_SYNC`` / the tenant ``plan_capture`` dial), and a
   store frozen weeks ago is indistinguishable from an empty one. A comparator
   that read that as "all three axes agree" would manufacture fleet-wide FALSE
   AGREEMENT — the exact defect the plan exists to close. ``TestFrozenDocument
   Layer`` is that assertion, and ``test_a_document_backed_row_can_agree``
   sits beside it so the claim is not vacuously true.

Coord is mocked at ``_proxy_coord_get`` — the same seam
``test_plan_library_candidates.py`` mocks — so no live coord is needed and each
degradation mode is reproducible exactly. Nothing here reads coord's Postgres;
``tests/test_coord_schema_boundary_guard.py`` enforces that separately.
"""

from __future__ import annotations

import asyncio
import json
from collections import Counter
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import AsyncMock, patch
from uuid import UUID, uuid4

import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.endpoints import operations, plan_library
from app.crud import work_artifact as crud
from app.models.work_artifact import WorkArtifact
from app.schemas.plan_library import ReconciliationFacets, ReconciliationRow
from app.services import plan_status
from app.services.plan_library import coord_answers, coord_probe, reconciliation
from app.services.plan_library.coord_answers import _coord_custody
from app.services.plan_library.reconciliation import (
    _ADAPTER_STATUS_PREFIX,
    _AXIS_C_OFF_PAGE,
    _DOC_ABSENT_CLASS,
    _adapter_reads_status_block,
    _document_classification,
    _reconcile_verdict,
    _reconciliation_contract_violations,
)
from tests._ops_patch import patch_ops

API_PREFIX = "/api/v1/plan-library"
RECONCILIATION = "/api/v1/plan-library/reconciliation"

#: Applied per CLASS rather than per module: half the suite below is
#: SYNCHRONOUS (the vendored-spec replay and the pure contract checks need no
#: event loop), and a module-level asyncio mark would tag those too.
_ASYNC = pytest.mark.asyncio

#: The three verdict groups, spelled once. Exhaustive by contract.
_VERDICTS = ("agree", "disagree", "unknown")


#: A body the runner adapter can actually read a status off — its test is
#: byte-exact (``line.lstrip().startswith("> **Status:")``), so a body without
#: this line is a ``DOC_STAMP_UNREADABLE_BY_ADAPTER`` finding rather than a
#: neutral fixture detail.
def _body(status: str) -> str:
    return f"# A plan\n\n{_ADAPTER_STATUS_PREFIX}** {status}\n\nBody.\n"


def _stem(name: str) -> str:
    """A plan-shaped stem: coord only admits ``YYYY-MM-DD-``-prefixed slugs."""
    return f"2026-09-03-{name}-{uuid4().hex[:10]}"


def _walk_order(stems: list[str]) -> list[str]:
    """The route's page order: :func:`crud.stem_position` (date prefix, then a
    uuid5 of the stem) — immutable, so it is NOT alphabetical within a day."""
    return sorted(
        stems,
        key=lambda s: (crud.stem_position(s).at, crud.stem_position(s).id),
    )


# ===========================================================================
# Layer 0 — the vendored spec (D6 + D7)
# ===========================================================================


class TestVendoredSpec:
    """The copy must be DETECTABLE when it drifts. That is the whole point."""

    def test_vectors_file_hashes_to_the_pinned_digest(self) -> None:
        assert plan_status.vectors_digest() == plan_status.VENDORED_VECTORS_SHA256

    def test_the_vendored_module_carries_the_same_pin(self) -> None:
        """The module's own constant and web's independent one must agree.

        Two constants rather than one on purpose: the module's travels WITH the
        copy, so a wholesale re-vendor of a drifted pair would update both the
        file and its pin and assert nothing.
        """
        assert plan_status.VECTORS_SHA256 == plan_status.VENDORED_VECTORS_SHA256

    def test_classifier_file_hashes_to_its_pinned_digest(self) -> None:
        """Beyond D7's letter, in its spirit: the ORDER is spec too.

        The vectors alone cannot detect a reworded reason or a re-ordered arm
        that still satisfies them, and the cascade order is as much of the
        shared contract as the vectors are.
        """
        assert plan_status.classifier_digest() == (
            plan_status.VENDORED_CLASSIFIER_SHA256
        )

    def test_every_vector_classifies_exactly_as_the_spec_says(self) -> None:
        data = plan_status.load_vectors()
        vectors = data["vectors"]
        assert vectors, "the vector file carried no vectors"
        for vector in vectors:
            name = vector["name"]
            got_class, got_reason = plan_status.classify(
                vector["axis_a"], vector["axis_b"], vector["axis_c"]
            )
            assert got_class == vector["expect_class"], (
                f"{name}: expected {vector['expect_class']}, got {got_class} "
                f"({got_reason})"
            )
            for fragment in vector.get("expect_reason_contains", ()):
                assert fragment in got_reason, (
                    f"{name}: reason did not carry {fragment!r} — got {got_reason!r}"
                )

    def test_every_cascade_member_has_at_least_one_vector(self) -> None:
        """A member added without a vector is the likelier drift than a missing one."""
        data = plan_status.load_vectors()
        covered = {vector["expect_class"] for vector in data["vectors"]}
        missing = sorted(set(plan_status.CLASS_ORDER) - covered)
        assert not missing, f"cascade members with no vector: {missing}"
        stray = sorted(covered - set(plan_status.CLASS_ORDER))
        assert not stray, (
            f"vectors expecting a class the cascade does not have: {stray}"
        )

    def test_the_cascade_order_matches_the_vector_file(self) -> None:
        """FIRST-MATCH-WINS, and the ORDER is part of the spec (D6).

        Several members match one row at once, so without a stated order the
        two implementations pick different winners on the same input — which
        defeats the shared-vector mitigation exactly where it matters.
        """
        data = plan_status.load_vectors()
        assert list(plan_status.CLASS_ORDER) == list(data["cascade_order"])

    def test_agreement_is_last_so_an_unreadable_axis_cannot_fall_into_it(self) -> None:
        order = list(plan_status.CLASS_ORDER)
        assert set(order[-2:]) == set(plan_status.AGREE_CLASSES)
        # And every UNKNOWN member precedes both of them.
        for unknown in plan_status.UNKNOWN_CLASSES:
            assert order.index(unknown) < order.index("AGREE_TERMINAL")
            assert order.index(unknown) < order.index("AGREE_OPEN")

    def test_the_document_absence_class_this_route_renames_is_a_real_member(
        self,
    ) -> None:
        """The route rewrites that class's REASON; it must never rename the class."""
        assert _DOC_ABSENT_CLASS in plan_status.CLASS_ORDER


# ===========================================================================
# Layer 1 — the pure helpers this surface adds on top of the vendored cascade
# ===========================================================================


class TestDocumentAxisReaders:
    def test_the_adapter_status_test_is_byte_exact(self) -> None:
        assert _adapter_reads_status_block("> **Status:** Shipped")
        assert _adapter_reads_status_block("intro\n   > **Status:** Draft\nmore")
        # The looser spellings a human (and the linter) accept, which the
        # adapter does NOT — each is a real disagreement, not a fixture quirk.
        assert not _adapter_reads_status_block("**Status:** Shipped")
        assert not _adapter_reads_status_block("> Status: Shipped")
        assert not _adapter_reads_status_block("## Status\n\nShipped")
        assert not _adapter_reads_status_block("")

    def test_classification_uses_the_rust_nine_not_the_linters_eleven(self) -> None:
        """``in_progress`` is the adapter's OUTPUT form, never an INPUT phrase."""
        assert _document_classification("in progress") == "ok"
        assert _document_classification("in_progress") == "off_vocabulary"
        assert _document_classification("not started") == "ok"
        assert _document_classification("not_started") == "off_vocabulary"
        assert _document_classification("shipped") == "ok"
        assert _document_classification("marinating") == "off_vocabulary"
        assert _document_classification("") == "no_status_block"
        assert _document_classification("   ") == "no_status_block"
        assert _document_classification(None) == "no_status_block"

    def test_unknown_is_read_off_the_vendored_set_never_computed_as_a_residual(
        self,
    ) -> None:
        for member in plan_status.CLASS_ORDER:
            verdict = _reconcile_verdict(member)
            assert verdict in _VERDICTS
            if member in plan_status.UNKNOWN_CLASSES:
                assert verdict == "unknown"
            elif member in plan_status.AGREE_CLASSES:
                assert verdict == "agree"
            else:
                assert verdict == "disagree"


# ===========================================================================
# Layer 2 — HTTP, with coord mocked
# ===========================================================================


def _build_app(*, db_session: AsyncSession, user: Any) -> FastAPI:
    # Both Cognito dependencies: this read resolves its principal through the
    # dual-auth ``get_audit_actor_principal`` (which reads the OPTIONAL one),
    # so overriding only the strict one would 401 every request.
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
    from app.models.user import User

    user = User(
        email=f"recon_{uuid4().hex[:8]}@example.com",
        username=f"recon_{uuid4().hex[:8]}",
        full_name="Reconciliation Tester",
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


@pytest.fixture(autouse=True)
def _no_live_tenant_resolution():
    """Never let the tenant resolver reach a real coord (or pay its timeout)."""
    with patch(
        "app.api.v1.endpoints.plan_library._soft_tenant_id",
        new=AsyncMock(return_value=uuid4()),
    ):
        yield


async def _plan_artifact(
    db: AsyncSession,
    *,
    org_id: UUID | None,
    slug: str,
    status: str,
    body: str | None = None,
    work_unit_slug: str | None = None,
    source_path: str | None = None,
) -> WorkArtifact:
    row, _, _ = await crud.upsert_artifact(
        db,
        org_id=org_id,
        user_id=None,
        kind="plan",
        slug=slug,
        title=f"Plan {slug}",
        status=status,
        body=body if body is not None else _body(status),
        source_path=source_path,
        source_repo="qontinui-dev-notes",
        work_unit_slug=work_unit_slug,
        repos=[],
        authored_at=None,
        captured_by="agent",
        change_description=None,
        created_by="test",
    )
    return row


def _unit(
    slug: str,
    *,
    status: str,
    source_path: str | None = None,
    title: str | None = None,
) -> dict[str, Any]:
    """One row of coord's work-unit list, shaped the way coord shapes it."""
    now = datetime.now(UTC) - timedelta(days=3)
    return {
        "slug": slug,
        "status": status,
        "title": title or f"Unit {slug}",
        "metadata": ({"source_path": source_path} if source_path else {}),
        "created_at": now.isoformat().replace("+00:00", "Z"),
        "updated_at": now.isoformat().replace("+00:00", "Z"),
    }


def _delivery(
    *,
    shipped: bool,
    evidence_complete: bool,
    evidence_gaps: list[str] | None = None,
) -> dict[str, Any]:
    return {
        "shipped": shipped,
        "evidence_complete": evidence_complete,
        "evidence_gaps": list(evidence_gaps or []),
    }


def _coord(
    units: list[dict[str, Any]],
    *,
    by_slug: dict[str, dict[str, Any]] | None = None,
    default_delivery: dict[str, Any] | None = None,
    default_citations: list[dict[str, Any]] | None = None,
    list_extra: dict[str, Any] | None = None,
) -> AsyncMock:
    """A coord that answers, on the OPERATOR door tier the test user opens.

    The list door returns ``{work_units: [...]}``; the by-slug door returns the
    unit plus — because the route asks with ``?with_citations=true`` — the
    inline ``citations`` and the derived ``delivery`` verdict, which is exactly
    the shape ``by_slug_response`` emits under that flag.
    """
    index = {unit["slug"]: unit for unit in units}
    per_slug = by_slug or {}

    async def _fake(path: str, **_: Any) -> Any:
        if path in ("/coord/work-units", "/coord/agent-work-units"):
            return {
                "work_units": units,
                "limit": 500,
                "offset": 0,
                **(list_extra or {}),
            }
        slug = path.rsplit("/", 1)[-1]
        if slug not in index:
            raise AssertionError(f"unexpected coord by-slug read for {slug!r}")
        body: dict[str, Any] = {
            "work_unit": index[slug],
            "recent_history": [],
            "citations": list(default_citations or []),
        }
        body.update(per_slug.get(slug, {}))
        if "delivery" not in body and "delivery_error" not in body:
            body["delivery"] = default_delivery or _delivery(
                shipped=False, evidence_complete=True
            )
        return body

    return AsyncMock(side_effect=_fake)


def _patched(fake: AsyncMock):
    return patch("app.services.plan_library.coord_probe._proxy_coord_get", new=fake)


def _by_slug(payload: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {row["slug"]: row for row in payload["items"]}


# ---------------------------------------------------------------------------


@_ASYNC
class TestFrozenDocumentLayer:
    """The plan's central claim on this side. If this can pass while the route
    reports agreement, the route is wrong."""

    async def test_a_frozen_artifact_store_yields_unknown_never_agreement(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        # coord knows about four plans. The artifact store holds NOTHING —
        # exactly what a body sync that was never switched on looks like, and
        # indistinguishable from a corpus with no plans in it.
        units = [
            _unit(_stem("frozen-a"), status="shipped", source_path="plans/a.md"),
            _unit(_stem("frozen-b"), status="vetted", source_path="plans/b.md"),
            _unit(_stem("frozen-c"), status="in_progress"),
            _unit(_stem("frozen-d"), status=""),
        ]
        fake = _coord(units)
        with _patched(fake):
            resp = await client.get(RECONCILIATION, params={"limit": 100})
        assert resp.status_code == 200
        payload = resp.json()

        assert payload["total"] == 4
        assert payload["document_axis_source"] == "artifact_store"
        assert payload["document_axis_complete"] is False
        assert payload["document_present_count"] == 0
        assert payload["document_missing_count"] == 4

        # NOT ONE row may agree — and every one must say why.
        assert payload["facets"]["by_verdict"]["agree"] == 0
        assert payload["facets"]["by_verdict"]["unknown"] == 4
        assert payload["facets"]["by_verdict"]["disagree"] == 0
        for row in payload["items"]:
            assert row["verdict"] == "unknown"
            assert row["document_axis_complete"] is False
            assert row["classification"] == _DOC_ABSENT_CLASS
            assert row["axis_b"]["source"] == "artifact_store"
            assert row["axis_b"]["present"] is False
            # The reason must describe THIS surface's axis B, not the
            # git-side reconciler's.
            assert "artifact store" in row["reason"]
            assert "origin/main" not in row["reason"]

        assert payload["facets"]["corpus_complete"] is False
        assert any(
            "no plan body" in reason
            for reason in payload["facets"]["corpus_incomplete_reasons"]
        )

    async def test_unsynced_and_absent_each_classify_unknown(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        """Two different facts, both UNKNOWN, and they stay distinguishable."""
        unsynced = _stem("unsynced")
        absent = _stem("absent")
        units = [
            _unit(unsynced, status="shipped", source_path="plans/unsynced.md"),
            _unit(absent, status="shipped"),
        ]
        with _patched(_coord(units)):
            resp = await client.get(RECONCILIATION, params={"limit": 100})
        rows = _by_slug(resp.json())

        assert rows[unsynced]["document_state"] == "unsynced"
        assert rows[absent]["document_state"] == "absent"
        for row in rows.values():
            assert row["verdict"] == "unknown"
            assert row["classification"] == _DOC_ABSENT_CLASS
            assert row["document_axis_complete"] is False
            assert row["classification"] not in plan_status.AGREE_CLASSES

    async def test_a_document_backed_row_can_agree(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession, api_user
    ) -> None:
        """The control. Without it, the two tests above are vacuously true."""
        open_stem = _stem("agree-open")
        done_stem = _stem("agree-terminal")
        await _plan_artifact(
            async_db_session, org_id=None, slug=open_stem, status="draft"
        )
        await _plan_artifact(
            async_db_session, org_id=None, slug=done_stem, status="shipped"
        )
        units = [
            _unit(open_stem, status="vetted"),
            _unit(done_stem, status="shipped"),
        ]
        fake = _coord(
            units,
            by_slug={
                open_stem: {
                    "delivery": _delivery(shipped=False, evidence_complete=True),
                    "citations": [],
                },
                done_stem: {
                    "delivery": _delivery(shipped=True, evidence_complete=True),
                    "citations": [{"repo": "qontinui/qontinui-web", "pr_number": 1}],
                },
            },
        )
        with _patched(fake):
            resp = await client.get(RECONCILIATION, params={"limit": 100})
        payload = resp.json()
        rows = _by_slug(payload)

        assert rows[open_stem]["classification"] == "AGREE_OPEN"
        assert rows[open_stem]["verdict"] == "agree"
        assert rows[done_stem]["classification"] == "AGREE_TERMINAL"
        assert rows[done_stem]["verdict"] == "agree"
        assert payload["document_axis_complete"] is True
        assert payload["document_missing_count"] == 0


@_ASYNC
class TestEvidenceIsReadBeforeShipped:
    """``evidence_complete: false`` makes ``shipped`` un-observable, either way."""

    async def test_evidence_incomplete_classifies_and_carries_gaps_verbatim(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        stem = _stem("evidence-gap")
        await _plan_artifact(async_db_session, org_id=None, slug=stem, status="draft")
        gaps = [
            "qontinui/qontinui-runner#164 reads unmerged on a STALE cached row "
            'that could not be re-read live — cannot tell "not landed" from "we '
            'did not look"',
            "the `merged` predicate is running DEGRADED",
        ]
        fake = _coord(
            [_unit(stem, status="shipped")],
            by_slug={
                stem: {
                    "delivery": _delivery(
                        shipped=False, evidence_complete=False, evidence_gaps=gaps
                    ),
                    "citations": [
                        {"repo": "qontinui/qontinui-runner", "pr_number": 164}
                    ],
                }
            },
        )
        with _patched(fake):
            resp = await client.get(RECONCILIATION, params={"limit": 100})
        row = _by_slug(resp.json())[stem]

        # Arm 5 wins over the ``shipped``-reading arm 7 AND over DOC_UNDERSTATES.
        assert row["classification"] == "EVIDENCE_INCOMPLETE"
        assert row["verdict"] == "disagree"
        # VERBATIM. Not summarised, not counted, not truncated.
        assert row["axis_c"]["evidence_gaps"] == gaps
        assert row["axis_c"]["shipped"] is False
        assert row["axis_c"]["evidence_complete"] is False
        for gap in gaps:
            assert gap in row["reason"]

    async def test_evidence_incomplete_wins_even_when_shipped_is_true(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        """The arm is above every ``shipped``-reading arm, not only the false one."""
        stem = _stem("evidence-gap-true")
        await _plan_artifact(async_db_session, org_id=None, slug=stem, status="shipped")
        fake = _coord(
            [_unit(stem, status="shipped")],
            by_slug={
                stem: {
                    "delivery": _delivery(
                        shipped=True,
                        evidence_complete=False,
                        evidence_gaps=["a gap"],
                    ),
                    "citations": [{"repo": "r", "pr_number": 9}],
                }
            },
        )
        with _patched(fake):
            resp = await client.get(RECONCILIATION, params={"limit": 100})
        row = _by_slug(resp.json())[stem]
        assert row["classification"] == "EVIDENCE_INCOMPLETE"
        assert row["axis_c"]["evidence_gaps"] == ["a gap"]

    async def test_a_delivery_error_is_unknown_never_a_negative_verdict(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        stem = _stem("delivery-error")
        await _plan_artifact(async_db_session, org_id=None, slug=stem, status="draft")
        fake = _coord(
            [_unit(stem, status="draft")],
            by_slug={
                stem: {
                    "delivery_error": {
                        "error": "db_error",
                        "pg_code": "42P01",
                        "op": "work_unit.citations.read",
                        # Free text coord logs but must never forward.
                        "message": "Key (tenant_id)=(abc) is not present",
                    },
                    "citations": [],
                }
            },
        )
        with _patched(fake):
            resp = await client.get(RECONCILIATION, params={"limit": 100})
        row = _by_slug(resp.json())[stem]

        assert row["classification"] == "UNKNOWN_AXIS_UNREADABLE"
        assert row["verdict"] == "unknown"
        assert row["axis_c"]["readable"] is False
        reason = row["axis_c"]["unreadable_reason"]
        assert "db_error" in reason and "42P01" in reason
        # The whitelist holds: only the structured identifiers cross.
        assert "tenant_id" not in reason


@_ASYNC
class TestTheOtherDisagreementClasses:
    async def test_the_headline_row_a_shipped_unit_over_a_draft_document(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        """Stored ``shipped``, live predicate ``shipped: false``, evidence COMPLETE."""
        stem = _stem("contradicts")
        await _plan_artifact(async_db_session, org_id=None, slug=stem, status="shipped")
        fake = _coord(
            [_unit(stem, status="shipped")],
            by_slug={
                stem: {
                    "delivery": _delivery(shipped=False, evidence_complete=True),
                    "citations": [{"repo": "r", "pr_number": 5}],
                }
            },
        )
        with _patched(fake):
            resp = await client.get(RECONCILIATION, params={"limit": 100})
        row = _by_slug(resp.json())[stem]
        assert row["classification"] == "UNIT_STATUS_CONTRADICTS_DELIVERY"
        assert row["verdict"] == "disagree"

    async def test_an_empty_stored_status_is_its_own_class(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        """410 units held it on 2026-09-03; coord accepts it silently."""
        stem = _stem("empty-status")
        await _plan_artifact(async_db_session, org_id=None, slug=stem, status="draft")
        with _patched(_coord([_unit(stem, status="")])):
            resp = await client.get(RECONCILIATION, params={"limit": 100})
        row = _by_slug(resp.json())[stem]
        assert row["classification"] == "UNKNOWN_UNIT_STATUS_EMPTY"
        assert row["verdict"] == "unknown"

    async def test_a_body_the_adapter_cannot_read_is_a_finding(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        """The adapter silently substitutes ``draft`` and pushes it over coord."""
        stem = _stem("unreadable-stamp")
        await _plan_artifact(
            async_db_session,
            org_id=None,
            slug=stem,
            status="draft",
            body="# A plan\n\n**Status:** Draft\n",  # not the byte-exact form
        )
        with _patched(_coord([_unit(stem, status="draft")])):
            resp = await client.get(RECONCILIATION, params={"limit": 100})
        row = _by_slug(resp.json())[stem]
        assert row["classification"] == "DOC_STAMP_UNREADABLE_BY_ADAPTER"
        assert row["axis_b"]["adapter_readable"] is False

    async def test_an_artifact_with_no_work_unit_is_unknown_not_a_disagreement(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        stem = _stem("no-unit")
        await _plan_artifact(async_db_session, org_id=None, slug=stem, status="draft")
        with _patched(_coord([])):
            resp = await client.get(RECONCILIATION, params={"limit": 100})
        row = _by_slug(resp.json())[stem]
        assert row["classification"] == "UNKNOWN_NO_UNIT"
        assert row["verdict"] == "unknown"
        # Axis C was not asked about: there is no unit to derive a verdict from.
        assert row["axis_c"]["present"] is False
        assert row["axis_c"]["readable"] is True


@_ASYNC
class TestAxisCIsPerPage:
    async def test_off_page_rows_are_counted_not_omitted(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        """A request cannot make ~1500 sequential coord calls (Phase 0.1).

        So axis C is derived for the page — and every other row is classified
        ``UNKNOWN_AXIS_UNREADABLE`` and kept in the denominator, never dropped.
        """
        stems = _walk_order([_stem(f"page{i}") for i in range(5)])
        for stem in stems:
            await _plan_artifact(
                async_db_session, org_id=None, slug=stem, status="draft"
            )
        fake = _coord([_unit(stem, status="vetted") for stem in stems])
        with _patched(fake):
            resp = await client.get(RECONCILIATION, params={"limit": 2})
        payload = resp.json()

        assert payload["total"] == 5
        assert payload["truncated"] is True
        assert payload["next_cursor"]
        assert len(payload["items"]) == 2
        assert payload["axis_c_scope"] == "page"
        assert payload["axis_c_computed_count"] == 2
        # Denominator is the POPULATION, and the off-page rows are in it.
        assert payload["facets"]["denominator"] == 5
        assert payload["facets"]["by_class"]["UNKNOWN_AXIS_UNREADABLE"] == 3
        assert payload["facets"]["corpus_complete"] is False
        assert any(
            "axis C was derived for 2 of 5" in reason
            for reason in payload["facets"]["corpus_incomplete_reasons"]
        )

        # And exactly the page's slugs were asked about — one hop each.
        asked = [
            call.args[0]
            for call in fake.await_args_list
            if call.args[0] not in ("/coord/work-units", "/coord/agent-work-units")
        ]
        assert len(asked) == 2
        assert [path.rsplit("/", 1)[-1] for path in asked] == stems[:2]

    async def test_the_off_page_reason_names_axis_c(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        stems = _walk_order([_stem(f"reason{i}") for i in range(3)])
        for stem in stems:
            await _plan_artifact(
                async_db_session, org_id=None, slug=stem, status="draft"
            )
        with _patched(_coord([_unit(s, status="vetted") for s in stems])):
            cursor = None
            for _ in range(3):
                params: dict[str, Any] = {"limit": 1}
                if cursor is not None:
                    params["cursor"] = cursor
                resp = await client.get(RECONCILIATION, params=params)
                cursor = resp.json()["next_cursor"]
        payload = resp.json()
        assert [row["slug"] for row in payload["items"]] == [stems[2]]
        assert payload["total"] == 1, "counted from the third page's own start"
        assert payload["next_cursor"] is None
        assert payload["facets"]["denominator"] == 3
        assert payload["ordering"] == "stem_date_asc"
        # The returned row IS on the page, so its axis C was derived.
        assert payload["items"][0]["axis_c"]["computed"] is True
        assert _AXIS_C_OFF_PAGE.startswith("axis C")


@_ASYNC
class TestCoordDegradation:
    async def test_an_unreadable_coord_makes_every_row_unknown(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        """UNKNOWN, never "coord holds no work units" and never agreement."""
        stem = _stem("coord-down")
        await _plan_artifact(async_db_session, org_id=None, slug=stem, status="draft")
        fake = AsyncMock(side_effect=RuntimeError("connection refused"))
        with _patched(fake):
            resp = await client.get(RECONCILIATION, params={"limit": 100})
        payload = resp.json()

        assert payload["work_unit_population_state"] == "unavailable"
        assert payload["work_unit_population_reason"]
        assert payload["coord_available"] is False
        assert payload["facets"]["by_verdict"]["agree"] == 0
        row = payload["items"][0]
        assert row["classification"] == "UNKNOWN_AXIS_UNREADABLE"
        assert row["axis_a"]["readable"] is False
        assert row["axis_c"]["readable"] is False

    async def test_include_coord_false_is_a_stated_unknown_not_an_agreement(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        stem = _stem("no-coord")
        await _plan_artifact(async_db_session, org_id=None, slug=stem, status="draft")
        fake = AsyncMock(side_effect=AssertionError("coord must not be called"))
        with _patched(fake):
            resp = await client.get(
                RECONCILIATION, params={"include_coord": "false", "limit": 100}
            )
        payload = resp.json()
        assert fake.await_count == 0
        assert payload["work_unit_population_state"] == "unavailable"
        assert "include_coord=false" in payload["work_unit_population_reason"]
        assert payload["items"][0]["classification"] == "UNKNOWN_AXIS_UNREADABLE"
        assert payload["facets"]["by_verdict"]["agree"] == 0


@_ASYNC
class TestFacetContract:
    async def test_facets_are_exhaustive_including_zeros_and_sum_to_the_denominator(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        stem = _stem("facets")
        await _plan_artifact(async_db_session, org_id=None, slug=stem, status="draft")
        with _patched(_coord([_unit(stem, status="vetted")])):
            resp = await client.get(RECONCILIATION, params={"limit": 100})
        facets = resp.json()["facets"]

        # EVERY member, including the zeros: "no rows of class X" is a stated
        # fact here, not an absence.
        assert set(facets["by_class"]) == set(plan_status.CLASS_ORDER)
        assert sorted(facets["by_class"].values())[0] == 0
        assert set(facets["by_verdict"]) == set(_VERDICTS)
        assert sum(facets["by_class"].values()) == facets["denominator"]
        assert sum(facets["by_verdict"].values()) == facets["denominator"]
        assert facets["denominator"] == resp.json()["total"]

    async def test_an_empty_corpus_still_carries_every_facet(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        with _patched(_coord([])):
            resp = await client.get(RECONCILIATION)
        payload = resp.json()
        assert payload["total"] == 0
        assert set(payload["facets"]["by_class"]) == set(plan_status.CLASS_ORDER)
        assert set(payload["facets"]["by_verdict"]) == set(_VERDICTS)
        assert payload["facets"]["denominator"] == 0
        # Nothing was blind: an empty corpus is complete, not incomplete.
        assert payload["facets"]["corpus_complete"] is True
        assert payload["facets"]["corpus_incomplete_reasons"] == []
        assert payload["document_axis_complete"] is True


class TestFacetContractRefusals:
    """The contract check itself, exercised directly on a doctored body."""

    def test_the_contract_refuses_a_non_exhaustive_facet_block(self) -> None:
        """coord's ``overview_contract_check``, applied here for the same reason."""
        facets = ReconciliationFacets(
            denominator=1,
            by_class={"AGREE_OPEN": 1},
            by_verdict={"agree": 1, "disagree": 0, "unknown": 0},
            corpus_complete=True,
        )
        violations = _reconciliation_contract_violations([], facets, 1)
        assert any("not exhaustive" in violation for violation in violations)

    def test_the_contract_refuses_a_denominator_that_does_not_match(self) -> None:
        by_class = dict.fromkeys(plan_status.CLASS_ORDER, 0)
        by_class["AGREE_OPEN"] = 1
        facets = ReconciliationFacets(
            denominator=2,
            by_class=by_class,
            by_verdict={"agree": 1, "disagree": 0, "unknown": 0},
            corpus_complete=True,
        )
        violations = _reconciliation_contract_violations([], facets, 2)
        assert any("sum(by_class)" in violation for violation in violations)

    def test_the_contract_refuses_agreement_on_an_incomplete_document_axis(
        self,
    ) -> None:
        """The belt to the cascade's braces, and the plan's central claim."""
        row = ReconciliationRow(
            slug="2026-09-03-fabricated",
            document_state="absent",
            document_axis_complete=False,
            axis_a={"readable": True, "present": True, "status": "shipped"},
            axis_b={
                "readable": True,
                "present": False,
                "document_state": "absent",
                "complete": False,
            },
            axis_c={"readable": True, "present": True},
            classification="AGREE_TERMINAL",
            verdict="agree",
            reason="fabricated for the test",
        )
        by_class = dict.fromkeys(plan_status.CLASS_ORDER, 0)
        by_class["AGREE_TERMINAL"] = 1
        facets = ReconciliationFacets(
            denominator=1,
            by_class=by_class,
            by_verdict={"agree": 1, "disagree": 0, "unknown": 0},
            corpus_complete=True,
        )
        violations = _reconciliation_contract_violations([row], facets, 1)
        assert any("incomplete document axis" in violation for violation in violations)

    def test_the_contract_refuses_an_inconsistent_completeness_flag(self) -> None:
        by_class = dict.fromkeys(plan_status.CLASS_ORDER, 0)
        facets = ReconciliationFacets(
            denominator=0,
            by_class=by_class,
            by_verdict={"agree": 0, "disagree": 0, "unknown": 0},
            corpus_complete=False,
            corpus_incomplete_reasons=[],
        )
        assert any(
            "no blind spot was named" in violation
            for violation in _reconciliation_contract_violations([], facets, 0)
        )


@_ASYNC
class TestAViolatedContractIsRefused:
    async def test_the_route_answers_500_naming_the_violations(
        self, client: httpx.AsyncClient
    ) -> None:
        with (
            _patched(_coord([])),
            patch.object(
                reconciliation,
                "_reconciliation_contract_violations",
                return_value=["facets do not sum to the denominator"],
            ),
        ):
            resp = await client.get(RECONCILIATION)

        assert resp.status_code == 500
        assert "Server-Timing" not in resp.headers
        assert "facets do not sum to the denominator" in resp.text
        assert "reconciliation_contract_violated" in resp.text


@_ASYNC
class TestStrictQuery:
    async def test_an_undeclared_query_parameter_is_a_typed_422(
        self, client: httpx.AsyncClient
    ) -> None:
        """A discarded filter corrupts a count, which is what this read returns."""
        with _patched(_coord([])):
            resp = await client.get(RECONCILIATION, params={"verdict": "agree"})
        assert resp.status_code == 422
        body = resp.json()
        assert json.dumps(body).count("unknown_query_parameter") >= 1

    async def test_the_declared_parameters_are_accepted(
        self, client: httpx.AsyncClient
    ) -> None:
        with _patched(_coord([])):
            resp = await client.get(
                RECONCILIATION,
                params={"limit": 10, "include_coord": "true"},
            )
        assert resp.status_code == 200

    async def test_offset_is_deleted_not_deprecated(
        self, client: httpx.AsyncClient
    ) -> None:
        """Plan 2026-09-05-every-bounded-read-… Phase 4 (D2): the walk is keyset,
        and an ``offset`` is now an undeclared key — a typed 422, never a
        silently ignored one."""
        with _patched(_coord([])):
            resp = await client.get(RECONCILIATION, params={"offset": 0})
        assert resp.status_code == 422
        assert "unknown_query_parameter" in resp.text


@_ASYNC
class TestThisSurfaceNeverWrites:
    async def test_the_read_leaves_every_stored_status_untouched(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        """``shipped`` is DERIVED. Nothing here writes a status (D5).

        The reconciler adds no writer at all: where it finds drift the
        correction path is the existing ``plan-steward``, and a direct
        ``shipped`` write is a ``422 status_is_derived`` on coord's side.
        """
        stem = _stem("readonly")
        artifact = await _plan_artifact(
            async_db_session, org_id=None, slug=stem, status="draft"
        )
        before = (artifact.status, artifact.updated_at, artifact.current_version)

        fake = _coord(
            [_unit(stem, status="shipped")],
            by_slug={
                stem: {
                    "delivery": _delivery(shipped=True, evidence_complete=True),
                    "citations": [{"repo": "r", "pr_number": 3}],
                }
            },
        )
        with _patched(fake):
            resp = await client.get(RECONCILIATION, params={"limit": 100})
        assert resp.status_code == 200
        assert _by_slug(resp.json())[stem]["classification"] == "DOC_UNDERSTATES"

        await async_db_session.refresh(artifact)
        assert (
            artifact.status,
            artifact.updated_at,
            artifact.current_version,
        ) == before

        # And coord was only ever READ.
        for call in fake.await_args_list:
            assert "params" in call.kwargs or call.args


# ===========================================================================
# Plan 2026-09-19-plan-library-cannot-answer-what-to-work-on-next — Phases
# 0c / 2 / 3: the ``q`` filter, ``status_class``, vet freshness, custody.
# ===========================================================================


@_ASYNC
class TestQFilter:
    """``q`` narrows the STEM population before paging, with the list route's
    own semantics: a literal slug substring OR the full-text arm."""

    async def test_a_hyphenated_compound_finds_prose_with_its_part_words(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        hit = _stem("ci-scope")
        miss = _stem("other")
        await _plan_artifact(
            async_db_session,
            org_id=None,
            slug=hit,
            status="draft",
            body=_body("draft") + "Scope the devops unfiltered push trigger.\n",
        )
        await _plan_artifact(async_db_session, org_id=None, slug=miss, status="draft")
        with _patched(_coord([])):
            resp = await client.get(
                RECONCILIATION, params={"q": "devops-unfiltered-push-trigger"}
            )
        payload = resp.json()
        assert resp.status_code == 200
        assert [row["slug"] for row in payload["items"]] == [hit]
        assert payload["total"] == 1
        assert payload["q"] == "devops-unfiltered-push-trigger"

    async def test_a_full_slug_matches_a_coord_only_stem_by_slug_alone(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        """No artifact, so no body — the slug arm is the only way in."""
        target = _stem("coord-only")
        units = [_unit(target, status="draft"), _unit(_stem("noise"), status="draft")]
        with _patched(_coord(units)):
            resp = await client.get(RECONCILIATION, params={"q": f"{target}.md"})
        payload = resp.json()
        assert [row["slug"] for row in payload["items"]] == [target]
        assert payload["total"] == 1

    async def test_like_metacharacters_match_literally(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        under = "2026-09-03-a_b-literal"
        under_decoy = "2026-09-03-axb-literal"
        pct = "2026-09-03-100%-done"
        pct_decoy = "2026-09-03-100x-done"
        units = [
            _unit(slug, status="draft") for slug in (under, under_decoy, pct, pct_decoy)
        ]
        with _patched(_coord(units)):
            by_under = (
                await client.get(RECONCILIATION, params={"q": "A_B-LITERAL"})
            ).json()
            by_pct = (
                await client.get(RECONCILIATION, params={"q": "100%-done"})
            ).json()
        assert [row["slug"] for row in by_under["items"]] == [under]
        assert [row["slug"] for row in by_pct["items"]] == [pct]

    async def test_total_and_facets_describe_the_filtered_population(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        keep = [_stem("keepme") for _ in range(3)]
        units = [_unit(slug, status="draft") for slug in keep] + [
            _unit(_stem("dropme"), status="draft") for _ in range(4)
        ]
        with _patched(_coord(units)):
            payload = (
                await client.get(RECONCILIATION, params={"q": "keepme", "limit": 2})
            ).json()
        assert payload["total"] == 3
        assert len(payload["items"]) == 2
        assert payload["facets"]["denominator"] == 3
        assert sum(payload["facets"]["by_class"].values()) == 3
        assert payload["document_missing_count"] == 3

    async def test_no_q_echoes_none_and_keeps_the_whole_population(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        units = [_unit(_stem("all"), status="draft") for _ in range(2)]
        with _patched(_coord(units)):
            payload = (await client.get(RECONCILIATION)).json()
        assert payload["q"] is None
        assert payload["total"] == 2

    async def test_q_is_bounded(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        with _patched(_coord([])):
            resp = await client.get(RECONCILIATION, params={"q": "x" * 201})
        assert resp.status_code == 422


@_ASYNC
class TestAxisAAnnotations:
    async def test_status_class_is_coords_own_forwarded_verbatim(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        """Web never re-derives the class: whatever coord's row says (of the
        five) is what the row carries — even where a web-side classifier
        would have disagreed."""
        expected = {
            _stem("free"): ("in_progress", "free_known"),
            _stem("attested"): ("vetted", "attested"),
            _stem("derived"): ("shipped", "derived"),
            _stem("offvocab"): ("Shipped", "off_vocabulary"),
            _stem("unset"): ("  ", "unset"),
            # coord's word wins over any local reading of the status.
            _stem("coordsays"): ("draft", "attested"),
        }
        units = []
        for slug, (st, cls) in expected.items():
            unit = _unit(slug, status=st)
            unit["status_class"] = cls
            units.append(unit)
        doc_only = _stem("doc-only")
        await _plan_artifact(
            async_db_session, org_id=None, slug=doc_only, status="draft"
        )
        with _patched(_coord(units)):
            rows = _by_slug(
                (await client.get(RECONCILIATION, params={"limit": 100})).json()
            )
        for slug, (_, cls) in expected.items():
            assert rows[slug]["axis_a"]["status_class"] == cls, slug
        # No unit → nothing to classify: None, never a guessed class.
        assert rows[doc_only]["axis_a"]["present"] is False
        assert rows[doc_only]["axis_a"]["status_class"] is None

    async def test_status_class_absent_unknown_or_statusless_is_none(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        """An older coord that omits the field, a word outside the five, and
        a row with no ``status`` string at all are each UNKNOWN — never a
        confident class (a missing status must not read ``unset``)."""
        omitted = _stem("omitted")
        unknown = _stem("unknownword")
        statusless = _stem("statusless")
        omitted_unit = _unit(omitted, status="shipped")  # no status_class key
        unknown_unit = _unit(unknown, status="shipped")
        unknown_unit["status_class"] = "something_new"
        statusless_unit = _unit(statusless, status="draft")
        del statusless_unit["status"]
        statusless_unit["status_class"] = "unset"
        with _patched(_coord([omitted_unit, unknown_unit, statusless_unit])):
            rows = _by_slug(
                (await client.get(RECONCILIATION, params={"limit": 100})).json()
            )
        for slug in (omitted, unknown, statusless):
            assert rows[slug]["axis_a"]["present"] is True, slug
            assert rows[slug]["axis_a"]["status_class"] is None, slug

    async def test_status_class_is_none_when_axis_a_is_unreadable(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        stem = _stem("unreadable")
        await _plan_artifact(async_db_session, org_id=None, slug=stem, status="draft")
        with _patched(_coord([])):
            row = (
                await client.get(RECONCILIATION, params={"include_coord": "false"})
            ).json()["items"][0]
        assert row["axis_a"]["readable"] is False
        assert row["axis_a"]["status_class"] is None
        assert row["axis_a"]["vet_state"] is None
        assert row["axis_a"]["live_sessions"] is None
        assert row["axis_a"]["custody_resolved"] is None

    async def test_vet_state_passes_through_and_absent_is_none(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        moved = _stem("moved")
        never = _stem("never")
        moved_unit = _unit(moved, status="vetted")
        moved_unit["vet_state"] = "moved"
        moved_unit["vet_checked_at"] = "2026-10-01T12:00:00Z"
        never_unit = _unit(never, status="vetted")
        never_unit["vet_state"] = None
        never_unit["vet_checked_at"] = None
        with _patched(_coord([moved_unit, never_unit])):
            rows = _by_slug((await client.get(RECONCILIATION)).json())
        assert rows[moved]["axis_a"]["vet_state"] == "moved"
        assert rows[moved]["axis_a"]["vet_checked_at"].startswith("2026-10-01T12:00:00")
        assert rows[never]["axis_a"]["vet_state"] is None
        assert rows[never]["axis_a"]["vet_checked_at"] is None


def _session(custody: dict[str, Any] | None = None, **extra: Any) -> dict[str, Any]:
    row: dict[str, Any] = {
        "device_id": str(uuid4()),
        "correlation_topic": "topic",
        "intent_globs": None,
        "updated_at": "2026-10-06T00:00:00Z",
        "expires_at": "2026-10-06T00:05:00Z",
        **extra,
    }
    if custody is not None:
        row["custody"] = custody
    return row


_DECLARED_ID = "6f1c2a9e-4b7d-4e2a-9c3f-1a2b3c4d5e6f"


class TestCoordCustodyDeclared:
    """``declared`` — a live row stamped with its declaring session."""

    def test_named_declared_carries_id_and_name(self) -> None:
        custody = _coord_custody(
            {"state": "declared", "session_id": _DECLARED_ID, "session_name": "p"}
        )
        assert custody is not None
        assert custody.state == "declared"
        assert custody.session_id == UUID(_DECLARED_ID)
        assert custody.session_name == "p"
        assert custody.live_session_count is None

    def test_null_name_is_unnamed_not_unknown(self) -> None:
        custody = _coord_custody(
            {"state": "declared", "session_id": _DECLARED_ID, "session_name": None}
        )
        assert custody is not None
        assert custody.state == "declared"
        assert custody.session_name is None

    @pytest.mark.parametrize(
        "session_id", [None, "", "not-a-uuid", 42, ["x"], {"id": _DECLARED_ID}]
    )
    def test_without_a_valid_uuid_it_is_unknown(self, session_id: object) -> None:
        raw: dict[str, object] = {"state": "declared", "session_name": "p"}
        if session_id is not None:
            raw["session_id"] = session_id
        assert _coord_custody(raw) is None


def _list_params(fake: AsyncMock) -> list[dict[str, str]]:
    return [
        call.kwargs.get("params") or {}
        for call in fake.call_args_list
        if call.args[0] in ("/coord/work-units", "/coord/agent-work-units")
    ]


@_ASYNC
class TestCustody:
    async def test_include_custody_forwards_both_flags(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        fake = _coord([], list_extra={"resolve_session_names": True})
        with _patched(fake):
            await client.get(RECONCILIATION, params={"include_custody": "true"})
        (params,) = _list_params(fake)
        assert params["include_live_sessions"] == "true"
        assert params["resolve_session_names"] == "true"

    async def test_without_include_custody_nothing_is_asked_or_carried(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        stem = _stem("nocustody")
        unit = _unit(stem, status="draft")
        # Even if coord sent sessions unasked, this request did not ask.
        unit["live_sessions"] = [_session({"state": "unresolved"})]
        fake = _coord([unit])
        with _patched(fake):
            row = (await client.get(RECONCILIATION)).json()["items"][0]
        (params,) = _list_params(fake)
        assert "include_live_sessions" not in params
        assert "resolve_session_names" not in params
        assert row["axis_a"]["live_sessions"] is None
        assert row["axis_a"]["custody_resolved"] is None

    async def test_every_custody_shape_is_carried_faithfully(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        stem = _stem("custody")
        empty = _stem("nosessions")
        missing = _stem("nokey")
        unit = _unit(stem, status="in_progress")
        unit["live_sessions"] = [
            _session({"state": "sole", "session_name": "plan-foo"}),
            _session({"state": "sole", "session_name": None}),
            _session(
                {
                    "state": "declared",
                    "session_id": _DECLARED_ID,
                    "session_name": "plan-bar",
                }
            ),
            _session({"state": "ambiguous", "live_session_count": 3}),
            _session({"state": "unresolved"}),
            _session({"state": "something-new"}),
            _session(None),
        ]
        empty_unit = _unit(empty, status="draft")
        empty_unit["live_sessions"] = []
        missing_unit = _unit(missing, status="draft")
        fake = _coord(
            [unit, empty_unit, missing_unit],
            list_extra={"resolve_session_names": True},
        )
        with _patched(fake):
            rows = _by_slug(
                (
                    await client.get(RECONCILIATION, params={"include_custody": "true"})
                ).json()
            )
        axis = rows[stem]["axis_a"]
        assert axis["custody_resolved"] is True
        custodies = [s["custody"] for s in axis["live_sessions"]]
        assert custodies == [
            {
                "state": "sole",
                "session_name": "plan-foo",
                "session_id": None,
                "live_session_count": None,
            },
            {
                "state": "sole",
                "session_name": None,
                "session_id": None,
                "live_session_count": None,
            },
            {
                "state": "declared",
                "session_name": "plan-bar",
                "session_id": _DECLARED_ID,
                "live_session_count": None,
            },
            {
                "state": "ambiguous",
                "session_name": None,
                "session_id": None,
                "live_session_count": 3,
            },
            {
                "state": "unresolved",
                "session_name": None,
                "session_id": None,
                "live_session_count": None,
            },
            # Unrecognised and missing states are UNKNOWN, never coerced.
            None,
            None,
        ]
        first = axis["live_sessions"][0]
        assert first["correlation_topic"] == "topic"
        assert first["expires_at"].startswith("2026-10-06T00:05:00")
        assert rows[empty]["axis_a"]["live_sessions"] == []
        assert rows[missing]["axis_a"]["live_sessions"] is None

    async def test_an_older_coord_without_the_echo_is_unresolved(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        stem = _stem("oldcoord")
        unit = _unit(stem, status="in_progress")
        unit["live_sessions"] = [_session(None)]
        fake = _coord([unit])  # no ``resolve_session_names`` echo
        with _patched(fake):
            row = (
                await client.get(RECONCILIATION, params={"include_custody": "true"})
            ).json()["items"][0]
        assert row["axis_a"]["custody_resolved"] is False
        assert row["axis_a"]["live_sessions"][0]["custody"] is None

    async def test_a_malformed_session_makes_the_list_unknown_not_shorter(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        stem = _stem("malformed")
        unit = _unit(stem, status="in_progress")
        unit["live_sessions"] = [_session({"state": "unresolved"}), {"topic": "x"}]
        fake = _coord([unit], list_extra={"resolve_session_names": True})
        with _patched(fake):
            row = (
                await client.get(RECONCILIATION, params={"include_custody": "true"})
            ).json()["items"][0]
        assert row["axis_a"]["live_sessions"] is None

    async def test_one_page_without_the_echo_nulls_every_custody(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        """``custody_resolved: false`` must be true of EVERY row: a custody
        object from a page that did echo may not survive beside it. The
        session rows themselves are kept."""
        echoed = _stem("echoedpage")
        silent = _stem("silentpage")
        echoed_unit = _unit(echoed, status="in_progress")
        echoed_unit["live_sessions"] = [
            _session({"state": "sole", "session_name": "plan-foo"})
        ]
        silent_unit = _unit(silent, status="in_progress")
        silent_unit["live_sessions"] = [_session(None)]

        async def _paged(path: str, **kwargs: Any) -> Any:
            if path in ("/coord/work-units", "/coord/agent-work-units"):
                offset = int((kwargs.get("params") or {}).get("offset", "0"))
                if offset == 0:
                    return {"work_units": [echoed_unit], "resolve_session_names": True}
                if offset == 1:
                    return {"work_units": [silent_unit]}
                return {"work_units": [], "resolve_session_names": True}
            slug = path.rsplit("/", 1)[-1]
            unit = echoed_unit if slug == echoed else silent_unit
            return {
                "work_unit": unit,
                "recent_history": [],
                "citations": [],
                "delivery": _delivery(shipped=False, evidence_complete=True),
            }

        with (
            patch("app.services.plan_library.coord_probe._COORD_UNIT_PAGE_LIMIT", 1),
            _patched(AsyncMock(side_effect=_paged)),
        ):
            rows = _by_slug(
                (
                    await client.get(RECONCILIATION, params={"include_custody": "true"})
                ).json()
            )
        for slug in (echoed, silent):
            axis = rows[slug]["axis_a"]
            assert axis["custody_resolved"] is False, slug
            assert len(axis["live_sessions"]) == 1, slug
            assert axis["live_sessions"][0]["custody"] is None, slug


# ===========================================================================
# Cost — the request must not pay for the whole population every time
# (plan 2026-12-06-plan-library-reconciliation-takes-seconds-…)
# ===========================================================================


def _list_calls(fake: AsyncMock) -> list[Any]:
    return [
        call
        for call in fake.await_args_list
        if call.args[0] in ("/coord/work-units", "/coord/agent-work-units")
    ]


@pytest.fixture(autouse=True)
def _fresh_population_cache():
    """The walk outlives a request, so no test may meet another's."""
    coord_probe._unit_population_cache.clear()
    yield
    coord_probe._unit_population_cache.clear()


def _as_caller(identity: str | None):
    return patch(
        "app.services.plan_library.coord_probe.forwarded_identity_digest",
        new=lambda: identity,
    )


@_ASYNC
class TestPopulationIsBrieflyShared:
    async def test_a_second_page_reuses_the_walk_and_states_its_age(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        stem = _stem("cached")
        await _plan_artifact(async_db_session, org_id=None, slug=stem, status="draft")
        fake = _coord([_unit(stem, status="vetted")])
        with _patched(fake), _as_caller("caller-a"):
            first = (await client.get(RECONCILIATION, params={"q": stem})).json()
            second = (await client.get(RECONCILIATION, params={"q": stem})).json()
        assert len(_list_calls(fake)) == 1
        assert first["work_unit_population_age_s"] is not None
        assert second["work_unit_population_age_s"] is not None
        assert second["items"][0]["axis_a"]["status"] == "vetted"
        # Axis C is never cached: one by-slug read per request.
        assert fake.await_count == 3

    async def test_the_age_counts_the_wait_for_the_documents(
        self, client: httpx.AsyncClient
    ) -> None:
        """The walk can end first; the answer is not young because of that."""
        real_read = crud.list_plan_artifacts_for_reconciliation

        async def _late(db: AsyncSession, **kwargs: Any) -> Any:
            await asyncio.sleep(0.4)
            return await real_read(db, **kwargs)

        with (
            _patched(_coord([])),
            patch.object(crud, "list_plan_artifacts_for_reconciliation", _late),
        ):
            body = (await client.get(RECONCILIATION)).json()
        assert body["work_unit_population_age_s"] >= 0.4

    async def test_two_callers_never_share_a_population(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        """The tenant boundary: each identity is answered from its own walk."""
        stem = _stem("tenant")
        await _plan_artifact(async_db_session, org_id=None, slug=stem, status="draft")
        with _patched(_coord([_unit(stem, status="vetted")])), _as_caller("a"):
            mine = (await client.get(RECONCILIATION, params={"q": stem})).json()
        with _patched(_coord([])), _as_caller("b"):
            theirs = (await client.get(RECONCILIATION, params={"q": stem})).json()
        assert mine["items"][0]["axis_a"]["present"] is True
        assert theirs["items"][0]["axis_a"]["present"] is False

    async def test_an_unidentified_caller_is_never_cached(
        self, client: httpx.AsyncClient
    ) -> None:
        fake = _coord([])
        with _patched(fake), _as_caller(None):
            await client.get(RECONCILIATION)
            await client.get(RECONCILIATION)
        assert len(_list_calls(fake)) == 2

    async def test_a_failed_walk_is_not_replayed(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        stem = _stem("recovers")
        await _plan_artifact(async_db_session, org_id=None, slug=stem, status="draft")
        down = AsyncMock(side_effect=RuntimeError("connection refused"))
        with _patched(down), _as_caller("a"):
            failed = (await client.get(RECONCILIATION, params={"q": stem})).json()
        with _patched(_coord([_unit(stem, status="vetted")])), _as_caller("a"):
            healed = (await client.get(RECONCILIATION, params={"q": stem})).json()
        assert failed["work_unit_population_state"] == "unavailable"
        assert failed["work_unit_population_age_s"] is None
        assert failed["coord_available"] is False
        assert healed["work_unit_population_state"] == "included"
        assert healed["coord_available"] is True

    async def test_a_walk_cut_at_the_page_cap_is_not_replayed(
        self, client: httpx.AsyncClient
    ) -> None:
        """The part it did not read is unknown, so the next request walks again."""

        async def _endless(path: str, **kwargs: Any) -> Any:
            offset = int(kwargs["params"]["offset"])
            return {"work_units": [_unit(_stem(f"endless-{offset}"), status="vetted")]}

        fake = AsyncMock(side_effect=_endless)
        with (
            _patched(fake),
            _as_caller("a"),
            patch.object(coord_probe, "_COORD_UNIT_PAGE_LIMIT", 1),
            patch.object(coord_probe, "_COORD_UNIT_MAX_PAGES", 2),
        ):
            for walks in (1, 2):
                body = (await client.get(RECONCILIATION)).json()
                assert body["work_unit_population_state"] == "truncated"
                assert len(_list_calls(fake)) == 2 * walks

    async def test_unresolved_custody_is_not_replayed(
        self, client: httpx.AsyncClient
    ) -> None:
        fake = _coord([])  # never echoes ``resolve_session_names``
        with _patched(fake), _as_caller("a"):
            for _ in range(2):
                await client.get(RECONCILIATION, params={"include_custody": "true"})
        assert len(_list_calls(fake)) == 2

    async def test_a_plain_read_never_answers_a_custody_read(
        self, client: httpx.AsyncClient
    ) -> None:
        """Each has its own walk, and a repeat of either shares it, age stated."""
        fake = _coord([], list_extra={"resolve_session_names": True})
        custody = {"include_custody": "true"}
        with _patched(fake), _as_caller("a"):
            for params in ({}, custody, custody, {}):
                resp = await client.get(RECONCILIATION, params=params)
                assert resp.status_code == 200
                assert resp.json()["work_unit_population_age_s"] is not None
        asked = [
            "resolve_session_names" in call.kwargs["params"]
            for call in _list_calls(fake)
        ]
        assert asked == [False, True]

    async def test_the_two_actor_kinds_never_share_a_walk(self) -> None:
        """They read different coord doors, so one is no answer for the other."""
        fake = _coord([])
        with _patched(fake), _as_caller("a"):
            for kind in ("device", "operator", "device", "operator"):
                await coord_probe._unit_population(
                    None, actor_kind=kind, include_custody=False
                )
        assert [call.args[0] for call in _list_calls(fake)] == [
            "/coord/agent-work-units",
            "/coord/work-units",
        ]


#: The unpatched function: the module's autouse fixture replaces the attribute.
_REAL_SOFT_TENANT_ID = plan_library._soft_tenant_id


@_ASYNC
class TestARealBearerReachesTheSharedWalk:
    async def test_one_walk_per_bearer_and_active_tenant(
        self, client: httpx.AsyncClient
    ) -> None:
        """Nothing about the caller's identity is patched here: the bearer and
        the tenant selection travel from the request headers, as in production.
        """
        fake = _coord([])
        me, other = (f"Bearer {uuid4().hex}" for _ in range(2))

        async def _read(bearer: str, tenant: str | None = None) -> None:
            headers = {"Authorization": bearer}
            if tenant is not None:
                headers[operations.ACTIVE_TENANT_HEADER] = tenant
            resp = await client.get(RECONCILIATION, headers=headers)
            assert resp.status_code == 200, resp.text

        with (
            _patched(fake),
            patch.object(plan_library, "_soft_tenant_id", new=_REAL_SOFT_TENANT_ID),
            patch_ops(
                "get_coord_identity",
                new=AsyncMock(side_effect=RuntimeError("coord identity is down")),
            ),
        ):
            await _read(me)
            await _read(me)
            assert len(_list_calls(fake)) == 1
            await _read(other)
            assert len(_list_calls(fake)) == 2
            await _read(me, str(uuid4()))
            assert len(_list_calls(fake)) == 3


@_ASYNC
class TestTheProxySendsOnACallersClient:
    """``_proxy_coord_get(client=...)``: same request, same error mapping."""

    @staticmethod
    async def _send_with_client(handler: Any) -> Any:
        # Not coord's timeout, so a dropped per-call one would show.
        async with httpx.AsyncClient(
            transport=httpx.MockTransport(handler), timeout=60.0
        ) as c:
            token = operations._caller_bearer.set("tok-1")
            try:
                return await operations._proxy_coord_get(
                    "/coord/x", params={"a": "1"}, forward_bearer=True, client=c
                )
            finally:
                operations._caller_bearer.reset(token)
                assert c.is_closed is False

    async def test_it_carries_the_params_bearer_and_coord_timeout(self) -> None:
        seen: list[httpx.Request] = []

        def _ok(request: httpx.Request) -> httpx.Response:
            seen.append(request)
            return httpx.Response(200, json={"ok": True})

        assert await self._send_with_client(_ok) == {"ok": True}
        (request,) = seen
        assert request.url.params["a"] == "1"
        assert request.headers["authorization"] == "Bearer tok-1"
        assert (
            request.extensions["timeout"]
            == httpx.Timeout(operations._COORD_TIMEOUT).as_dict()
        )

    @pytest.mark.parametrize(
        ("raised", "status"),
        [(httpx.ConnectError("refused"), 502), (httpx.ReadTimeout("slow"), 504)],
    )
    async def test_transport_errors_map_as_without_a_client(
        self, raised: Exception, status: int
    ) -> None:
        def _fail(request: httpx.Request) -> httpx.Response:
            raise raised

        with pytest.raises(HTTPException) as caught:
            await self._send_with_client(_fail)
        assert caught.value.status_code == status


class TestForwardedIdentityDigest:
    def test_it_separates_bearers_and_active_tenants_and_hides_both(self) -> None:
        def _digest(bearer: str | None, tenant: str | None) -> str | None:
            a = operations._caller_bearer.set(bearer)
            b = operations._caller_active_tenant.set(tenant)
            try:
                return operations.forwarded_identity_digest()
            finally:
                operations._caller_active_tenant.reset(b)
                operations._caller_bearer.reset(a)

        digests = [
            _digest("tok-1", None),
            _digest("tok-2", None),
            _digest("tok-1", "tenant-x"),
            _digest("tok-1", "tenant-y"),
        ]
        assert len(set(digests)) == 4
        assert all(d and "tok" not in d and "tenant" not in d for d in digests)
        assert _digest("tok-1", None) == digests[0]
        assert _digest(None, None) is None
        assert _digest(None, "tenant-x") is None


@_ASYNC
class TestTheWalkRunsInWaves:
    """Same rows as the serial walk, in fewer round-trip waits."""

    @staticmethod
    def _paged(units: list[dict[str, Any]], *, fail_at: int | None = None):
        async def _fake(path: str, **kwargs: Any) -> Any:
            offset = int(kwargs["params"]["offset"])
            if fail_at is not None and offset == fail_at:
                raise RuntimeError("connection reset")
            limit = int(kwargs["params"]["limit"])
            return {"work_units": units[offset : offset + limit]}

        return AsyncMock(side_effect=_fake)

    async def test_every_row_arrives_in_order_and_the_first_page_goes_alone(
        self,
    ) -> None:
        units = [{"id": f"u{i}", "slug": f"s{i}"} for i in range(17)]
        fake = self._paged(units)
        with _patched(fake), patch.object(coord_probe, "_COORD_UNIT_PAGE_LIMIT", 2):
            async with coord_probe._CoordProbe(None, actor_kind="device") as probe:
                walk = await probe._unit_rows()
        assert walk.rows == units
        assert walk.truncated is False
        # 1 + 6 + 6: nine pages hold rows, the over-read is inside the last wave.
        assert fake.await_count == len(walk.page_ms) == 13
        # One connection pool for the whole walk.
        assert len({id(c.kwargs["client"]) for c in fake.await_args_list}) == 1
        assert fake.await_args_list[0].kwargs["client"] is not None

    async def test_a_population_that_fits_one_page_costs_one_request(self) -> None:
        fake = self._paged([{"id": "u0", "slug": "s0"}])
        with _patched(fake):
            walk = await coord_probe._CoordProbe(None, actor_kind="device")._unit_rows()
        assert fake.await_count == 1
        assert walk.rows is not None and len(walk.rows) == 1

    async def test_a_failure_past_the_end_of_the_list_is_not_evidence(self) -> None:
        """Five units at two a page end on page three; the wave reads further."""
        units = [{"id": f"u{i}", "slug": f"s{i}"} for i in range(5)]
        with (
            _patched(self._paged(units, fail_at=8)),
            patch.object(coord_probe, "_COORD_UNIT_PAGE_LIMIT", 2),
        ):
            probe = coord_probe._CoordProbe(None, actor_kind="device")
            walk = await probe._unit_rows()
        assert walk.rows == units
        assert probe.degraded is False

    async def test_a_restamp_between_two_page_reads_loses_no_other_unit(self) -> None:
        """Page 2 is served before a unit moves to the front, page 1 after it.

        The move pushes the row at the boundary off page 1, and page 2 has
        already been read without it: only the overlap still carries it.
        """
        before = [{"id": f"u{i}", "slug": f"s{i}"} for i in range(35)]
        after = [before[33], *before[:33], before[34]]

        async def _serve_restamped(path: str, **kwargs: Any) -> Any:
            offset = int(kwargs["params"]["offset"])
            limit = int(kwargs["params"]["limit"])
            step = coord_probe._coord_unit_page_step()
            served = after if offset == step else before
            return {"work_units": served[offset : offset + limit]}

        with (
            _patched(AsyncMock(side_effect=_serve_restamped)),
            patch.object(coord_probe, "_COORD_UNIT_PAGE_LIMIT", 10),
        ):
            walk = await coord_probe._CoordProbe(None, actor_kind="device")._unit_rows()
        assert walk.rows is not None
        ids = [row["id"] for row in walk.rows if isinstance(row, dict)]
        assert len(ids) == len(set(ids))
        assert set(ids) == {unit["id"] for unit in before}

    async def test_one_failed_page_makes_the_whole_population_unknown(self) -> None:
        units = [{"id": f"u{i}", "slug": f"s{i}"} for i in range(17)]
        with (
            _patched(self._paged(units, fail_at=6)),
            patch.object(coord_probe, "_COORD_UNIT_PAGE_LIMIT", 2),
        ):
            probe = coord_probe._CoordProbe(None, actor_kind="device")
            walk = await probe._unit_rows()
        assert walk.rows is None
        assert walk.reason
        assert probe.degraded is True

    async def test_a_walk_over_its_budget_is_unavailable_and_says_so(
        self, client: httpx.AsyncClient
    ) -> None:
        """Every page answers inside its own limit, and the walk is still
        stopped: by the budget for the whole of it."""

        async def _slow(path: str, **_: Any) -> Any:
            await asyncio.sleep(0.5)
            return {"work_units": []}

        with (
            _patched(AsyncMock(side_effect=_slow)),
            patch.object(coord_probe, "_COORD_UNIT_WALK_BUDGET_S", 0.05, create=True),
        ):
            body = (await client.get(RECONCILIATION)).json()
        assert body["work_unit_population_state"] == "unavailable"
        assert "within 0.05s" in body["work_unit_population_reason"]
        assert body["coord_available"] is False


@_ASYNC
class TestNoTransactionIsHeldWhileCoordIsAsked:
    """A transaction left open keeps its pooled connection for the whole wait."""

    async def test_reconciliation_releases_it_for_both_coord_reads(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        held: dict[str, bool] = {}
        documents_read = asyncio.Event()
        real_read = crud.list_plan_artifacts_for_reconciliation

        async def _read_documents(db: AsyncSession, **kwargs: Any) -> Any:
            try:
                return await real_read(db, **kwargs)
            finally:
                documents_read.set()

        async def _tenant(*_: Any, **__: Any) -> UUID:
            held["identity"] = async_db_session.in_transaction()
            return uuid4()

        async def _list(path: str, **_: Any) -> Any:
            # The document read runs beside the walk and may hold one; what is
            # asked is whether it is let go while the walk is still waiting.
            await documents_read.wait()
            # Long enough for a loaded machine; a kept one costs all of it.
            for _ in range(500):
                await asyncio.sleep(0.01)
                if not async_db_session.in_transaction():
                    break
            held["walk"] = async_db_session.in_transaction()
            return {"work_units": []}

        with (
            _patched(AsyncMock(side_effect=_list)),
            patch.object(plan_library, "_soft_tenant_id", new=_tenant),
            patch.object(
                crud, "list_plan_artifacts_for_reconciliation", _read_documents
            ),
        ):
            resp = await client.get(RECONCILIATION)
        assert resp.status_code == 200, resp.text
        assert held == {"identity": False, "walk": False}


@_ASYNC
class TestFacetsAreTalliedNotBuilt:
    async def test_the_facets_count_every_stem_whatever_the_page_size(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        word = f"tally{uuid4().hex[:8]}"
        shapes = [
            ("draft", "vetted"),
            ("draft", "vetted"),
            ("shipped", "shipped"),
            ("shipped", None),
            (None, "shipped"),
            (None, ""),
        ]
        units = []
        for index, (document, unit) in enumerate(shapes):
            stem = _stem(f"{word}-{index}")
            if document is not None:
                await _plan_artifact(
                    async_db_session, org_id=None, slug=stem, status=document
                )
            if unit is not None:
                units.append(_unit(stem, status=unit))

        async def _facets(**params: Any) -> dict[str, Any]:
            with _patched(_coord(units)):
                resp = await client.get(RECONCILIATION, params={"q": word, **params})
            assert resp.status_code == 200, resp.text
            return resp.json()

        no_coord = [
            await _facets(limit=limit, include_coord="false") for limit in (1, 100)
        ]
        assert no_coord[0]["facets"]["by_class"] == no_coord[1]["facets"]["by_class"]
        assert no_coord[0]["document_present_count"] == 4

        paged = await _facets(limit=1)
        assert paged["facets"]["denominator"] == 6
        assert paged["document_present_count"] == 4
        assert paged["document_missing_count"] == 2
        assert sum(paged["facets"]["by_class"].values()) == 6
        assert paged["facets"]["by_class"]["UNKNOWN_AXIS_UNREADABLE"] >= 5

    async def test_the_tally_equals_building_every_row(self) -> None:
        now = datetime.now(UTC)
        chosen: dict[str, crud.ReconcileArtifact] = {}
        unit_by_stem: dict[str, crud.CandidateWorkUnit] = {}
        documents = (None, "", "draft", "shipped", "in progress", "marinating")
        unit_states = (None, "", "vetted", "shipped", "in_progress")
        for i in range(120):
            stem = f"2026-01-01-s{i}"
            document = documents[i % len(documents)]
            unit_status = unit_states[(i // 3) % len(unit_states)]
            if document is not None:
                chosen[stem] = crud.ReconcileArtifact(
                    id=uuid4(),
                    slug=stem,
                    title="t",
                    status=document,
                    source_repo=None,
                    source_path=None if i % 2 else f"plans/{stem}.md",
                    work_unit_slug=None,
                    updated_at=now,
                )
            if unit_status is not None:
                unit = coord_answers._reconcile_work_unit(
                    _unit(stem, status=unit_status)
                )
                assert unit is not None
                unit_by_stem[stem] = unit
        stems = [f"2026-01-01-s{i}" for i in range(120)]

        def _build(stem: str) -> Any:
            return reconciliation._reconcile_row(
                stem=stem,
                artifact=chosen.get(stem),
                variant_count=1,
                unit=unit_by_stem.get(stem),
                unit_extras=None,
                custody_resolved=None,
                units_readable=True,
                population_reason=None,
                delivery=None,
                body=None,
                on_page=False,
            )

        # The two statuses are in the key because the class alone cannot show a
        # wrong grouping: with axis C unread every row is the same UNKNOWN.
        def _key(row: Any) -> tuple[Any, ...]:
            return (
                row.classification,
                row.verdict,
                row.document_axis_complete,
                row.axis_a.status,
                row.axis_b.status,
            )

        full = Counter(_key(_build(stem)) for stem in stems)
        tallied: Counter[tuple[Any, ...]] = Counter()
        tally = reconciliation._tally_off_page(
            stems, chosen=chosen, unit_by_stem=unit_by_stem, build=_build
        )
        for row, count in tally:
            tallied[_key(row)] += count
        assert tallied == full
        assert len(tally) < len(stems)

    async def test_equal_shapes_are_built_once_and_counted_in_full(self) -> None:
        now = datetime.now(UTC)
        chosen = {
            f"s{i}": crud.ReconcileArtifact(
                id=uuid4(),
                slug=f"s{i}",
                title="t",
                status="draft" if i % 2 else "shipped",
                source_repo=None,
                source_path=None,
                work_unit_slug=None,
                updated_at=now,
            )
            for i in range(10)
        }
        built: list[str] = []

        def _build(stem: str) -> Any:
            built.append(stem)
            return stem

        tally = reconciliation._tally_off_page(
            [*chosen, "ghost"], chosen=chosen, unit_by_stem={}, build=_build
        )
        assert tally == [("s0", 5), ("s1", 5), ("ghost", 1)]
        assert built == ["s0", "s1", "ghost"]


@_ASYNC
class TestStageTiming:
    async def test_every_stage_is_on_the_header_and_the_event(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        stem = _stem("timed")
        await _plan_artifact(async_db_session, org_id=None, slug=stem, status="draft")
        with (
            _patched(_coord([_unit(stem, status="vetted")])),
            patch.object(reconciliation, "logger") as log,
        ):
            resp = await client.get(RECONCILIATION, params={"q": stem})
        stages = {
            part.split(";")[0] for part in resp.headers["server-timing"].split(", ")
        }
        assert stages == {
            "auth_org",
            "tenant",
            "artifact_read",
            "coord_walk",
            "q_match",
            "page_bodies",
            "axis_c",
            "row_build",
            "response_build",
            "total",
        }
        (event,) = [
            call
            for call in log.info.call_args_list
            if call.args == ("plan_library.reconciliation_timing",)
        ]
        assert {f"{name}_ms" for name in stages} <= set(event.kwargs)
        assert event.kwargs["coord_walk_pages"] == 1
        assert event.kwargs["artifact_cap"] == crud.RECONCILE_MAX_ARTIFACTS
        assert event.kwargs["axis_c_reads"] == 1
