"""Provider-reported spend, Phase 1: the store, the GitHub normaliser, the
ingest door and the summary read — against real Postgres.

Plan ``2026-10-03-provider-reported-spend-collection-alerts-and-mobile``.
What this file pins:

* **The normaliser** turns a real-shaped GitHub usage payload (keys verbatim,
  values anonymised — ``tests/fixtures/spend/``) into one entry per (repo,
  product, SKU), and refuses a month-shaped payload on the daily path.
* **Ingest is idempotent** — the same payload twice is the same totals — and a
  partial day re-ingested is corrected.
* **Tenant isolation** and the two credentials: an import token reaches its
  own tenant only; a session must be a project admin.
* **Unknown is not zero** — a vendor with no run is ``never`` with ``null``
  figures, and a total over it is ``partial``.
* **The Costs ledger is read, not copied** — money entered on the Costs page
  (``overview.cost_entries`` / ``overview.recurring_costs``) is counted by the
  ledger's own rule: a fixed period with no entry counts its amount, a
  variable one is UNKNOWN (``null``, partial), and a recorded period counts
  once. Ledger money is attributed to a vendor only by an exact
  (case-insensitive) name match; the rest is the unattributed bucket.

Coord's identity read (:func:`get_overview_caller`) and the Cognito session
check are the only things stubbed.
"""

from __future__ import annotations

import asyncio
import json
from collections import defaultdict
from datetime import UTC, date, datetime
from decimal import Decimal
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

API = "/api/v1/overview"
SPEND = f"{API}/spend"

pytestmark = pytest.mark.asyncio

TENANT_A = UUID("aaaaaaaa-0000-4000-8000-0000000000a1")
TENANT_B = UUID("bbbbbbbb-0000-4000-8000-0000000000b2")
# The fixture's day (10-02) is complete only once GitHub's 24 h lag has run
# out after it (from 10-04 00:00), so the clock reads a day after that: the
# ingests below are the fetch that completed it. Yesterday is 10-03.
NOW = datetime(2026, 10, 4, 12, 0, tzinfo=UTC)
FIXTURE = (
    Path(__file__).parent / "fixtures" / "spend" / "github_usage_day_2026-10-02.json"
)
DAY = {"year": 2026, "month": 10, "day": 2}


def _fixture() -> dict[str, Any]:
    return json.loads(FIXTURE.read_text())


def _micros(value: float) -> int:
    return int((Decimal(str(value)) * 1_000_000).quantize(Decimal(1)))


def _per_repo(raw: dict[str, Any]) -> dict[str, int]:
    out: dict[str, int] = defaultdict(int)
    for item in raw["usageItems"]:
        out[item["repositoryName"]] += _micros(item["netAmount"])
    return dict(out)


# ===========================================================================
# Harness
# ===========================================================================


@pytest.fixture(autouse=True)
def _fixed_clock(monkeypatch: pytest.MonkeyPatch) -> None:
    """Freshness compares a run's finish with 'now'; pin both."""
    import app.spend.ingest as ingest_module
    import app.spend.router as router_module

    monkeypatch.setattr(router_module, "_now", lambda: NOW)
    monkeypatch.setattr(ingest_module, "_now", lambda: NOW)


@pytest.fixture(autouse=True)
def _no_after_ingest(monkeypatch: pytest.MonkeyPatch) -> list[UUID]:
    """The after-ingest evaluation opens its own session; record the call."""
    import app.spend.router as router_module

    calls: list[UUID] = []

    async def record(tenant_id: UUID) -> None:
        calls.append(tenant_id)

    monkeypatch.setattr(router_module, "after_ingest", record)
    return calls


@pytest_asyncio.fixture()
async def api_user(async_db_session: AsyncSession):
    from app.models.user import User

    user = User(
        email=f"spend_{uuid4().hex[:8]}@example.com",
        username=f"spend_{uuid4().hex[:8]}",
        full_name="Spend Tester",
        is_active=True,
        is_verified=True,
    )
    async_db_session.add(user)
    await async_db_session.commit()
    await async_db_session.refresh(user)
    return user


def _app(db: AsyncSession, user: Any, tenant: UUID, roles: tuple[str, ...]) -> FastAPI:
    from app.api.deps import (
        current_active_user,
        current_active_user_optional,
        get_async_db,
    )
    from app.overview.permissions import OverviewCaller, get_overview_caller
    from app.overview.router import router as authoring_router

    app = FastAPI()
    # The overview principal resolves a Cognito user through the OPTIONAL
    # dependency (a device JWT is its other arm), so both are stood in for.
    app.dependency_overrides[current_active_user] = app.dependency_overrides[
        current_active_user_optional
    ] = lambda: user

    async def _db():
        yield db

    app.dependency_overrides[get_async_db] = _db
    app.dependency_overrides[get_overview_caller] = lambda: OverviewCaller(
        tenant_id=tenant, roles=roles
    )
    app.include_router(authoring_router, prefix=API)
    return app


def _client(app: FastAPI, headers: dict[str, str] | None = None) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://test",
        headers=headers or {},
    )


@pytest_asyncio.fixture()
async def admin(async_db_session, api_user):
    async with _client(_app(async_db_session, api_user, TENANT_A, ("admin",))) as c:
        yield c


@pytest_asyncio.fixture()
async def operator(async_db_session, api_user):
    async with _client(_app(async_db_session, api_user, TENANT_A, ("operator",))) as c:
        yield c


@pytest_asyncio.fixture()
async def admin_b(async_db_session, api_user):
    async with _client(_app(async_db_session, api_user, TENANT_B, ("admin",))) as c:
        yield c


async def _vendor(
    client: httpx.AsyncClient,
    name: str = "GitHub",
    connector: str | None = "github_billing",
    category: str = "source_hosting",
) -> str:
    body: dict[str, Any] = {"name": name, "category": category}
    if connector:
        body["connector"] = connector
    if connector == "github_billing":
        body["connector_config"] = {"org": "example-org"}
    resp = await client.post(f"{SPEND}/vendors", json=body)
    assert resp.status_code == 201, resp.text
    return str(resp.json()["item"]["id"])


async def _token(client: httpx.AsyncClient, vendor_id: str | None = None) -> str:
    body: dict[str, Any] = {"name": "fleet importer"}
    if vendor_id:
        body["vendor_id"] = vendor_id
    resp = await client.post(f"{SPEND}/import-tokens", json=body)
    assert resp.status_code == 201, resp.text
    return str(resp.json()["token"])


async def _ingest(
    db: AsyncSession,
    user: Any,
    token: str,
    vendor_id: str,
    raw: Any,
    query: dict[str, int] | None = None,
    tenant: UUID = TENANT_A,
    *,
    request_logging: bool = False,
) -> httpx.Response:
    """POST with ONLY the import token — no session at all.
    ``request_logging`` mounts the request-logging middleware ``app.main``
    installs (``LoggingMiddleware`` inside ``RequestIDMiddleware``), so what
    production would log about the request is actually logged."""
    app = _app(db, user, tenant, ())
    if request_logging:
        from app.middleware.logging_middleware import LoggingMiddleware
        from app.middleware.request_id import RequestIDMiddleware

        app.add_middleware(LoggingMiddleware)
        app.add_middleware(RequestIDMiddleware)
    async with _client(app, {"Authorization": f"Bearer {token}"}) as c:
        return await c.post(
            f"{SPEND}/ingest/github_billing",
            json={"vendor_id": vendor_id, "query": query or DAY, "raw": raw},
        )


async def _fetched_nothing(
    db: AsyncSession, user: Any, token: str, vendor_id: str, day: int
) -> None:
    """An ok fetch of October ``day`` that stated no line: a known $0."""
    resp = await _ingest(
        db,
        user,
        token,
        vendor_id,
        {"usageItems": []},
        query={"year": 2026, "month": 10, "day": day},
    )
    assert resp.status_code == 201, resp.text


async def _summary(client: httpx.AsyncClient, **params: Any) -> dict[str, Any]:
    resp = await client.get(f"{SPEND}/summary", params=params)
    assert resp.status_code == 200, resp.text
    return dict(resp.json())


# ===========================================================================
# The normaliser
# ===========================================================================


class TestGithubNormaliser:
    async def test_one_entry_per_repo_product_sku_with_net_gross_discount(self) -> None:
        from app.spend.connectors import IngestQuery
        from app.spend.connectors.github_billing import normalise

        raw = _fixture()
        batch = normalise(raw, IngestQuery(2026, 10, 2), {"org": "example-org"})
        assert batch.granularity == "day"
        assert batch.items_seen == len(raw["usageItems"])
        assert len(batch.entries) == len(raw["usageItems"])
        assert sum(e.amount_micros for e in batch.entries) == sum(
            _micros(i["netAmount"]) for i in raw["usageItems"]
        )
        first = raw["usageItems"][0]
        ref = (
            f"github:example-org:2026-10-02:{first['repositoryName']}:"
            f"{first['product']}/{first['sku']}"
        )
        entry = next(e for e in batch.entries if e.source_ref == ref)
        assert entry.gross_micros == _micros(first["grossAmount"])
        assert entry.discount_micros == _micros(first["discountAmount"])
        assert entry.scope_label == first["repositoryName"]
        assert entry.product == "actions"

    async def test_every_product_is_kept(self) -> None:
        from app.spend.connectors import IngestQuery
        from app.spend.connectors.github_billing import normalise

        raw = _fixture()
        extra = dict(raw["usageItems"][0])
        extra.update(product="packages", sku="Packages storage", netAmount=1.5)
        raw["usageItems"].append(extra)
        batch = normalise(raw, IngestQuery(2026, 10, 2), {})
        assert {e.product for e in batch.entries} == {"actions", "packages"}

    async def test_a_month_payload_is_refused_on_the_daily_path(self) -> None:
        from app.spend.connectors import IngestQuery, NormaliseError
        from app.spend.connectors.github_billing import normalise

        raw = _fixture()
        other = dict(raw["usageItems"][0])
        other["date"] = "2026-10-01T00:00:00Z"
        raw["usageItems"].append(other)
        with pytest.raises(NormaliseError, match="month payload"):
            normalise(raw, IngestQuery(2026, 10, 2), {})

    async def test_a_month_payload_is_a_reconciliation_sum(self) -> None:
        from app.spend.connectors import IngestQuery
        from app.spend.connectors.github_billing import normalise

        raw = _fixture()
        batch = normalise(raw, IngestQuery(2026, 10), {})
        assert batch.granularity == "month"
        assert batch.entries == []
        assert batch.month_net_micros == sum(
            _micros(i["netAmount"]) for i in raw["usageItems"]
        )

    async def test_another_org_is_refused(self) -> None:
        from app.spend.connectors import IngestQuery, NormaliseError
        from app.spend.connectors.github_billing import normalise

        with pytest.raises(NormaliseError, match="organization"):
            normalise(_fixture(), IngestQuery(2026, 10, 2), {"org": "someone-else"})

    async def test_not_a_usage_payload(self) -> None:
        from app.spend.connectors import IngestQuery, NormaliseError
        from app.spend.connectors.github_billing import normalise

        with pytest.raises(NormaliseError, match="usageItems"):
            normalise({"total": 0}, IngestQuery(2026, 10, 2), {})

    async def test_duplicate_lines_are_summed(self) -> None:
        from app.spend.connectors import IngestQuery
        from app.spend.connectors.github_billing import normalise

        raw = _fixture()
        raw["usageItems"].append(dict(raw["usageItems"][-1]))
        batch = normalise(raw, IngestQuery(2026, 10, 2), {})
        assert len(batch.entries) == len(raw["usageItems"]) - 1
        assert sum(e.amount_micros for e in batch.entries) == sum(
            _micros(i["netAmount"]) for i in raw["usageItems"]
        )

    async def test_unusable_numbers_are_a_normalise_error(self) -> None:
        from app.spend.connectors import NormaliseError, micros

        for bad in ("NaN", "Infinity", "1e30", 1e30, "abc", None, True):
            with pytest.raises(NormaliseError):
                micros(bad, field_name="netAmount")
        assert micros("9223372036854.775807", field_name="x") == 2**63 - 1

    async def test_the_registry_admits_exactly_the_stored_connectors(self) -> None:
        from app.models.overview import SPEND_CONNECTORS
        from app.spend.connectors import CONNECTORS

        assert set(CONNECTORS) == set(SPEND_CONNECTORS)
        assert CONNECTORS["github_billing"].expected_lag_hours == 24
        assert CONNECTORS["aws_cost_explorer"].expected_lag_hours == 48


# ===========================================================================
# The ingest door and the summary
# ===========================================================================


class TestIngest:
    async def test_acceptance_fixture_day_and_a_vendor_with_no_runs(
        self, async_db_session, api_user, admin, _no_after_ingest
    ) -> None:
        vendor = await _vendor(admin)
        aws = await _vendor(admin, "AWS", "aws_cost_explorer", "cloud")
        token = await _token(admin)
        raw = _fixture()

        resp = await _ingest(async_db_session, api_user, token, vendor, raw)
        assert resp.status_code == 201, resp.text
        body = resp.json()
        assert body["status"] == "ok"
        assert body["rows_upserted"] == len(raw["usageItems"])
        assert body["items_seen"] == len(raw["usageItems"])
        assert body["reconcile_delta_micros"] is None
        assert _no_after_ingest == [TENANT_A]

        summary = await _summary(
            admin, **{"from": "2026-10-02", "to": "2026-10-02", "group_by": "scope"}
        )
        by_repo = {
            p["key"]: p["net_micros"]
            for p in summary["series"]
            if p["vendor_id"] == vendor
        }
        assert by_repo == _per_repo(raw)
        vendors = {v["id"]: v for v in summary["vendors"]}
        assert vendors[vendor]["status"] == "ok"
        assert vendors[vendor]["newest_complete_day"] == "2026-10-02"
        assert vendors[vendor]["expected_lag_hours"] == 24
        assert "GitHub billing" in vendors[vendor]["provenance"]
        # No run AND no linked credential: for a pull-only connector that is
        # "not linked" (Phase 9), the never-run state named honestly.
        assert vendors[aws]["status"] == "not_linked"
        assert vendors[aws]["connector_status"] == "not_linked"
        assert vendors[aws]["credential_status"] == "not_linked"
        assert vendors[aws]["month_to_date_micros"] is None
        assert summary["totals"]["partial"] is True
        assert summary["totals"]["unknown_vendors"] == ["AWS"]

    async def test_same_payload_twice_is_the_same_totals(
        self, async_db_session, api_user, admin
    ) -> None:
        from app.models.overview import SpendLineItem

        vendor = await _vendor(admin)
        token = await _token(admin)
        raw = _fixture()
        first = await _ingest(async_db_session, api_user, token, vendor, raw)
        before = await _summary(admin, **{"from": "2026-10-02", "to": "2026-10-02"})
        second = await _ingest(async_db_session, api_user, token, vendor, raw)
        after = await _summary(admin, **{"from": "2026-10-02", "to": "2026-10-02"})
        assert first.status_code == second.status_code == 201
        assert before["totals"] == after["totals"]
        assert before["series"] == after["series"]
        count = await async_db_session.scalar(
            select(func.count())
            .select_from(SpendLineItem)
            .where(SpendLineItem.tenant_id == TENANT_A)
        )
        assert count == len(raw["usageItems"])

    async def test_a_partial_day_reingested_is_corrected(
        self, async_db_session, api_user, admin
    ) -> None:
        vendor = await _vendor(admin)
        token = await _token(admin)
        full = _fixture()
        partial = {"usageItems": [dict(i) for i in full["usageItems"][:-3]]}
        for item in partial["usageItems"]:
            item["netAmount"] = round(item["netAmount"] / 2, 6)
        await _ingest(async_db_session, api_user, token, vendor, partial)
        await _ingest(async_db_session, api_user, token, vendor, full)
        summary = await _summary(
            admin, **{"from": "2026-10-02", "to": "2026-10-02", "group_by": "scope"}
        )
        assert {p["key"]: p["net_micros"] for p in summary["series"]} == _per_repo(full)

    async def test_month_payload_reconciles_without_upserting(
        self, async_db_session, api_user, admin
    ) -> None:
        vendor = await _vendor(admin)
        token = await _token(admin)
        raw = _fixture()
        await _ingest(async_db_session, api_user, token, vendor, raw)
        month = {"usageItems": [dict(i) for i in raw["usageItems"]]}
        month["usageItems"][0]["netAmount"] += 1.25
        resp = await _ingest(
            async_db_session,
            api_user,
            token,
            vendor,
            month,
            query={"year": 2026, "month": 10},
        )
        assert resp.status_code == 201, resp.text
        assert resp.json()["rows_upserted"] == 0
        assert resp.json()["reconcile_delta_micros"] == 1_250_000

    async def test_a_rejected_payload_is_422_and_a_failed_run(
        self, async_db_session, api_user, admin
    ) -> None:
        from app.models.overview import CostImportRun

        vendor = await _vendor(admin)
        token = await _token(admin)
        resp = await _ingest(async_db_session, api_user, token, vendor, {"x": 1})
        assert resp.status_code == 422
        assert resp.json()["status"] == "failed"
        run = await async_db_session.get(
            CostImportRun, UUID(resp.json()["import_run_id"])
        )
        assert run is not None and run.status == "failed" and "usageItems" in run.error
        summary = await _summary(admin)
        github = summary["vendors"][0]
        assert github["status"] == "failed"
        assert github["month_to_date_micros"] is None
        assert summary["totals"]["partial"] is True

    async def test_an_unauthenticated_large_body_is_401_not_read(
        self, async_db_session, api_user
    ) -> None:
        app = _app(async_db_session, api_user, TENANT_A, ())
        async with _client(app) as c:
            resp = await c.post(
                f"{SPEND}/ingest/github_billing",
                content=b"x" * (3 * 1024 * 1024),
                headers={"Content-Type": "application/json"},
            )
        assert resp.status_code == 401

    async def test_an_oversized_amount_is_422_and_a_failed_run(
        self, async_db_session, api_user, admin
    ) -> None:
        vendor = await _vendor(admin)
        token = await _token(admin)
        raw = _fixture()
        raw["usageItems"][0]["netAmount"] = 1e30
        resp = await _ingest(async_db_session, api_user, token, vendor, raw)
        assert resp.status_code == 422
        assert "too large" in resp.json()["error"] or "usable" in resp.json()["error"]

    async def test_a_normaliser_crash_is_422_with_the_run_recorded(
        self, async_db_session, api_user, admin, monkeypatch
    ) -> None:
        import dataclasses

        from app.models.overview import CostImportRun
        from app.spend import connectors

        def crash(raw: Any, query: Any, config: Any) -> Any:
            raise RuntimeError("bug")

        spec = connectors.CONNECTORS["github_billing"]
        monkeypatch.setitem(
            connectors.CONNECTORS,
            "github_billing",
            dataclasses.replace(spec, normalise=crash),
        )
        vendor = await _vendor(admin)
        token = await _token(admin)
        resp = await _ingest(async_db_session, api_user, token, vendor, _fixture())
        assert resp.status_code == 422
        run = await async_db_session.get(
            CostImportRun, UUID(resp.json()["import_run_id"])
        )
        assert run is not None and run.status == "failed"
        assert "RuntimeError" in (run.error or "")

    async def test_a_storage_failure_is_500_with_the_run_recorded(
        self, async_db_session, api_user, admin, monkeypatch
    ) -> None:
        import app.spend.ingest as ingest_module
        from app.models.overview import CostImportRun

        async def broken(*args: Any, **kwargs: Any) -> int:
            raise RuntimeError("disk full")

        monkeypatch.setattr(ingest_module, "_upsert", broken)
        vendor = await _vendor(admin)
        token = await _token(admin)
        resp = await _ingest(async_db_session, api_user, token, vendor, _fixture())
        assert resp.status_code == 500
        run = await async_db_session.get(
            CostImportRun, UUID(resp.json()["import_run_id"])
        )
        assert run is not None and run.status == "failed"

    async def test_a_payload_over_2mb_is_413(
        self, async_db_session, api_user, admin
    ) -> None:
        vendor = await _vendor(admin)
        token = await _token(admin)
        raw = {"usageItems": [], "pad": "x" * (2 * 1024 * 1024 + 10)}
        resp = await _ingest(async_db_session, api_user, token, vendor, raw)
        assert resp.status_code == 413

    async def test_a_session_ingest_needs_a_project_admin(
        self, async_db_session, api_user, monkeypatch
    ) -> None:
        import app.spend.router as router_module
        from app.overview.permissions import OverviewCaller

        async def session_user(token: str, db: AsyncSession) -> Any:
            return api_user

        monkeypatch.setattr(router_module, "_resolve_session_user", session_user)
        app = _app(async_db_session, api_user, TENANT_A, ("admin",))
        async with _client(app) as c:
            vendor = await _vendor(c)
        headers = {"Authorization": "Bearer a-cognito-session-jwt"}
        for roles, expected in ((("operator",), 403), (("admin",), 201)):

            async def caller(
                request: Any, principal: Any = None, roles: tuple[str, ...] = roles
            ) -> Any:
                return OverviewCaller(tenant_id=TENANT_A, roles=roles)

            monkeypatch.setattr(router_module, "get_overview_caller", caller)
            async with _client(app, headers) as c:
                resp = await c.post(
                    f"{SPEND}/ingest/github_billing",
                    json={"vendor_id": vendor, "query": DAY, "raw": _fixture()},
                )
            assert resp.status_code == expected, resp.text

    async def test_no_credential_is_401(self, async_db_session, api_user) -> None:
        app = _app(async_db_session, api_user, TENANT_A, ("admin",))
        async with _client(app) as c:
            resp = await c.post(
                f"{SPEND}/ingest/github_billing",
                json={"vendor_id": str(uuid4()), "query": DAY, "raw": {}},
            )
        assert resp.status_code == 401

    async def test_vendor_connector_must_match_the_route(
        self, async_db_session, api_user, admin
    ) -> None:
        manual = await _vendor(admin, "Namecheap", None, "saas")
        token = await _token(admin)
        resp = await _ingest(async_db_session, api_user, token, manual, _fixture())
        assert resp.status_code == 409


class TestTenantIsolation:
    async def test_a_token_reaches_its_own_tenant_only(
        self, async_db_session, api_user, admin, admin_b
    ) -> None:
        vendor_b = await _vendor(admin_b)
        token_a = await _token(admin)
        # Tenant A's token names tenant B's vendor: not found, never written.
        resp = await _ingest(async_db_session, api_user, token_a, vendor_b, _fixture())
        assert resp.status_code == 404
        # And it cannot be pointed at tenant B through the header: the token's
        # own tenant is the only one it writes to, whatever the request names,
        # so B's vendor is still not found.
        app = _app(async_db_session, api_user, TENANT_A, ())
        async with _client(
            app,
            {
                "Authorization": f"Bearer {token_a}",
                "X-Qontinui-Active-Tenant": str(TENANT_B),
            },
        ) as c:
            resp = await c.post(
                f"{SPEND}/ingest/github_billing",
                json={"vendor_id": vendor_b, "query": DAY, "raw": _fixture()},
            )
        assert resp.status_code == 404
        from app.models.overview import SpendLineItem

        written = await async_db_session.scalar(
            select(func.count())
            .select_from(SpendLineItem)
            .where(SpendLineItem.tenant_id == TENANT_B)
        )
        assert written == 0

    async def test_a_tenant_never_reads_another_tenants_spend(
        self, async_db_session, api_user, admin, admin_b
    ) -> None:
        vendor_a = await _vendor(admin)
        token_a = await _token(admin)
        await _ingest(async_db_session, api_user, token_a, vendor_a, _fixture())
        summary_b = await _summary(admin_b)
        assert summary_b["vendors"] == []
        assert summary_b["series"] == []
        assert summary_b["totals"]["net_micros"] == 0
        listed = (await admin_b.get(f"{SPEND}/vendors")).json()
        assert listed["items"] == []
        assert (await admin_b.get(f"{SPEND}/vendors/{vendor_a}")).status_code == 404

    async def test_a_member_reads_but_does_not_write(self, admin, operator) -> None:
        await _vendor(admin)
        assert (await operator.get(f"{SPEND}/summary")).status_code == 200
        resp = await operator.post(
            f"{SPEND}/vendors", json={"name": "X", "category": "other"}
        )
        assert resp.status_code == 403
        resp = await operator.post(f"{SPEND}/import-tokens", json={"name": "t"})
        assert resp.status_code == 403
        resp = await operator.post(
            f"{SPEND}/rules", json={"daily_abs_micros": 50_000_000}
        )
        assert resp.status_code == 403


class TestImportTokens:
    async def test_shown_once_hashed_at_rest_and_revocable(
        self, async_db_session, api_user, admin
    ) -> None:
        from app.models.overview import ImportToken

        vendor = await _vendor(admin)
        token = await _token(admin)
        assert token.startswith("qsit_")
        listed = await admin.get(f"{SPEND}/import-tokens")
        assert token not in listed.text
        rows = (
            (
                await async_db_session.execute(
                    select(ImportToken).where(ImportToken.tenant_id == TENANT_A)
                )
            )
            .scalars()
            .all()
        )
        assert rows and all(token not in r.token_hash for r in rows)
        token_id = listed.json()["tokens"][0]["id"]
        assert (
            await admin.delete(f"{SPEND}/import-tokens/{token_id}")
        ).status_code == 204
        resp = await _ingest(async_db_session, api_user, token, vendor, _fixture())
        assert resp.status_code == 401

    async def test_a_vendor_scoped_token_ingests_for_that_vendor_only(
        self, async_db_session, api_user, admin
    ) -> None:
        vendor = await _vendor(admin)
        other = await _vendor(admin, "GitHub (second org)")
        token = await _token(admin, vendor)
        resp = await _ingest(async_db_session, api_user, token, other, _fixture())
        assert resp.status_code == 403
        resp = await _ingest(async_db_session, api_user, token, vendor, _fixture())
        assert resp.status_code == 201

    async def test_the_token_value_is_never_logged(
        self, async_db_session, api_user, admin, capsys, caplog
    ) -> None:
        import logging

        import structlog
        from structlog.testing import capture_logs

        caplog.set_level(logging.DEBUG)
        vendor = await _vendor(admin)
        token = await _token(admin)
        capsys.readouterr()  # only what the two ingests log below
        # merge_contextvars keeps what the request bound to the log context
        # (request id, user, …) in each captured event, so the absence check
        # below covers bound data too.
        with capture_logs(
            processors=[structlog.contextvars.merge_contextvars]
        ) as events:
            await _ingest(
                async_db_session,
                api_user,
                token,
                vendor,
                {"bad": True},
                request_logging=True,
            )
            await _ingest(
                async_db_session,
                api_user,
                token,
                vendor,
                _fixture(),
                request_logging=True,
            )
        # The control: LoggingMiddleware's own request event (``http_request``
        # from app.core.logging_helpers.log_request) was emitted for both
        # ingests — not some other logger's line — so the absence below is a
        # statement about the request log, not about silence.
        requests = [
            e
            for e in events
            if e.get("event") == "http_request"
            and str(e.get("path", "")).endswith("/spend/ingest/github_billing")
        ]
        assert [e["status_code"] for e in requests] == [422, 201]
        captured = capsys.readouterr()
        logged = repr(events) + captured.out + captured.err + caplog.text
        assert token not in logged
        assert token.removeprefix("qsit_") not in logged


async def _freshness(
    db: AsyncSession,
    user: Any,
    token: str | None,
    vendor_id: str,
    connector: str = "github_billing",
    **params: Any,
) -> httpx.Response:
    """GET the import token's freshness door with ONLY that bearer, through
    the production HTTP-exception handler, so a refusal's body carries its
    ``refusal.discriminator`` exactly as the importer reads it."""
    from starlette.exceptions import HTTPException as StarletteHTTPException

    from app.middleware.error_handler import http_exception_handler

    app = _app(db, user, TENANT_A, ())
    app.add_exception_handler(StarletteHTTPException, http_exception_handler)  # type: ignore[arg-type]
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    async with _client(app, headers) as c:
        return await c.get(
            f"{SPEND}/ingest/{connector}/freshness",
            params={"vendor_id": vendor_id, **params},
        )


#: Every money (and alert) key the summary's vendor row or envelope carries;
#: the freshness door serves none of them.
_MONEY_KEYS = {
    "month_to_date_micros",
    "ceiling_micros",
    "ceiling_pct",
    "ceiling_basis_micros",
    "today_micros",
    "yesterday_micros",
    "last_month_micros",
    "balance_micros",
    "series",
    "totals",
    "alerts",
    "unattributed",
}


class TestFreshnessDoor:
    """``GET /ingest/{connector}/freshness`` — the importer's start-day read,
    under the ingest door's credentials and refusals, with no money in it."""

    async def test_a_token_reads_its_own_vendors_freshness_and_no_money(
        self, async_db_session, api_user, admin
    ) -> None:
        vendor = await _vendor(admin)
        await _vendor(admin, "AWS", "aws_cost_explorer", "cloud")
        token = await _token(admin, vendor)
        resp = await _ingest(async_db_session, api_user, token, vendor, _fixture())
        assert resp.status_code == 201, resp.text

        resp = await _freshness(async_db_session, api_user, token, vendor)
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert set(body) == {"vendors"}
        assert len(body["vendors"]) == 1
        row = body["vendors"][0]
        assert row["id"] == vendor
        assert row["status"] == "ok"
        assert row["newest_complete_day"] == "2026-10-02"
        assert row["expected_lag_hours"] == 24
        assert row["last_ok_at"] is not None
        assert "uncovered_days" in row and "oldest_covered_day" in row
        assert not _MONEY_KEYS & set(row)
        assert not _MONEY_KEYS & set(body)

        # The same freshness the member summary states for that vendor.
        summary = await _summary(admin, vendor=vendor, **{"from": "2026-09-01"})
        (srow,) = summary["vendors"]
        for key in row:
            assert row[key] == srow[key], key

    async def test_an_unscoped_token_reads_a_vendor_that_never_ran(
        self, async_db_session, api_user, admin
    ) -> None:
        vendor = await _vendor(admin)
        token = await _token(admin)
        resp = await _freshness(async_db_session, api_user, token, vendor)
        assert resp.status_code == 200, resp.text
        (row,) = resp.json()["vendors"]
        assert row["status"] == "never"
        assert row["newest_complete_day"] is None

    async def test_a_vendor_scoped_token_naming_another_vendor_is_403(
        self, async_db_session, api_user, admin
    ) -> None:
        vendor = await _vendor(admin)
        other = await _vendor(admin, "GitHub (second org)")
        token = await _token(admin, vendor)
        resp = await _freshness(async_db_session, api_user, token, other)
        assert resp.status_code == 403
        assert resp.json()["refusal"]["discriminator"] == "import_token_wrong_vendor"

    async def test_a_revoked_token_is_401(
        self, async_db_session, api_user, admin
    ) -> None:
        vendor = await _vendor(admin)
        token = await _token(admin)
        token_id = (await admin.get(f"{SPEND}/import-tokens")).json()["tokens"][0]["id"]
        assert (
            await admin.delete(f"{SPEND}/import-tokens/{token_id}")
        ).status_code == 204
        resp = await _freshness(async_db_session, api_user, token, vendor)
        assert resp.status_code == 401

    async def test_no_bearer_is_401(self, async_db_session, api_user, admin) -> None:
        vendor = await _vendor(admin)
        resp = await _freshness(async_db_session, api_user, None, vendor)
        assert resp.status_code == 401

    async def test_unknown_connector_vendor_and_mismatch(
        self, async_db_session, api_user, admin, admin_b
    ) -> None:
        vendor = await _vendor(admin)
        aws = await _vendor(admin, "AWS", "aws_cost_explorer", "cloud")
        vendor_b = await _vendor(admin_b)
        token = await _token(admin)
        resp = await _freshness(
            async_db_session, api_user, token, vendor, connector="nope"
        )
        assert resp.status_code == 404
        assert resp.json()["refusal"]["discriminator"] == "unknown_connector"
        # Another tenant's vendor is not found: the token's tenant is its own.
        resp = await _freshness(async_db_session, api_user, token, vendor_b)
        assert resp.status_code == 404
        assert resp.json()["refusal"]["discriminator"] == "unknown_vendor"
        # What the importer greps for to tell this refusal from a backend
        # predating the door (whose 404 names no such discriminator).
        assert '"unknown_vendor"' in resp.text
        resp = await _freshness(async_db_session, api_user, token, aws)
        assert resp.status_code == 409

    async def test_a_session_needs_a_project_admin(
        self, async_db_session, api_user, monkeypatch
    ) -> None:
        import app.spend.router as router_module
        from app.overview.permissions import OverviewCaller

        async def session_user(token: str, db: AsyncSession) -> Any:
            return api_user

        monkeypatch.setattr(router_module, "_resolve_session_user", session_user)
        app = _app(async_db_session, api_user, TENANT_A, ("admin",))
        async with _client(app) as c:
            vendor = await _vendor(c)
        headers = {"Authorization": "Bearer a-cognito-session-jwt"}
        for roles, expected in ((("operator",), 403), (("admin",), 200)):

            async def caller(
                request: Any, principal: Any = None, roles: tuple[str, ...] = roles
            ) -> Any:
                return OverviewCaller(tenant_id=TENANT_A, roles=roles)

            monkeypatch.setattr(router_module, "get_overview_caller", caller)
            async with _client(app, headers) as c:
                resp = await c.get(
                    f"{SPEND}/ingest/github_billing/freshness",
                    params={"vendor_id": vendor},
                )
            assert resp.status_code == expected, resp.text

    async def test_the_default_window_opens_on_the_first_35_days_back(
        self, async_db_session, api_user, admin, monkeypatch
    ) -> None:
        import app.spend.router as router_module

        seen: dict[str, Any] = {}
        real = router_module.build_summary

        async def spy(db: Any, tenant_id: Any, **kw: Any) -> Any:
            seen.update(kw)
            return await real(db, tenant_id, **kw)

        monkeypatch.setattr(router_module, "build_summary", spy)
        vendor = await _vendor(admin)
        token = await _token(admin)
        resp = await _freshness(async_db_session, api_user, token, vendor)
        assert resp.status_code == 200, resp.text
        # NOW is 2026-10-04: 35 days back is 08-30, whose month opens 08-01.
        assert seen["start"] == date(2026, 8, 1)
        assert seen["end"] == date(2026, 10, 4)

    async def test_the_range_is_validated_like_the_summary(
        self, async_db_session, api_user, admin
    ) -> None:
        vendor = await _vendor(admin)
        token = await _token(admin)
        resp = await _freshness(
            async_db_session,
            api_user,
            token,
            vendor,
            **{"from": "2026-10-03", "to": "2026-10-01"},
        )
        assert resp.status_code == 422
        assert resp.json()["refusal"]["discriminator"] == "spend_range_inverted"


class TestUnknownIsNotZero:
    async def test_a_known_zero_is_zero_and_an_unknown_is_null(
        self, async_db_session, api_user, admin
    ) -> None:
        zero = await _vendor(admin)
        never = await _vendor(admin, "Vercel", "vercel_billing", "cloud")
        token = await _token(admin)
        resp = await _ingest(
            async_db_session, api_user, token, zero, {"usageItems": []}
        )
        assert resp.status_code == 201
        await _fetched_nothing(async_db_session, api_user, token, zero, 3)
        summary = await _summary(admin, **{"from": "2026-10-02", "to": "2026-10-03"})
        vendors = {v["id"]: v for v in summary["vendors"]}
        assert vendors[zero]["status"] == "ok"
        # 10-03 was fetched and stated nothing: a real $0.
        assert vendors[zero]["yesterday_micros"] == 0
        # 10-01 was never fetched, so the month so far is UNKNOWN, not $0;
        # and today (10-04) has not been fetched at all.
        assert vendors[zero]["month_to_date_micros"] is None
        assert vendors[zero]["today_micros"] is None
        assert vendors[never]["status"] == "not_linked"  # no run, no credential
        assert vendors[never]["yesterday_micros"] is None
        assert vendors[never]["ceiling_pct"] is None
        assert vendors[never]["ceiling_product_filter"] is None
        assert summary["totals"]["unknown_vendors"] == ["Vercel"]
        # Over the default 60 days GitHub has unfetched days: partial, named.
        wide = await _summary(admin)
        assert wide["totals"]["unknown_vendors"] == ["GitHub", "Vercel"]

    async def test_month_to_date_is_known_once_every_day_is_fetched(
        self, async_db_session, api_user, admin
    ) -> None:
        vendor = await _vendor(admin)
        token = await _token(admin)
        raw = _fixture()
        day1 = {
            "usageItems": [
                dict(i, date="2026-10-01T00:00:00Z") for i in raw["usageItems"]
            ]
        }
        await _ingest(async_db_session, api_user, token, vendor, raw)
        await _ingest(
            async_db_session,
            api_user,
            token,
            vendor,
            day1,
            query={"year": 2026, "month": 10, "day": 1},
        )
        await _fetched_nothing(async_db_session, api_user, token, vendor, 3)
        github = (await _summary(admin))["vendors"][0]
        assert github["month_to_date_micros"] == 2 * sum(_per_repo(raw).values())
        assert github["today_micros"] is None  # 10-04 still unfetched

    async def test_a_rejected_backfill_does_not_unknow_the_present(
        self, async_db_session, api_user, admin
    ) -> None:
        vendor = await _vendor(admin)
        token = await _token(admin)
        await _ingest(async_db_session, api_user, token, vendor, _fixture())
        resp = await _ingest(
            async_db_session,
            api_user,
            token,
            vendor,
            {"bad": 1},
            query={"year": 2026, "month": 9, "day": 3},
        )
        assert resp.status_code == 422
        summary = await _summary(admin, **{"from": "2026-10-02", "to": "2026-10-02"})
        assert summary["vendors"][0]["status"] == "ok"

    async def test_a_vendor_with_no_connector_and_nothing_entered_is_not_linked(
        self, admin
    ) -> None:
        await _vendor(admin, "Cloudflare", None, "cloud")
        summary = await _summary(admin)
        assert summary["vendors"][0]["status"] == "not_linked"
        assert summary["vendors"][0]["month_to_date_micros"] is None

    async def test_stale_after_the_lag(
        self, async_db_session, api_user, admin, monkeypatch
    ) -> None:
        import app.spend.router as router_module

        vendor = await _vendor(admin)
        token = await _token(admin)
        await _ingest(async_db_session, api_user, token, vendor, _fixture())
        # 10-02 complete; 10-03 is due once 24 h (lag) + 42 h 20 m (slack)
        # past its end, i.e. 10-06 18:20.
        monkeypatch.setattr(
            router_module, "_now", lambda: datetime(2026, 10, 6, 18, 19, tzinfo=UTC)
        )
        assert (await _summary(admin))["vendors"][0]["status"] == "ok"
        monkeypatch.setattr(
            router_module, "_now", lambda: datetime(2026, 10, 6, 18, 21, tzinfo=UTC)
        )
        vendor_row = (await _summary(admin))["vendors"][0]
        assert vendor_row["status"] == "stale"
        assert vendor_row["month_to_date_micros"] is None


LEDGER_WINDOW = {"from": "2026-09-01", "to": "2026-10-03"}


async def _ledger(client: httpx.AsyncClient, path: str, **body: Any) -> dict[str, Any]:
    """Author on the Costs page (main's ledger), never through spend."""
    resp = await client.post(f"{API}/{path}", json=body)
    assert resp.status_code == 201, resp.text
    return dict(resp.json()["item"])


async def _schedule(client: httpx.AsyncClient, **body: Any) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "name": "Domain renewals",
        "vendor": "Namecheap",
        "cadence": "monthly",
        "amount_kind": "fixed",
        "amount_micros": 15_000_000,
        "currency": "USD",
        "start_date": "2026-09-01",
        **body,
    }
    return await _ledger(client, "recurring-costs", **payload)


class TestLagAwareCompleteness:
    async def test_a_day_is_complete_only_after_the_connectors_lag(
        self, async_db_session, admin
    ) -> None:
        """AWS declares 48 h, so day D is complete only from D+3 00:00 (48 h
        after D ended). A run finishing at D+1 00:30 fetched D without
        completing it, so did one at D+2 00:30; one at D+3 00:30 completes
        it."""
        from app.models.overview import CostImportRun, Vendor
        from app.spend.freshness import vendor_freshness

        vendor_id = await _vendor(admin, "AWS", "aws_cost_explorer", "cloud")
        vendor = await async_db_session.get(Vendor, UUID(vendor_id))
        day = date(2026, 10, 1)

        async def ran(finished: datetime) -> date | None:
            async_db_session.add(
                CostImportRun(
                    tenant_id=TENANT_A,
                    vendor_id=UUID(vendor_id),
                    connector="aws_cost_explorer",
                    transport="push",
                    granularity="day",
                    status="ok",
                    started_at=finished,
                    finished_at=finished,
                    period_start=day,
                    period_end=day,
                )
            )
            await async_db_session.flush()
            fresh = (
                await vendor_freshness(
                    async_db_session, TENANT_A, [vendor], finished, since=day
                )
            )[UUID(vendor_id)]
            assert day in fresh.covered_days  # fetched, every time
            assert (fresh.newest_complete_day == day) is (day in fresh.complete_days)
            return fresh.newest_complete_day

        assert await ran(datetime(2026, 10, 2, 0, 30, tzinfo=UTC)) is None
        assert await ran(datetime(2026, 10, 3, 0, 30, tzinfo=UTC)) is None
        assert await ran(datetime(2026, 10, 4, 0, 30, tzinfo=UTC)) == day


class TestStaleTolerance:
    """The fleet collector runs daily at 06:20 UTC. ONE missed daily run plus
    12 h is tolerated; beyond that is stale. With the 10-04 06:20 run done
    and 10-05's missed, the vendor turns stale at 10-06 18:20 — 12 h after
    10-06's run was due."""

    async def _freshness_at(self, db: AsyncSession, admin: Any, now: datetime) -> Any:
        from app.models.overview import CostImportRun, Vendor
        from app.spend.freshness import vendor_freshness

        vendor_id = await _vendor(admin)
        vendor = await db.get(Vendor, UUID(vendor_id))
        ran = datetime(2026, 10, 4, 6, 20, tzinfo=UTC)
        db.add(
            CostImportRun(
                tenant_id=TENANT_A,
                vendor_id=UUID(vendor_id),
                connector="github_billing",
                transport="push",
                granularity="range",
                status="ok",
                started_at=ran,
                finished_at=ran,
                period_start=date(2026, 10, 1),
                period_end=date(2026, 10, 3),
            )
        )
        await db.flush()
        return (await vendor_freshness(db, TENANT_A, [vendor], now))[UUID(vendor_id)]

    async def test_a_run_late_by_seven_hours_is_not_stale(
        self, async_db_session, admin
    ) -> None:
        # 10-05's 06:20 run has not come by 13:20.
        fresh = await self._freshness_at(
            async_db_session, admin, datetime(2026, 10, 5, 13, 20, tzinfo=UTC)
        )
        assert fresh.newest_complete_day == date(2026, 10, 2)
        assert fresh.status == "ok", fresh.reason

    async def test_one_missed_run_plus_twelve_hours_is_still_ok(
        self, async_db_session, admin
    ) -> None:
        fresh = await self._freshness_at(
            async_db_session, admin, datetime(2026, 10, 6, 18, 19, tzinfo=UTC)
        )
        assert fresh.status == "ok", fresh.reason

    async def test_just_past_one_missed_run_plus_twelve_hours_is_stale(
        self, async_db_session, admin
    ) -> None:
        fresh = await self._freshness_at(
            async_db_session, admin, datetime(2026, 10, 6, 18, 21, tzinfo=UTC)
        )
        assert fresh.status == "stale"


class TestLedger:
    """Money entered on the Costs page, read by the spend summary under the
    ledger's own rule (plan decision: the spend feature authors none of it)."""

    async def test_a_fixed_period_with_no_entry_counts_as_scheduled(
        self, admin
    ) -> None:
        vendor = await _vendor(admin, "Namecheap", None, "saas")
        # Vendor text is matched ignoring case and outer whitespace.
        await _schedule(admin, vendor="  namecheap ")
        summary = await _summary(admin, group_by="month", **LEDGER_WINDOW)
        (row,) = summary["vendors"]
        assert row["id"] == vendor
        assert row["status"] == "manual"
        assert "Costs page" in row["provenance"]
        assert row["last_month_micros"] == 15_000_000
        assert row["month_to_date_micros"] == 15_000_000
        assert row["awaiting_amount_days"] == []
        assert [
            (p["key"], p["vendor_id"], p["net_micros"]) for p in summary["series"]
        ] == [
            ("2026-09", vendor, 15_000_000),
            ("2026-10", vendor, 15_000_000),
        ]
        # An entry on the Costs page names no product.
        by_product = await _summary(admin, group_by="product", **LEDGER_WINDOW)
        assert [(p["key"], p["net_micros"]) for p in by_product["series"]] == [
            ("(no product)", 30_000_000)
        ]
        assert {p["source"] for p in summary["series"]} == {"recurring"}
        assert summary["totals"] == {
            "net_micros": 30_000_000,
            "partial": False,
            "unknown_vendors": [],
        }

    async def test_a_variable_period_with_no_entry_is_null_and_partial(
        self, admin
    ) -> None:
        vendor = await _vendor(admin, "Namecheap", None, "saas")
        cost = await _schedule(admin, amount_kind="variable", amount_micros=None)
        await _ledger(
            admin,
            "cost-entries",
            incurred_on="2026-09-03",
            description="September bill",
            vendor="Namecheap",
            amount_micros=12_000_000,
            currency="USD",
            recurring_cost_id=cost["id"],
            period_start="2026-09-01",
        )
        summary = await _summary(admin, **LEDGER_WINDOW)
        (row,) = summary["vendors"]
        assert row["id"] == vendor
        # September is recorded: known. October fell due unrecorded: UNKNOWN,
        # null — never a zero.
        assert row["last_month_micros"] == 12_000_000
        assert row["month_to_date_micros"] is None
        assert row["today_micros"] == 0  # 10-03 holds no period
        assert row["awaiting_amount_days"] == ["2026-10-01"]
        assert summary["totals"]["partial"] is True
        assert summary["totals"]["unknown_vendors"] == ["Namecheap"]
        # The known part is still served, and the unknown part is not a 0 in it.
        assert summary["totals"]["net_micros"] == 12_000_000
        # A window that does not reach the unknown period is whole.
        september = await _summary(admin, **{"from": "2026-09-01", "to": "2026-09-30"})
        assert september["totals"]["partial"] is False

    async def test_a_recorded_period_is_counted_once(self, admin) -> None:
        vendor = await _vendor(admin, "Namecheap", None, "saas")
        cost = await _schedule(admin)
        await _ledger(
            admin,
            "cost-entries",
            incurred_on="2026-09-05",
            description="Actual September charge",
            vendor="Namecheap",
            amount_micros=17_000_000,
            currency="USD",
            recurring_cost_id=cost["id"],
            period_start="2026-09-01",
        )
        september = await _summary(admin, **{"from": "2026-09-01", "to": "2026-09-30"})
        # The entry replaces the scheduled figure: 17, not 15 and not 15 + 17.
        assert september["totals"]["net_micros"] == 17_000_000
        assert [p["net_micros"] for p in september["series"]] == [17_000_000]
        # Counted for its period (09-01), not its incurred day.
        assert september["series"][0]["key"] == "2026-09-01"
        (row,) = september["vendors"]
        assert row["id"] == vendor
        assert row["last_month_micros"] == 17_000_000
        # October is unrecorded and fixed: scheduled.
        assert row["month_to_date_micros"] == 15_000_000

    async def test_unmatched_vendor_text_is_unattributed(self, admin) -> None:
        github = await _vendor(admin, "GitHub", None, "source_hosting")
        await _ledger(
            admin,
            "cost-entries",
            incurred_on="2026-10-03",
            description="USB hub",
            vendor="GitHub Store",  # not an exact match
            amount_micros=50_000_000,
            currency="USD",
        )
        summary = await _summary(admin, **LEDGER_WINDOW)
        (row,) = summary["vendors"]
        assert row["id"] == github
        assert row["status"] == "not_linked"
        assert summary["unattributed"]["yesterday_micros"] == 50_000_000
        assert summary["unattributed"]["month_to_date_micros"] == 50_000_000
        assert [(p["vendor_id"], p["source"]) for p in summary["series"]] == [
            (None, "manual")
        ]
        assert summary["totals"]["net_micros"] == 50_000_000
        # Filtered to one vendor, unattributed money is outside the read.
        narrowed = await _summary(admin, vendor=github, **LEDGER_WINDOW)
        assert narrowed["unattributed"] is None
        assert narrowed["series"] == []

    async def test_ledger_money_in_another_currency_is_left_out_and_named(
        self, admin
    ) -> None:
        await _vendor(admin, "Namecheap", None, "saas")
        await _schedule(admin)
        await _ledger(
            admin,
            "cost-entries",
            incurred_on="2026-10-02",
            description="EU invoice",
            vendor="Namecheap",
            amount_micros=99_000_000,
            currency="EUR",
        )
        await _ledger(
            admin,
            "cost-entries",
            incurred_on="2026-10-02",
            description="EU shop",
            vendor="Somewhere",
            amount_micros=9_000_000,
            currency="EUR",
        )
        summary = await _summary(admin, **LEDGER_WINDOW)
        # Never converted, never summed into USD.
        assert summary["totals"]["net_micros"] == 30_000_000
        assert summary["totals"]["unknown_vendors"] == [
            "Namecheap",
            "Unattributed costs",
        ]
        assert "currency" in summary["vendors"][0]["status_reason"]
        assert "currency" in summary["unattributed"]["status_reason"]

    async def test_renewals_list_annual_costs_from_the_ledger(self, admin) -> None:
        vendor = await _vendor(admin, "Namecheap", None, "saas")
        await _schedule(
            admin, name="example.io", cadence="annual", start_date="2025-11-02"
        )
        await _schedule(
            admin,
            name="usage.io",
            vendor="Elsewhere",
            cadence="annual",
            amount_kind="variable",
            amount_micros=None,
            start_date="2025-11-20",
        )
        await _schedule(admin, name="far.io", cadence="annual", start_date="2026-06-01")
        resp = await admin.get(f"{SPEND}/renewals", params={"days": 60})
        renewals = resp.json()["renewals"]
        assert [(r["description"], r["renews_on"]) for r in renewals] == [
            ("example.io", "2026-11-02"),
            ("usage.io", "2026-11-20"),
        ]
        assert renewals[0]["amount_micros"] == 15_000_000
        assert renewals[0]["vendor_id"] == vendor
        assert renewals[0]["vendor_name"] == "Namecheap"
        assert renewals[0]["auto_renew"] is None
        # A variable cost's amount is not known until it is recorded.
        assert renewals[1]["amount_micros"] is None
        assert renewals[1]["vendor_id"] is None


class TestLedgerArithmetic:
    """:func:`app.spend.ledger.build_ledger` as a pure function."""

    def _ledger(self, entries: list[Any], recurring: list[Any]) -> Any:
        from types import SimpleNamespace

        from app.spend.ledger import build_ledger

        vendor = SimpleNamespace(id=UUID(int=1), name="Acme")
        return build_ledger(
            entries,
            recurring,
            [vendor],
            start=date(2026, 9, 1),
            end=date(2026, 10, 31),
            today=date(2026, 10, 3),
        )

    @staticmethod
    def _cost(**kw: Any) -> Any:
        from types import SimpleNamespace

        base = {
            "id": uuid4(),
            "name": "Hosting",
            "vendor": "Acme",
            "category_id": None,
            "cadence": "monthly",
            "amount_kind": "fixed",
            "amount_micros": 10_000_000,
            "currency": "USD",
            "start_date": date(2026, 9, 1),
            "end_date": None,
        }
        return SimpleNamespace(**{**base, **kw})

    @staticmethod
    def _entry(**kw: Any) -> Any:
        from types import SimpleNamespace

        base = {
            "id": uuid4(),
            "incurred_on": date(2026, 9, 2),
            "description": "x",
            "vendor": "Acme",
            "category_id": None,
            "amount_micros": 7_000_000,
            "currency": "USD",
            "expects_delivery": False,
            "received_on": None,
            "recurring_cost_id": None,
            "period_start": None,
        }
        return SimpleNamespace(**{**base, **kw})

    async def test_fixed_unrecorded_periods_count_up_to_today_only(self) -> None:
        ledger = self._ledger([], [self._cost()])
        # 09-01 and 10-01; 10-31 is past today, so not yet spent.
        assert sorted((r.day, r.net_micros) for r in ledger.rows) == [
            (date(2026, 9, 1), 10_000_000),
            (date(2026, 10, 1), 10_000_000),
        ]
        assert ledger.unknown == []
        assert ledger.vendors_with_money == {UUID(int=1)}

    async def test_variable_unrecorded_period_is_unknown_not_zero(self) -> None:
        cost = self._cost(amount_kind="variable", amount_micros=4_000_000)
        recorded = self._entry(recurring_cost_id=cost.id, period_start=date(2026, 9, 1))
        ledger = self._ledger([recorded], [cost])
        assert [(r.day, r.net_micros) for r in ledger.rows] == [
            (date(2026, 9, 1), 7_000_000)
        ]
        # The typical figure (4) is a guide and never counted.
        assert [(u.day, u.label) for u in ledger.unknown] == [
            (date(2026, 10, 1), "Hosting")
        ]

    async def test_a_recorded_period_is_counted_once(self) -> None:
        cost = self._cost()
        recorded = self._entry(
            recurring_cost_id=cost.id,
            period_start=date(2026, 9, 1),
            incurred_on=date(2026, 9, 9),
        )
        ledger = self._ledger([recorded], [cost])
        sept = [r for r in ledger.rows if r.day.month == 9]
        assert [(r.day, r.net_micros) for r in sept] == [(date(2026, 9, 1), 7_000_000)]
        assert sum(r.net_micros for r in ledger.rows) == 17_000_000

    async def test_amortized_spreads_a_long_period_over_its_months(self) -> None:
        from types import SimpleNamespace

        from app.spend.ledger import build_ledger

        def rows(cost: Any, entries: list[Any], view: Any) -> list[tuple[date, int]]:
            ledger = build_ledger(
                entries,
                [cost],
                [SimpleNamespace(id=UUID(int=1), name="Acme")],
                start=date(2026, 8, 1),
                end=date(2026, 10, 31),
                today=date(2026, 10, 3),
                view=view,
            )
            return sorted((r.day, r.net_micros) for r in ledger.rows)

        # Due outside the window: charged shows nothing of it, amortized the
        # three months it is still paying for.
        yearly = self._cost(
            cadence="annual", amount_micros=120_000_000, start_date=date(2026, 1, 2)
        )
        assert rows(yearly, [], "charged") == []
        assert rows(yearly, [], "amortized") == [
            (date(2026, 8, 2), 10_000_000),
            (date(2026, 9, 2), 10_000_000),
            (date(2026, 10, 2), 10_000_000),
        ]
        # A recorded bill is what is spread, not the schedule's amount; and
        # the part due on 10-20 is not spent yet on 10-03.
        quarterly = self._cost(cadence="quarterly", start_date=date(2026, 8, 20))
        bill = self._entry(
            recurring_cost_id=quarterly.id,
            period_start=date(2026, 8, 20),
            amount_micros=3_000_000,
        )
        assert rows(quarterly, [bill], "amortized") == [
            (date(2026, 8, 20), 1_000_000),
            (date(2026, 9, 20), 1_000_000),
        ]
        # A monthly cost and a one-time entry read the same in both views.
        monthly, once = self._cost(), self._entry()
        assert rows(monthly, [once], "charged") == rows(monthly, [once], "amortized")

    async def test_amortized_parts_always_sum_to_the_amount(self) -> None:
        from app.spend.ledger import spread

        parts = spread(date(2026, 1, 31), 100_000_001, 12)
        assert sum(amount for _, amount in parts) == 100_000_001
        assert [day.month for day, _ in parts] == list(range(1, 13))
        assert {amount for _, amount in parts} == {8_333_333, 8_333_334}

    async def test_an_awaiting_yearly_bill_is_unknown_in_every_month_it_covers(
        self,
    ) -> None:
        from types import SimpleNamespace

        from app.spend.ledger import build_ledger

        cost = self._cost(
            cadence="annual", amount_kind="variable", start_date=date(2026, 8, 1)
        )
        ledger = build_ledger(
            [],
            [cost],
            [SimpleNamespace(id=UUID(int=1), name="Acme")],
            start=date(2026, 8, 1),
            end=date(2026, 10, 31),
            today=date(2026, 10, 3),
            view="amortized",
        )
        assert ledger.unknown_days(UUID(int=1)) == {
            date(2026, 8, 1),
            date(2026, 9, 1),
            date(2026, 10, 1),
        }

    async def test_attribution_is_exact_ignoring_case(self) -> None:
        ledger = self._ledger(
            [
                self._entry(vendor=" ACME "),
                self._entry(vendor="Acme Corp"),
                self._entry(vendor=""),
            ],
            [],
        )
        assert [r.vendor_id for r in ledger.rows] == [UUID(int=1), None, None]


class TestCurrencyAndCeiling:
    async def test_a_rule_in_another_currency_is_refused(self, admin) -> None:
        resp = await admin.post(
            f"{SPEND}/rules", json={"currency": "EUR", "daily_abs_micros": 1}
        )
        assert resp.status_code == 422
        assert resp.json()["error"] == "unsupported_currency"

    async def test_series_groups_an_empty_scope_by_description(
        self, async_db_session, admin
    ) -> None:
        from app.models.overview import SpendLineItem

        vendor = await _vendor(admin)
        for ref, scope, sku in (("a", "", ""), ("b", None, None)):
            async_db_session.add(
                SpendLineItem(
                    tenant_id=TENANT_A,
                    vendor_id=UUID(vendor),
                    source="connector",
                    source_ref=ref,
                    description="Pro plan",
                    amount_micros=1_000_000,
                    currency="USD",
                    period_start=date(2026, 10, 2),
                    period_end=date(2026, 10, 2),
                    scope_label=scope,
                    sku=sku,
                )
            )
        await async_db_session.commit()
        window = {"from": "2026-10-02", "to": "2026-10-02"}
        for group_by in ("scope", "sku"):
            summary = await _summary(admin, group_by=group_by, **window)
            assert [(p["key"], p["net_micros"]) for p in summary["series"]] == [
                ("Pro plan", 2_000_000)
            ]

    async def test_series_by_product_ignores_the_sku_name(
        self, async_db_session, admin
    ) -> None:
        from app.models.overview import SpendLineItem

        vendor = await _vendor(admin)
        for ref, product, sku, net in (
            ("a", "actions", "Actions Linux", 1_000_000),
            ("b", "actions", "Larger runner minutes", 2_000_000),
            ("c", "packages", "Actions-adjacent storage", 4_000_000),
            ("d", "", "Seats", 8_000_000),
            ("e", None, "Seats", 16_000_000),
        ):
            async_db_session.add(
                SpendLineItem(
                    tenant_id=TENANT_A,
                    vendor_id=UUID(vendor),
                    source="connector",
                    source_ref=ref,
                    amount_micros=net,
                    currency="USD",
                    period_start=date(2026, 10, 2),
                    period_end=date(2026, 10, 2),
                    product=product,
                    sku=sku,
                )
            )
        await async_db_session.commit()
        window = {"from": "2026-10-02", "to": "2026-10-02"}
        summary = await _summary(admin, group_by="product", **window)
        assert [(p["key"], p["net_micros"]) for p in summary["series"]] == [
            ("(no product)", 24_000_000),
            ("actions", 3_000_000),
            ("packages", 4_000_000),
        ]

    async def test_a_foreign_day_nulls_every_window_that_holds_it(
        self, async_db_session, api_user, admin
    ) -> None:
        """A vendor's USD part alone is not its spend: each figure whose
        window holds a foreign-currency line is null — ceiling_pct too —
        while a window without one stays a number."""
        from app.models.overview import SpendLineItem

        vendor = await _vendor(admin)
        token = await _token(admin)
        await _fetched_nothing(async_db_session, api_user, token, vendor, 1)
        await _ingest(async_db_session, api_user, token, vendor, _fixture())
        await _fetched_nothing(async_db_session, api_user, token, vendor, 3)
        resp = await admin.post(
            f"{SPEND}/rules",
            json={"vendor_id": vendor, "monthly_ceiling_micros": 750_000_000},
        )
        assert resp.status_code == 201, resp.text
        # The control: every October day through yesterday is fetched in USD.
        before = (await _summary(admin))["vendors"][0]
        assert before["month_to_date_micros"] == sum(_per_repo(_fixture()).values())
        assert before["ceiling_pct"] is not None
        # This rule counts every product, and says so.
        assert before["ceiling_product_filter"] is None

        async_db_session.add(
            SpendLineItem(
                tenant_id=TENANT_A,
                vendor_id=UUID(vendor),
                source="connector",
                source_ref="eur-1",
                description="Seats billed in euros",
                amount_micros=9_000_000,
                currency="EUR",
                period_start=date(2026, 10, 2),
                period_end=date(2026, 10, 2),
            )
        )
        await async_db_session.commit()
        summary = await _summary(admin)
        (github,) = summary["vendors"]
        assert github["month_to_date_micros"] is None
        assert github["ceiling_pct"] is None
        assert github["ceiling_basis_micros"] is None
        # 10-03 holds no foreign line: still a known $0.
        assert github["yesterday_micros"] == 0
        assert summary["totals"]["unknown_vendors"] == ["GitHub"]
        # The day is named, so a per-day reader (the daily chart) can show it
        # as unknown rather than as the covered day's reported $0.
        assert github["foreign_currency_days"] == ["2026-10-02"]
        assert before["foreign_currency_days"] == []

    async def test_foreign_ledger_money_nulls_the_unattributed_window(
        self, admin
    ) -> None:
        for day, amount, currency in (
            ("2026-10-02", 20_000_000, "USD"),
            ("2026-10-03", 4_000_000, "EUR"),
        ):
            await _ledger(
                admin,
                "cost-entries",
                incurred_on=day,
                description="Sundries",
                vendor="Corner shop",  # names no vendor
                amount_micros=amount,
                currency=currency,
            )
        summary = await _summary(admin)
        bucket = summary["unattributed"]
        assert bucket["yesterday_micros"] is None
        assert bucket["month_to_date_micros"] is None
        # Windows without the euro day stay numbers.
        assert bucket["today_micros"] == 0
        assert bucket["last_month_micros"] == 0
        assert "currency other than USD" in bucket["status_reason"]
        assert bucket["foreign_currency_days"] == ["2026-10-03"]
        assert "Unattributed costs" in summary["totals"]["unknown_vendors"]

    async def test_foreign_ledger_money_nulls_the_vendors_figures(self, admin) -> None:
        vendor = await _vendor(admin, "Hetzner", None, "cloud")
        await _ledger(
            admin,
            "cost-entries",
            incurred_on="2026-10-02",
            description="Server",
            vendor="Hetzner",
            amount_micros=20_000_000,
            currency="USD",
        )
        await _ledger(
            admin,
            "cost-entries",
            incurred_on="2026-10-03",
            description="Backup box",
            vendor="Hetzner",
            amount_micros=4_000_000,
            currency="EUR",
        )
        (row,) = (await _summary(admin))["vendors"]
        assert row["id"] == vendor
        assert row["month_to_date_micros"] is None
        assert row["yesterday_micros"] is None
        # Windows without the euro day stay numbers.
        assert row["today_micros"] == 0
        assert row["last_month_micros"] == 0
        assert row["foreign_currency_days"] == ["2026-10-03"]

    async def test_a_connector_row_in_another_currency_is_left_out_and_named(
        self, async_db_session, api_user, admin
    ) -> None:
        from app.models.overview import SpendLineItem

        vendor = await _vendor(admin)
        token = await _token(admin)
        raw = _fixture()
        await _ingest(async_db_session, api_user, token, vendor, raw)
        async_db_session.add(
            SpendLineItem(
                tenant_id=TENANT_A,
                vendor_id=UUID(vendor),
                source="connector",
                source_ref="eur-line",
                amount_micros=999 * 1_000_000,
                currency="EUR",
                period_start=date(2026, 10, 2),
                period_end=date(2026, 10, 2),
            )
        )
        await async_db_session.commit()
        summary = await _summary(admin, **{"from": "2026-10-02", "to": "2026-10-02"})
        assert summary["totals"]["net_micros"] == sum(_per_repo(raw).values())
        # The window is served under the wire name `from` (the response
        # model's alias), never the Python field name.
        assert (summary["from"], summary["to"]) == ("2026-10-02", "2026-10-02")
        assert "from_" not in summary
        # A foreign row OUTSIDE [from, to] but inside the figures' window
        # (last month) still makes the vendor partial.
        later = await _summary(admin, **{"from": "2026-10-03", "to": "2026-10-03"})
        assert later["totals"]["unknown_vendors"] == ["GitHub"]
        assert summary["totals"]["partial"] is True
        assert summary["totals"]["unknown_vendors"] == ["GitHub"]

    async def test_ceiling_basis_and_covered_range(
        self, async_db_session, api_user, admin
    ) -> None:
        vendor = await _vendor(admin)
        token = await _token(admin)
        raw = _fixture()
        packages = dict(
            raw["usageItems"][0], product="packages", sku="Packages", netAmount=5.0
        )
        day2 = {"usageItems": [*raw["usageItems"], packages]}
        day1 = {
            "usageItems": [
                dict(i, date="2026-10-01T00:00:00Z") for i in raw["usageItems"]
            ]
        }
        await _ingest(
            async_db_session,
            api_user,
            token,
            vendor,
            day1,
            query={"year": 2026, "month": 10, "day": 1},
        )
        await _ingest(async_db_session, api_user, token, vendor, day2)
        await _fetched_nothing(async_db_session, api_user, token, vendor, 3)
        resp = await admin.post(
            f"{SPEND}/rules",
            json={
                "vendor_id": vendor,
                "monthly_ceiling_micros": 750_000_000,
                "mtd_thresholds_pct": [100],
                "product_filter": ["actions"],
            },
        )
        assert resp.status_code == 201
        github = (await _summary(admin))["vendors"][0]
        actions = 2 * sum(_per_repo(raw).values())
        assert github["ceiling_basis_micros"] == actions
        assert github["ceiling_product_filter"] == ["actions"]
        assert github["month_to_date_micros"] == actions + 5_000_000
        assert github["ceiling_pct"] == round(actions * 100 / 750_000_000, 1)
        assert github["oldest_covered_day"] == "2026-10-01"
        # Fetched at 10-04 12:00 with a 24 h lag: complete through 10-02;
        # the 10-03 fetch covers it without completing it yet.
        assert github["newest_complete_day"] == "2026-10-02"

    async def test_a_zero_ceiling_is_a_ceiling(
        self, async_db_session, api_user, admin
    ) -> None:
        """$0 spent is within it, one cent is over it; no ceiling is neither."""
        vendor = await _vendor(admin)
        token = await _token(admin)
        for day in (1, 2, 3):
            await _fetched_nothing(async_db_session, api_user, token, vendor, day)

        async def github() -> dict[str, Any]:
            return dict((await _summary(admin))["vendors"][0])

        assert (await github())["ceiling_pct"] is None
        resp = await admin.post(
            f"{SPEND}/rules",
            json={
                "vendor_id": vendor,
                "monthly_ceiling_micros": 0,
                "daily_abs_micros": 0,
                "mtd_thresholds_pct": [100],
            },
        )
        assert resp.status_code == 201, resp.text
        rule = resp.json()["item"]
        assert (rule["monthly_ceiling_micros"], rule["daily_abs_micros"]) == (0, 0)
        row = await github()
        assert (row["ceiling_micros"], row["ceiling_basis_micros"]) == (0, 0)
        assert row["ceiling_pct"] == 0

        cent = dict(
            _fixture()["usageItems"][0],
            grossAmount=0.01,
            discountAmount=0,
            netAmount=0.01,
        )
        resp = await _ingest(
            async_db_session, api_user, token, vendor, {"usageItems": [cent]}
        )
        assert resp.status_code == 201, resp.text
        row = await github()
        assert (row["ceiling_micros"], row["ceiling_basis_micros"]) == (0, 10_000)
        assert row["ceiling_pct"] == 100

        # An existing limit can be lowered to zero, and not below it.
        for version, value, status in ((1, 5, 200), (2, 0, 200), (3, -1, 422)):
            resp = await admin.patch(
                f"{SPEND}/rules/{rule['id']}",
                json={"monthly_ceiling_micros": value},
                headers={"If-Match": f'"{version}"'},
            )
            assert resp.status_code == status, resp.text
            if status == 200:
                assert (await github())["ceiling_micros"] == value


class TestOneSourcePerMonth:
    """What a provider reported for a month and the recurring bill entered for
    the same month are the same money."""

    async def _aws(self, db: AsyncSession, admin: Any, *days: date) -> str:
        from app.models.overview import SpendLineItem

        vendor = await _vendor(admin, "AWS", "aws_cost_explorer", "cloud")
        for day in days:
            db.add(
                SpendLineItem(
                    tenant_id=TENANT_A,
                    vendor_id=UUID(vendor),
                    source="connector",
                    source_ref=f"aws:{day}",
                    amount_micros=7_000_000,
                    currency="USD",
                    period_start=day,
                    period_end=day,
                )
            )
        await db.flush()
        return vendor

    async def test_reported_lines_replace_the_entered_recurring_bill(
        self, async_db_session, admin
    ) -> None:
        # Lines in September only; the $40 bill is entered for both months.
        vendor = await self._aws(async_db_session, admin, date(2026, 9, 5))
        await _schedule(admin, vendor="AWS", amount_micros=40_000_000)
        await _ledger(
            admin,
            "cost-entries",
            incurred_on="2026-09-10",
            description="Support call",
            vendor="AWS",
            currency="USD",
            amount_micros=5_000_000,
        )
        summary = await _summary(admin, group_by="month", **LEDGER_WINDOW)
        assert sorted(
            (p["key"], p["source"], p["net_micros"]) for p in summary["series"]
        ) == [
            ("2026-09", "connector", 7_000_000),
            # A one-time cost is never the provider's recurring bill.
            ("2026-09", "manual", 5_000_000),
            ("2026-10", "recurring", 40_000_000),
        ]
        assert {p["vendor_id"] for p in summary["series"]} == {vendor}
        assert summary["totals"]["net_micros"] == 52_000_000

    async def test_a_yearly_bill_due_in_a_reported_month(
        self, async_db_session, admin
    ) -> None:
        """Charged, the bill stands on its due date and goes whole; amortized,
        only the reported month's part goes."""
        await self._aws(async_db_session, admin, date(2026, 8, 5))
        await _schedule(
            admin,
            vendor="AWS",
            amount_micros=120_000_000,
            cadence="annual",
            start_date="2026-08-01",
        )
        window = {"from": "2026-08-01", "to": "2026-09-30", "group_by": "month"}
        for view, expected in (
            ("charged", [("2026-08", 7_000_000)]),
            ("amortized", [("2026-08", 7_000_000), ("2026-09", 10_000_000)]),
        ):
            summary = await _summary(admin, view=view, **window)
            assert (
                sorted((p["key"], p["net_micros"]) for p in summary["series"])
                == expected
            )

    async def test_lines_before_a_mid_month_window_still_cover_the_month(
        self, async_db_session, admin
    ) -> None:
        await self._aws(async_db_session, admin, date(2026, 7, 3))
        await _schedule(
            admin, vendor="AWS", amount_micros=40_000_000, start_date="2026-07-20"
        )
        summary = await _summary(
            admin, group_by="month", **{"from": "2026-07-15", "to": "2026-07-31"}
        )
        assert summary["series"] == []

    async def test_a_bill_awaiting_its_amount_is_not_unknown_once_covered(
        self, async_db_session, admin
    ) -> None:
        await self._aws(async_db_session, admin, date(2026, 9, 5))
        await _schedule(admin, vendor="AWS", amount_kind="variable", amount_micros=None)
        (row,) = (await _summary(admin, **LEDGER_WINDOW))["vendors"]
        assert row["awaiting_amount_days"] == ["2026-10-01"]


class TestView:
    async def test_amortized_spreads_a_yearly_cost_and_is_echoed(self, admin) -> None:
        await _vendor(admin, "Namecheap", None, "saas")
        await _schedule(
            admin,
            vendor="Namecheap",
            cadence="annual",
            amount_micros=120_000_000,
            start_date="2026-09-01",
        )

        async def read(**params: Any) -> tuple[str, int, int]:
            body = await _summary(admin, group_by="month", **LEDGER_WINDOW, **params)
            (row,) = body["vendors"]
            return body["view"], row["last_month_micros"], row["month_to_date_micros"]

        assert await read(view="amortized") == ("amortized", 10_000_000, 10_000_000)
        assert await read(view="charged") == ("charged", 120_000_000, 0)
        assert await read() == ("charged", 120_000_000, 0)
        resp = await admin.get(f"{SPEND}/summary", params={"view": "monthly"})
        assert resp.status_code == 422


class TestUncoveredDays:
    async def test_a_hole_between_covered_days_is_listed_and_unknown(
        self, async_db_session, api_user, admin
    ) -> None:
        vendor = await _vendor(admin)
        await _vendor(admin, "Namecheap", None, "saas")
        token = await _token(admin)
        raw = _fixture()

        def on(day: int) -> dict[str, Any]:
            return {
                "usageItems": [
                    dict(i, date=f"2026-09-{day:02d}T00:00:00Z")
                    for i in raw["usageItems"]
                ]
            }

        for day in (27, 30):  # 28 and 29 never fetched
            await _ingest(
                async_db_session,
                api_user,
                token,
                vendor,
                on(day),
                query={"year": 2026, "month": 9, "day": day},
            )
        await _ingest(
            async_db_session,
            api_user,
            token,
            vendor,
            {"usageItems": []},
            query={"year": 2026, "month": 10, "day": 1},
        )
        await _ingest(async_db_session, api_user, token, vendor, raw)
        summary = await _summary(admin, **{"from": "2026-09-25", "to": "2026-10-03"})
        vendors = {v["name"]: v for v in summary["vendors"]}
        github = vendors["GitHub"]
        assert github["oldest_covered_day"] == "2026-09-27"
        assert github["newest_complete_day"] == "2026-10-02"
        # 09-25/26 are before the first covered day; 10-03 is after the newest
        # complete one — neither is listed. 10-01 was fetched and stated $0.
        assert github["uncovered_days"] == ["2026-09-28", "2026-09-29"]
        assert vendors["Namecheap"]["uncovered_days"] is None
        # Same rule as the figures: last month spans the hole, so it is null.
        assert github["last_month_micros"] is None
        narrow = await _summary(admin, **{"from": "2026-09-30", "to": "2026-10-02"})
        assert narrow["vendors"][0]["uncovered_days"] == []


class TestVendorNarrowing:
    async def test_vendor_param_narrows_everything(
        self, async_db_session, api_user, admin
    ) -> None:
        from app.models.overview import SpendAlert

        github = await _vendor(admin)
        names = await _vendor(admin, "Namecheap", None, "saas")
        await _vendor(admin, "AWS", "aws_cost_explorer", "cloud")
        token = await _token(admin)
        await _ingest(async_db_session, api_user, token, github, _fixture())
        await _schedule(admin, name="example.io")
        for vendor_id, rule in ((github, "daily_abs"), (names, "stale")):
            async_db_session.add(
                SpendAlert(
                    tenant_id=TENANT_A,
                    vendor_id=UUID(vendor_id),
                    vendor_key=vendor_id,
                    rule=rule,
                    scope_key="org",
                    period_key="2026-10-02",
                    fired_at=NOW,
                )
            )
        await async_db_session.commit()

        window = {"from": "2026-10-02", "to": "2026-10-02"}
        narrowed = await _summary(admin, vendor=github, **window)
        assert [v["id"] for v in narrowed["vendors"]] == [github]
        assert {p["vendor_id"] for p in narrowed["series"]} == {github}
        assert [a["vendor_id"] for a in narrowed["alerts"]] == [github]
        # AWS (UNKNOWN) is outside the narrowed read, so the total is whole.
        assert narrowed["totals"]["partial"] is False
        assert narrowed["totals"]["net_micros"] == sum(_per_repo(_fixture()).values())
        everything = await _summary(admin, **window)
        assert len(everything["vendors"]) == 3
        assert everything["totals"]["partial"] is True


class TestResources:
    async def test_rules_need_a_ceiling_for_thresholds_and_one_per_vendor(
        self, admin
    ) -> None:
        vendor = await _vendor(admin)
        resp = await admin.post(
            f"{SPEND}/rules", json={"vendor_id": vendor, "mtd_thresholds_pct": [50]}
        )
        assert resp.status_code == 422
        rule = {
            "vendor_id": vendor,
            "monthly_ceiling_micros": 750_000_000,
            "daily_abs_micros": 50_000_000,
            "spike_multiplier": "3",
            "median_window_days": 14,
            "mtd_thresholds_pct": [100, 50, 75, 90],
            "product_filter": ["actions"],
            "note": "success_metric/github-actions-monthly-spend",
        }
        resp = await admin.post(f"{SPEND}/rules", json=rule)
        assert resp.status_code == 201, resp.text
        assert resp.json()["item"]["mtd_thresholds_pct"] == [50, 75, 90, 100]
        assert (await admin.post(f"{SPEND}/rules", json=rule)).status_code == 409
        other = await _vendor(admin, "Elsewhere")
        await admin.post(f"{SPEND}/rules", json={"daily_abs_micros": 1})
        assert (
            await admin.post(f"{SPEND}/rules", json={"daily_abs_micros": 2})
        ).status_code == 409
        assert (
            await admin.post(f"{SPEND}/rules", json={"vendor_id": other})
        ).status_code == 201

    async def test_a_vendor_in_use_cannot_be_deleted(
        self, async_db_session, api_user, admin
    ) -> None:
        from app.models.overview import CostImportRun, SpendAlert, SpendLineItem

        vendor = await _vendor(admin)
        token = await _token(admin)
        resp = await _ingest(async_db_session, api_user, token, vendor, _fixture())
        assert resp.status_code == 201, resp.text

        async def held(model: Any) -> int:
            return len(
                (
                    await async_db_session.execute(
                        select(model.id).where(model.vendor_id == UUID(vendor))
                    )
                ).all()
            )

        lines = await held(SpendLineItem)
        assert lines > 0
        resp = await admin.delete(
            f"{SPEND}/vendors/{vendor}", headers={"If-Match": '"1"'}
        )
        assert resp.status_code == 409, resp.text
        body = resp.json()
        assert body["error"] == "vendor_in_use"
        assert body["used_by"] == ["import runs", "reported charges"]
        assert (await held(SpendLineItem), await held(CostImportRun)) == (lines, 1)

        # A rule alone is use too; without one the vendor can go.
        ruled = await _vendor(admin, "Vercel", None, "cloud")
        resp = await admin.post(
            f"{SPEND}/rules", json={"vendor_id": ruled, "daily_abs_micros": 1}
        )
        rule = resp.json()["item"]["id"]
        first = await admin.delete(
            f"{SPEND}/vendors/{ruled}", headers={"If-Match": '"1"'}
        )
        assert (first.status_code, first.json()["used_by"]) == (409, ["a spend rule"])
        resp = await admin.delete(f"{SPEND}/rules/{rule}", headers={"If-Match": '"1"'})
        assert resp.status_code in (200, 204), resp.text

        # So is an open alert: deleting its row would leave coord's copy open.
        alert = SpendAlert(
            tenant_id=TENANT_A,
            vendor_id=UUID(ruled),
            vendor_key=ruled,
            rule="stale",
            scope_key="org",
            period_key="2026-10-03",
            threshold_key=0,
            detail={},
            fired_at=datetime(2026, 10, 3, tzinfo=UTC),
        )
        async_db_session.add(alert)
        await async_db_session.flush()
        gone = f"{SPEND}/vendors/{ruled}"
        resp = await admin.delete(gone, headers={"If-Match": '"1"'})
        assert (resp.status_code, resp.json()["used_by"]) == (409, ["an open alert"])
        # Resolved, but coord has not taken it yet.
        alert.resolved_at = datetime.now(UTC)
        for untold in ("pending", "failed", "unsupported", "disabled"):
            alert.coord_status = untold
            await async_db_session.flush()
            resp = await admin.delete(gone, headers={"If-Match": '"1"'})
            assert resp.status_code == 409, untold
        alert.coord_status = "sent"
        await async_db_session.flush()
        resp = await admin.delete(gone, headers={"If-Match": '"1"'})
        assert resp.status_code in (200, 204), resp.text

    async def test_a_rule_cannot_name_another_tenants_vendor(
        self, admin, admin_b
    ) -> None:
        vendor_b = await _vendor(admin_b)
        resp = await admin.post(
            f"{SPEND}/rules", json={"vendor_id": vendor_b, "daily_abs_micros": 1}
        )
        assert resp.status_code == 422

    async def test_connector_config_refuses_credentials(self, admin) -> None:
        resp = await admin.post(
            f"{SPEND}/vendors",
            json={
                "name": "Vercel",
                "category": "cloud",
                "connector": "vercel_billing",
                "connector_config": {"team_id": "t", "auth": {"api_token": "nope"}},
            },
        )
        assert resp.status_code == 422
        assert "nope" not in resp.text

    async def test_vendor_names_are_unique_ignoring_case_and_whitespace(
        self, admin
    ) -> None:
        """Ledger attribution matches vendor names ignoring case and outer
        whitespace, so the store refuses names that would collide there."""
        await _vendor(admin)  # "GitHub"
        for name in ("github", " GITHUB ", "GitHub\t"):
            resp = await admin.post(
                f"{SPEND}/vendors", json={"name": name, "category": "saas"}
            )
            assert resp.status_code == 409, (name, resp.text)
            assert resp.json()["error"] == "name_taken"
        other = await _vendor(admin, "Elsewhere", None, "saas")
        resp = await admin.patch(
            f"{SPEND}/vendors/{other}",
            json={"name": "  github"},
            headers={"If-Match": '"1"'},
        )
        assert resp.status_code == 409, resp.text
        # Stored without outer whitespace.
        resp = await admin.post(
            f"{SPEND}/vendors", json={"name": "  Hetzner  ", "category": "cloud"}
        )
        assert resp.status_code == 201, resp.text
        assert resp.json()["item"]["name"] == "Hetzner"

    async def test_connector_config_admits_only_the_connectors_keys(
        self, admin
    ) -> None:
        """Each connector allow-lists its non-secret settings; any other key
        is refused BY NAME, its value never echoed."""
        secret = "x7Gq2LmP9v" + "R4tY8wZ1kN3b"  # a 22-char token under a plain key
        resp = await admin.post(
            f"{SPEND}/vendors",
            json={
                "name": "Vercel",
                "category": "cloud",
                "connector": "vercel_billing",
                "connector_config": {"team_id": "team_1", "ref": secret},
            },
        )
        assert resp.status_code == 422, resp.text
        assert resp.json()["error"] == "config_key_not_allowed"
        assert "'ref'" in resp.text
        assert secret not in resp.text
        # A key NAME shaped like a credential is redacted, not echoed.
        pasted = "ghp_" + "Z9y8X7w6V5u4T3s2R1q0P9o8N7m6L5k4J3i2"
        resp = await admin.post(
            f"{SPEND}/vendors",
            json={
                "name": "Vercel",
                "category": "cloud",
                "connector": "vercel_billing",
                "connector_config": {pasted: "team_1"},
            },
        )
        assert resp.status_code == 422
        assert resp.json()["error"] == "config_key_not_allowed"
        assert pasted not in resp.text
        assert "redacted" in resp.text
        # A vendor with no connector admits no settings at all.
        resp = await admin.post(
            f"{SPEND}/vendors",
            json={"name": "Hetzner", "category": "cloud", "connector_config": {"x": 1}},
        )
        assert resp.status_code == 422
        assert resp.json()["error"] == "config_key_not_allowed"
        # Nested objects are not settings.
        resp = await admin.post(
            f"{SPEND}/vendors",
            json={
                "name": "Vercel",
                "category": "cloud",
                "connector": "vercel_billing",
                "connector_config": {"team_id": {"id": "t"}},
            },
        )
        assert resp.status_code == 422
        assert resp.json()["error"] == "config_value_not_allowed"

    async def test_ids_and_slugs_under_allowed_keys_are_accepted(self, admin) -> None:
        resp = await admin.post(
            f"{SPEND}/vendors",
            json={
                "name": "Cloudflare",
                "category": "cloud",
                "connector": "cloudflare_billing",
                # A Cloudflare account id: 32 hex characters.
                "connector_config": {"account_id": "9f3c1e7a5b2d4c6e8a0b1c2d3e4f5a6b"},
            },
        )
        assert resp.status_code == 201, resp.text
        resp = await admin.post(
            f"{SPEND}/vendors",
            json={
                "name": "AWS",
                "category": "cloud",
                "connector": "aws_cost_explorer",
                "connector_config": {"account_id": "123456789012"},
            },
        )
        assert resp.status_code == 201, resp.text
        # The allow-list is what the connector READS: a role ARN is part of
        # the linked credential (the vault), not a vendor setting.
        resp = await admin.patch(
            f"{SPEND}/vendors/{resp.json()['item']['id']}",
            json={
                "connector_config": {
                    "account_id": "123456789012",
                    "role_arn": "arn:aws:iam::123456789012:role/qontinui-spend-r",
                }
            },
            headers={"If-Match": '"1"'},
        )
        assert resp.status_code == 422, resp.text
        assert resp.json()["error"] == "config_key_not_allowed"

    async def test_a_known_credential_prefix_is_refused_even_under_an_allowed_key(
        self, admin
    ) -> None:
        for secret in (
            "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8",
            "github_pat_" + "11ABCDEFG0123456789_abcdefghijklmnop",
            "sk-ant-" + "api03-abcdefghijklmnopqrstuvwxyz",
            "AKIAIOSFODNN7EXAMPLE",
        ):
            resp = await admin.post(
                f"{SPEND}/vendors",
                json={
                    "name": "GitHub",
                    "category": "source_hosting",
                    "connector": "github_billing",
                    "connector_config": {"org": secret},
                },
            )
            assert resp.status_code == 422, secret
            assert resp.json()["error"] == "credential_in_config"
            assert "'org'" in resp.text
            assert secret not in resp.text

    async def test_writes_are_audited(self, async_db_session, admin) -> None:
        from app.models.overview import ChangeLog

        vendor = await _vendor(admin)
        resp = await admin.patch(
            f"{SPEND}/vendors/{vendor}",
            json={"preset_key": "github"},
            headers={"If-Match": '"1"'},
        )
        assert resp.status_code == 200, resp.text
        rows = (
            (
                await async_db_session.execute(
                    select(ChangeLog.action).where(
                        ChangeLog.tenant_id == TENANT_A, ChangeLog.resource == "vendors"
                    )
                )
            )
            .scalars()
            .all()
        )
        assert sorted(rows) == ["create", "update"]


class TestConcurrentWrites:
    """Two writes to one record, or a write and the deletion of the vendor it
    names, each request on its own connection and committing for real, which
    the shared-session fixtures cannot show.

    A third connection holds the row until both requests are waiting for it,
    so they always overlap. Of two updates naming ONE version, without the lock
    on load both have read the same version by then, and both succeed.
    """

    #: Its own project, so the committed rows touch no other test's.
    TENANT = UUID("dddddddd-0000-4000-8000-000000000004")
    RECORDS = {
        "vendors": ({"name": "Contested", "category": "saas"}, "preset_key"),
        "rules": ({"monthly_ceiling_micros": 1_000_000}, "note"),
    }

    @pytest_asyncio.fixture()
    async def separate_connections(self, request, test_engine):
        from types import SimpleNamespace

        from sqlalchemy.ext.asyncio import async_sessionmaker

        from app.api.deps import get_async_db
        from app.models.overview import ChangeLog, ImportToken, SpendRule, Vendor

        # As production's sessions are, unless a test asks for the other.
        sessions = async_sessionmaker(
            test_engine,
            expire_on_commit=False,
            autoflush=getattr(request, "param", False),
        )

        async def _clear() -> None:
            # Before as well as after: a run killed mid-test leaves its rows.
            async with sessions() as session:
                for model in (ChangeLog, SpendRule, ImportToken, Vendor):
                    table = model.__table__
                    await session.execute(
                        table.delete().where(table.c.tenant_id == self.TENANT)
                    )
                await session.commit()

        async def _fresh_session():
            async with sessions() as session:
                yield session

        await _clear()
        user = SimpleNamespace(id=uuid4(), email="racer@example.com")
        app = _app(None, user, self.TENANT, ("admin",))  # type: ignore[arg-type]
        app.dependency_overrides[get_async_db] = _fresh_session
        try:
            async with _client(app) as client:
                yield client, sessions
        finally:
            await _clear()

    async def _race(
        self, sessions: Any, path: str, record_id: str, requests: list[Any]
    ) -> list[httpx.Response]:
        """Send ``requests`` so that all of them meet the row while it is
        held, queued for it in the order given, then let it go. A request may
        also wait on a row that references it."""
        from app.models.overview import (
            CostImportRun,
            ImportToken,
            SpendRule,
            Vendor,
        )

        model: Any = Vendor if path == "vendors" else SpendRule
        async with sessions() as holder:
            await holder.execute(
                select(model.id).where(model.id == UUID(record_id)).with_for_update()
            )
            racing: list[Any] = []
            try:
                for request in requests:
                    racing.append(asyncio.ensure_future(request))
                    await self._until_waiting(
                        sessions,
                        (Vendor, CostImportRun, SpendRule, ImportToken),
                        len(racing),
                    )
            finally:
                await holder.rollback()
        return await asyncio.gather(*racing)

    @staticmethod
    async def _until_waiting(
        sessions: Any, models: tuple[Any, ...], count: int
    ) -> None:
        """Until ``count`` statements on any of the models' tables wait for a
        lock."""
        waiting = text(
            "SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' "
            "AND datname = current_database() AND query LIKE ANY(:tables)"
        ).bindparams(tables=[f"%{m.__table__.fullname}%" for m in models])
        async with sessions() as watcher, asyncio.timeout(20):
            while await watcher.scalar(waiting) < count:
                # A new transaction, or the activity view is a snapshot.
                await watcher.rollback()
                await asyncio.sleep(0.02)

    def _import_run(self, vendor_id: str) -> Any:
        from app.models.overview import CostImportRun

        return CostImportRun(
            tenant_id=self.TENANT,
            vendor_id=UUID(vendor_id),
            connector="github_billing",
            transport="push",
            granularity="day",
            status="ok",
        )

    @pytest.mark.parametrize("path", ["vendors", "rules"])
    async def test_two_updates_naming_one_version_have_one_winner(
        self, separate_connections, path: str
    ) -> None:
        client, sessions = separate_connections
        body, field = self.RECORDS[path]
        created = await client.post(f"{SPEND}/{path}", json=body)
        assert created.status_code == 201, created.text
        url = f"{SPEND}/{path}/{created.json()['item']['id']}"

        responses = await self._race(
            sessions,
            path,
            created.json()["item"]["id"],
            [
                client.patch(url, json={field: value}, headers={"If-Match": '"1"'})
                for value in ("first", "second")
            ],
        )
        assert sorted(r.status_code for r in responses) == [200, 409], [
            r.text for r in responses
        ]
        won = next(r for r in responses if r.status_code == 200).json()["item"]
        stored = (await client.get(url)).json()["item"]
        assert stored["version"] == 2
        assert stored[field] == won[field]

    @pytest.mark.parametrize("path", ["vendors", "rules"])
    async def test_an_update_and_a_delete_naming_one_version_have_one_winner(
        self, separate_connections, path: str
    ) -> None:
        client, sessions = separate_connections
        body, field = self.RECORDS[path]
        created = await client.post(f"{SPEND}/{path}", json=body)
        assert created.status_code == 201, created.text
        url = f"{SPEND}/{path}/{created.json()['item']['id']}"

        update, delete = await self._race(
            sessions,
            path,
            created.json()["item"]["id"],
            [
                client.patch(url, json={field: "kept"}, headers={"If-Match": '"1"'}),
                client.delete(url, headers={"If-Match": '"1"'}),
            ],
        )
        # The loser is stale, or finds the record gone.
        assert (update.status_code, delete.status_code) in {(200, 409), (404, 204)}

    async def test_a_delete_waits_for_an_import_in_flight_and_sees_it(
        self, separate_connections
    ) -> None:
        from app.models.overview import Vendor

        client, sessions = separate_connections
        body, _ = self.RECORDS["vendors"]
        created = await client.post(f"{SPEND}/vendors", json=body)
        vendor = created.json()["item"]["id"]
        async with sessions() as ingest:
            ingest.add(self._import_run(vendor))
            await ingest.flush()
            deleting = asyncio.ensure_future(
                client.delete(f"{SPEND}/vendors/{vendor}", headers={"If-Match": '"1"'})
            )
            try:
                await self._until_waiting(sessions, (Vendor,), 1)
            finally:
                await ingest.commit()
        resp = await deleting
        assert resp.status_code == 409, resp.text
        assert resp.json()["used_by"] == ["import runs"]

    async def test_a_delete_naming_the_version_an_update_is_making_is_still_checked(
        self, separate_connections
    ) -> None:
        """The delete arrives before version 2 is committed. Compared with a
        version read ahead of the lock, it would skip the in-use check and
        then delete version 2, history included."""
        client, sessions = separate_connections
        body, field = self.RECORDS["vendors"]
        created = await client.post(f"{SPEND}/vendors", json=body)
        vendor = created.json()["item"]["id"]
        async with sessions() as session:
            session.add(self._import_run(vendor))
            await session.commit()
        url = f"{SPEND}/vendors/{vendor}"

        update, delete = await self._race(
            sessions,
            "vendors",
            vendor,
            [
                client.patch(url, json={field: "kept"}, headers={"If-Match": '"1"'}),
                client.delete(url, headers={"If-Match": '"2"'}),
            ],
        )
        assert update.status_code == 200, update.text
        assert delete.status_code == 409, delete.text
        assert delete.json()["used_by"] == ["import runs"]

    #: ``unknown_vendor`` as this app renders it: the refusal envelope is added
    #: by ``app.main``'s exception handler, which the test app does not have.
    NO_VENDOR = "No vendor with that id exists in this project."

    def _push(self, client: httpx.AsyncClient, token: str, vendor: str) -> Any:
        return client.post(
            f"{SPEND}/ingest/github_billing",
            json={"vendor_id": vendor, "query": DAY, "raw": _fixture()},
            headers={"Authorization": f"Bearer {token}"},
        )

    def _delete(self, client: httpx.AsyncClient, vendor: str) -> Any:
        return client.delete(f"{SPEND}/vendors/{vendor}", headers={"If-Match": '"1"'})

    async def _ingest_behind_a_delete(
        self, client: httpx.AsyncClient, sessions: Any, *, scoped: bool
    ) -> None:
        vendor = await _vendor(client)
        token = await _token(client, vendor if scoped else None)
        delete, ingest = await self._race(
            sessions,
            "vendors",
            vendor,
            [self._delete(client, vendor), self._push(client, token, vendor)],
        )
        assert delete.status_code == 204, delete.text
        assert ingest.status_code == 404, ingest.text
        assert ingest.json()["detail"] == self.NO_VENDOR

    @pytest.mark.parametrize("scoped", [True, False])
    async def test_an_ingest_behind_a_vendor_delete_finds_no_vendor(
        self, separate_connections, scoped: bool
    ) -> None:
        await self._ingest_behind_a_delete(*separate_connections, scoped=scoped)

    @pytest.mark.parametrize("separate_connections", [True], indirect=True)
    async def test_an_ingest_locks_the_vendor_before_its_token(
        self, separate_connections
    ) -> None:
        """The delete locks the vendor, then its tokens. Under autoflush a token
        written first would be flushed first, and the two would deadlock."""
        await self._ingest_behind_a_delete(*separate_connections, scoped=True)

    @pytest.mark.parametrize(
        ("path", "body", "refusal"),
        [
            (
                "rules",
                {"monthly_ceiling_micros": 1_000_000},
                {
                    "error": "unknown_vendor",
                    "message": "There is no such vendor in this project.",
                },
            ),
            ("import-tokens", {"name": "late"}, {"detail": NO_VENDOR}),
        ],
    )
    async def test_a_record_for_a_vendor_being_deleted_is_refused_as_such(
        self,
        separate_connections,
        path: str,
        body: dict[str, Any],
        refusal: dict[str, str],
    ) -> None:
        client, sessions = separate_connections
        vendor = await _vendor(client)
        delete, create = await self._race(
            sessions,
            "vendors",
            vendor,
            [
                self._delete(client, vendor),
                client.post(f"{SPEND}/{path}", json={**body, "vendor_id": vendor}),
            ],
        )
        assert delete.status_code == 204, delete.text
        assert create.status_code == 422, create.text
        assert create.json() == refusal

    async def test_a_delete_behind_an_ingest_finds_the_vendor_in_use(
        self, separate_connections
    ) -> None:
        """A regression guard: the run's own foreign key also holds the vendor,
        so this passes without the ingest's explicit lock."""
        from app.models.overview import CostImportRun, SpendLineItem

        client, sessions = separate_connections
        vendor = await _vendor(client)
        token = await _token(client, vendor)
        ingest, delete = await self._race(
            sessions,
            "vendors",
            vendor,
            [self._push(client, token, vendor), self._delete(client, vendor)],
        )
        assert ingest.status_code == 201, ingest.text
        assert delete.status_code == 409, delete.text
        assert delete.json()["error"] == "vendor_in_use"
        async with sessions() as session:
            for model in (SpendLineItem, CostImportRun):
                assert await session.scalar(
                    select(model.id).where(model.vendor_id == UUID(vendor)).limit(1)
                )


class TestVendorAndTokenWrites:
    @pytest.mark.parametrize("field", ["name", "category"])
    async def test_a_null_for_a_required_field_names_the_field(
        self, admin, field: str
    ) -> None:
        vendor = await _vendor(admin)
        resp = await admin.patch(
            f"{SPEND}/vendors/{vendor}",
            json={field: None},
            headers={"If-Match": '"1"'},
        )
        assert resp.status_code == 422, resp.text
        assert resp.json()["error"] == "field_required"
        assert resp.json()["fields"] == [field]

    async def test_a_null_currency_on_a_rule_names_the_field(self, admin) -> None:
        created = await admin.post(f"{SPEND}/rules", json={"daily_abs_micros": 1})
        rule = created.json()["item"]["id"]
        resp = await admin.patch(
            f"{SPEND}/rules/{rule}",
            json={"currency": None},
            headers={"If-Match": '"1"'},
        )
        assert resp.status_code == 422, resp.text
        assert resp.json()["fields"] == ["currency"]

    async def test_only_a_unique_violation_is_reported_as_a_duplicate(
        self, async_db_session
    ) -> None:
        """At the store, since the API refuses every such value before it."""
        from types import SimpleNamespace

        from sqlalchemy.exc import IntegrityError

        from app.models.overview import SpendRule
        from app.spend.resources import spend_rule_store

        row = SpendRule(
            tenant_id=TENANT_A, currency="USD", spike_multiplier=Decimal("0.5")
        )
        ctx: Any = SimpleNamespace(db=async_db_session)
        with pytest.raises(IntegrityError):
            await spend_rule_store()._flush(ctx, add=row)
        # The savepoint took the failure: the session still works.
        assert row not in async_db_session
        assert await async_db_session.scalar(select(1)) == 1

    async def test_a_multiplier_that_rounds_to_one_is_refused(self, admin) -> None:
        """A guard on ``overview.precision``: 1.001 is stored as 1.00, which the
        column's CHECK refuses."""
        resp = await admin.post(f"{SPEND}/rules", json={"spike_multiplier": "1.001"})
        assert resp.status_code == 422, resp.text

    @pytest.mark.parametrize("read", [False, True])
    async def test_an_ingest_and_a_freshness_read_each_mark_the_token_used(
        self, async_db_session, api_user, admin, read: bool
    ) -> None:
        from app.models.overview import ImportToken

        vendor = await _vendor(admin)
        token = await _token(admin, vendor)

        async def last_used() -> Any:
            return await async_db_session.scalar(
                select(ImportToken.last_used_at).where(
                    ImportToken.vendor_id == UUID(vendor)
                )
            )

        assert await last_used() is None
        if read:
            app = _app(async_db_session, api_user, TENANT_A, ())
            async with _client(app, {"Authorization": f"Bearer {token}"}) as c:
                resp = await c.get(
                    f"{SPEND}/ingest/github_billing/freshness",
                    params={"vendor_id": vendor},
                )
            assert resp.status_code == 200, resp.text
        else:
            resp = await _ingest(async_db_session, api_user, token, vendor, _fixture())
            assert resp.status_code == 201, resp.text
        assert await last_used() == NOW


class TestAlertPreferences:
    async def test_default_unmuted_and_own_switch(self, operator) -> None:
        assert (await operator.get(f"{SPEND}/alert-preferences")).json() == {
            "muted": False
        }
        resp = await operator.put(f"{SPEND}/alert-preferences", json={"muted": True})
        assert resp.status_code == 200
        assert (await operator.get(f"{SPEND}/alert-preferences")).json() == {
            "muted": True
        }


async def test_cost_entry_day_payload_uses_the_utc_date() -> None:
    """A guard on the fixture itself: every item is dated the queried day."""
    raw = _fixture()
    assert {i["date"][:10] for i in raw["usageItems"]} == {
        date(2026, 10, 2).isoformat()
    }
    assert set(raw["usageItems"][0]) == {
        "date",
        "product",
        "sku",
        "quantity",
        "unitType",
        "pricePerUnit",
        "grossAmount",
        "discountAmount",
        "netAmount",
        "organizationName",
        "repositoryName",
    }
