"""Provider-reported spend, Phases 7–9 against real Postgres: the credential
vault, "Link account", the server pull, the AWS tenant pin, and the two
no-money connectors' effects.

Plan ``2026-10-03-provider-reported-spend-collection-alerts-and-mobile``.
What this file pins:

* **The value never leaves the vault.** A sentinel token is linked, read,
  re-linked, refused and unlinked, and is asserted absent from every response
  body, every log line (stdlib and stdout), every change-log row and every
  import-run row. A validation failure stores nothing. Unlink gives
  ``not_linked``.
* **Only a project admin** links, reads the status of, or unlinks a credential.
* **The server pull** goes through the same normaliser as the ingest door and
  records ``transport=pull``; it honours the connector's minimum interval, and
  a provider refusal is a ``failed`` run with a typed, value-free reason.
* **The AWS task-role arm serves only the pinned tenant** — another tenant's
  ``aws_cost_explorer`` vendor is refused on it (policy
  ``aws-account-is-per-tenant``) — and Cost Explorer's day is complete only
  once a run finished 48 h after it ended.
* **No-money connectors** write no line item and never write the Costs
  ledger: Workspace seats warn on a changed seat count against the schedule's
  notes; Namecheap records each domain's expiry and AutoRenew (the renewals
  read's ``auto_renew``), warns about a domain that will not auto-renew, and
  notes a domain whose schedule is missing or falls due elsewhere.

The vault is an in-process ``MemoryStore``; every provider is an
``httpx.MockTransport``; coord's identity read is stubbed as in Phase 1.
"""

from __future__ import annotations

import json
import logging
from datetime import UTC, date, datetime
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
NOW = datetime(2026, 10, 3, 12, 0, tzinfo=UTC)
SENTINEL = "SENTINEL-7f3a-c0ffee-not-a-real-token"
FIXTURES = Path(__file__).parent / "fixtures" / "spend"


# ===========================================================================
# Harness
# ===========================================================================


@pytest.fixture(autouse=True)
def _clock_and_vault(monkeypatch: pytest.MonkeyPatch):
    import app.spend.ingest as ingest_module
    import app.spend.router as router_module
    from app.spend import credentials

    monkeypatch.setattr(router_module, "_now", lambda: NOW)
    monkeypatch.setattr(ingest_module, "_now", lambda: NOW)

    async def no_evaluate(tenant_id: UUID) -> None:
        return None

    monkeypatch.setattr(router_module, "after_ingest", no_evaluate)
    store = credentials.MemoryStore()
    credentials.set_store(store)
    yield store
    credentials.set_store(None)


@pytest.fixture()
def provider(monkeypatch: pytest.MonkeyPatch):
    """Every connector HTTP call goes to the handler a test installs."""
    from app.spend.connectors import _http

    calls: list[httpx.Request] = []
    state: dict[str, Any] = {"handler": lambda r: httpx.Response(500)}

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return state["handler"](request)

    monkeypatch.setattr(
        _http, "transport_factory", lambda: httpx.MockTransport(handler)
    )

    def install(fn):
        state["handler"] = fn
        return calls

    return install


@pytest_asyncio.fixture()
async def api_user(async_db_session: AsyncSession):
    from app.models.user import User

    user = User(
        email=f"cred_{uuid4().hex[:8]}@example.com",
        username=f"cred_{uuid4().hex[:8]}",
        full_name="Credential Tester",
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


def _client(app: FastAPI) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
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
    name: str,
    connector: str | None,
    category: str = "cloud",
    config: dict[str, Any] | None = None,
) -> str:
    body: dict[str, Any] = {"name": name, "category": category}
    if connector:
        body["connector"] = connector
        body["connector_config"] = config or {}
    resp = await client.post(f"{SPEND}/vendors", json=body)
    assert resp.status_code == 201, resp.text
    return str(resp.json()["item"]["id"])


async def _summary(client: httpx.AsyncClient, **params: Any) -> dict[str, Any]:
    resp = await client.get(f"{SPEND}/summary", params=params)
    assert resp.status_code == 200, resp.text
    return dict(resp.json())


def _github_ok(request: httpx.Request) -> httpx.Response:
    assert request.url.host == "api.github.com"
    return httpx.Response(200, json={"usageItems": []})


async def _everything_stored(db: AsyncSession) -> str:
    """Every row of every table this feature writes, as text."""
    parts: list[str] = []
    for table in (
        "overview.change_log",
        "overview.cost_import_runs",
        "overview.spend_line_items",
        "overview.cost_entries",
        "overview.vendors",
        "overview.recurring_costs",
        "overview.spend_alerts",
    ):
        rows = (
            await db.execute(text(f"SELECT row_to_json(t)::text FROM {table} t"))
        ).all()
        parts.extend(r[0] for r in rows)
    return "\n".join(parts)


# ===========================================================================
# Phase 7 — the vault and the Link-account routes
# ===========================================================================


class TestLinkAccount:
    async def test_link_status_unlink_and_the_value_never_leaves(
        self,
        async_db_session,
        admin,
        provider,
        _clock_and_vault,
        caplog,
        capsys,
    ) -> None:
        caplog.set_level(logging.DEBUG)
        await _vendor(
            admin, "GitHub", "github_billing", "source_hosting", {"org": "example-org"}
        )
        calls = provider(_github_ok)

        status = await admin.get(f"{SPEND}/connectors/github_billing/credential")
        assert status.json() == {
            "connector": "github_billing",
            "status": "not_linked",
            "arm": None,
        }

        linked = await admin.put(
            f"{SPEND}/connectors/github_billing/credential",
            json={"credential": {"token": SENTINEL, "org": "example-org"}},
        )
        assert linked.status_code == 200, linked.text
        assert linked.json() == {
            "connector": "github_billing",
            "status": "linked",
            "arm": "secret",
        }
        # Validated with ONE live provider call, the token in a header.
        assert len(calls) == 1
        assert calls[0].headers["authorization"] == f"Bearer {SENTINEL}"
        # Stored under the IaC path, as the vault's value only.
        name = f"qontinui/development/web/spend/{TENANT_A}/github_billing"
        assert json.loads(_clock_and_vault.values[name]) == {
            "token": SENTINEL,
            "org": "example-org",
        }

        relinked = await admin.put(
            f"{SPEND}/connectors/github_billing/credential",
            json={"credential": {"token": SENTINEL + "-2", "org": "example-org"}},
        )
        assert relinked.status_code == 200
        read = await admin.get(f"{SPEND}/connectors/github_billing/credential")
        assert read.json()["status"] == "linked"

        summary = await _summary(admin)
        vendor = summary["vendors"][0]
        assert vendor["credential_status"] == "linked"
        # Linked but nothing collected yet: "never", not "not linked".
        assert vendor["status"] == "never"

        gone = await admin.delete(f"{SPEND}/connectors/github_billing/credential")
        assert gone.status_code == 200
        assert gone.json()["status"] == "not_linked"
        assert name not in _clock_and_vault.values

        stored = await _everything_stored(async_db_session)
        log_rows = (
            (
                await async_db_session.execute(
                    text(
                        "SELECT action FROM overview.change_log "
                        "WHERE resource = 'spend_credentials' ORDER BY created_at"
                    )
                )
            )
            .scalars()
            .all()
        )
        assert list(log_rows) == ["create", "update", "delete"]
        captured = capsys.readouterr()
        for blob in (
            linked.text,
            relinked.text,
            read.text,
            gone.text,
            json.dumps(summary),
            stored,
            caplog.text,
            captured.out + captured.err,
        ):
            assert SENTINEL not in blob

    async def test_a_refused_credential_stores_nothing_and_echoes_nothing(
        self, async_db_session, admin, provider, _clock_and_vault, caplog
    ) -> None:
        caplog.set_level(logging.DEBUG)
        provider(lambda r: httpx.Response(401, text=f"Bad credentials {SENTINEL}"))
        resp = await admin.put(
            f"{SPEND}/connectors/vercel_billing/credential",
            json={"credential": {"token": SENTINEL, "team_id": "team_x"}},
        )
        assert resp.status_code == 422
        assert resp.json()["error"] == "credential_rejected"
        assert resp.json()["reason"] == "unauthorized"
        assert _clock_and_vault.values == {}
        status = await admin.get(f"{SPEND}/connectors/vercel_billing/credential")
        assert status.json()["status"] == "not_linked"
        stored = await _everything_stored(async_db_session)
        for blob in (resp.text, stored, caplog.text):
            assert SENTINEL not in blob

    async def test_malformed_bodies_never_echo_the_input(
        self, admin, provider, _clock_and_vault
    ) -> None:
        provider(_github_ok)
        for body in (
            {"credential": {"token": SENTINEL}},  # org missing
            {"credential": {"token": SENTINEL, "org": "o", "extra": SENTINEL}},
            {"credential": {"token": [SENTINEL], "org": "o"}},
            {"token": SENTINEL},
        ):
            resp = await admin.put(
                f"{SPEND}/connectors/github_billing/credential", json=body
            )
            assert resp.status_code == 422, resp.text
            assert SENTINEL not in resp.text
        raw = await admin.put(
            f"{SPEND}/connectors/github_billing/credential",
            content=f'{{"credential": {SENTINEL}',
        )
        assert raw.status_code == 422
        assert SENTINEL not in raw.text
        assert _clock_and_vault.values == {}

    async def test_only_a_project_admin(self, operator) -> None:
        for method in ("get", "put", "delete"):
            kwargs = {"json": {"credential": {}}} if method == "put" else {}
            resp = await getattr(operator, method)(
                f"{SPEND}/connectors/github_billing/credential", **kwargs
            )
            assert resp.status_code == 403, (method, resp.text)
        # The connector catalogue (no state, no values) is a member read.
        listing = await operator.get(f"{SPEND}/connectors")
        assert listing.status_code == 200
        keys = {c["key"] for c in listing.json()["connectors"]}
        assert "namecheap_domains" in keys and "aws_cost_explorer" in keys
        github = next(
            c for c in listing.json()["connectors"] if c["key"] == "github_billing"
        )
        assert {f["name"]: f["secret"] for f in github["fields"]} == {
            "token": True,
            "org": False,
        }
        assert "Administration: Read-only" in github["help"]
        # The issued ExternalId is a project administrator's read only: an
        # operator gets null (withheld) on every connector, never {}.
        aws = next(
            c for c in listing.json()["connectors"] if c["key"] == "aws_cost_explorer"
        )
        assert aws["issued"] is None
        assert github["issued"] is None
        assert all(c["issued"] is None for c in listing.json()["connectors"])

    async def test_an_unknown_connector_is_404(self, admin) -> None:
        resp = await admin.get(f"{SPEND}/connectors/nope/credential")
        assert resp.status_code == 404

    async def test_a_removed_connectors_credential_can_only_be_unlinked(
        self, async_db_session, admin, _clock_and_vault
    ) -> None:
        name = f"qontinui/development/web/spend/{TENANT_A}/anthropic_cost_report"
        others = f"qontinui/development/web/spend/{TENANT_B}/anthropic_cost_report"
        for stored in (name, others):
            _clock_and_vault.values[stored] = json.dumps({"api_key": SENTINEL})
        url = f"{SPEND}/connectors/anthropic_cost_report/credential"

        status = await admin.get(url)
        assert status.status_code == 200
        assert status.json()["status"] == "linked"
        relink = await admin.put(url, json={"credential": {"api_key": SENTINEL}})
        assert relink.status_code == 404
        assert name in _clock_and_vault.values

        gone = await admin.delete(url)
        assert gone.status_code == 200
        assert gone.json()["status"] == "not_linked"
        assert name not in _clock_and_vault.values
        assert others in _clock_and_vault.values
        logged = await async_db_session.execute(
            text(
                "SELECT record_id, action FROM overview.change_log "
                "WHERE resource = 'spend_credentials'"
            )
        )
        assert [tuple(r) for r in logged] == [("anthropic_cost_report", "delete")]

    async def test_a_tenant_never_sees_another_tenants_link(
        self, admin, admin_b, provider
    ) -> None:
        provider(_github_ok)
        resp = await admin.put(
            f"{SPEND}/connectors/github_billing/credential",
            json={"credential": {"token": SENTINEL, "org": "example-org"}},
        )
        assert resp.status_code == 200
        other = await admin_b.get(f"{SPEND}/connectors/github_billing/credential")
        assert other.json()["status"] == "not_linked"

    async def test_no_vault_refuses_a_link_honestly(self, admin, provider) -> None:
        from app.spend import credentials

        credentials.set_store(credentials.DisabledStore())
        provider(_github_ok)
        resp = await admin.put(
            f"{SPEND}/connectors/github_billing/credential",
            json={"credential": {"token": SENTINEL, "org": "example-org"}},
        )
        assert resp.status_code == 503
        assert resp.json()["reason"] == "store_unavailable"
        assert SENTINEL not in resp.text


class TestVaultChoice:
    async def test_development_has_no_vault_and_production_uses_aws(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        from app.core.config import settings
        from app.spend import credentials

        credentials.set_store(None)
        monkeypatch.setattr(settings, "SPEND_CREDENTIAL_STORE", None)
        monkeypatch.setattr(settings, "ENVIRONMENT", "development")
        assert isinstance(credentials.get_store(), credentials.DisabledStore)
        credentials.set_store(None)
        monkeypatch.setattr(settings, "ENVIRONMENT", "staging")
        store = credentials.get_store()
        assert isinstance(store, credentials.AwsSecretsManagerStore)
        assert credentials.secret_name(TENANT_A, "upstash_billing") == (
            f"qontinui/staging/web/spend/{TENANT_A}/upstash_billing"
        )

    async def test_unlink_deletes_without_recovery(self) -> None:
        from app.spend.credentials import AwsSecretsManagerStore

        deleted: list[dict[str, Any]] = []

        class FakeSm:
            def delete_secret(self, **kw: Any) -> None:
                deleted.append(kw)

        store = AwsSecretsManagerStore("us-east-1")
        store._client = FakeSm()
        assert await store.delete("qontinui/staging/web/spend/t/c") is True
        assert deleted == [
            {
                "SecretId": "qontinui/staging/web/spend/t/c",
                "ForceDeleteWithoutRecovery": True,
            }
        ]


# ===========================================================================
# Phase 7 — the server pull
# ===========================================================================


class TestServerPull:
    async def test_pull_uses_the_normaliser_and_records_transport_pull(
        self, async_db_session, admin, provider, _clock_and_vault
    ) -> None:
        from app.models.overview import CostImportRun, SpendLineItem, Vendor
        from app.spend.collect import collect_vendor

        vendor_id = await _vendor(admin, "Vercel", "vercel_billing")
        body = json.loads((FIXTURES / "vercel_charges_documented.json").read_text())
        provider(lambda r: httpx.Response(200, text=body["jsonl"]))
        resp = await admin.put(
            f"{SPEND}/connectors/vercel_billing/credential",
            json={"credential": {"token": SENTINEL, "team_id": "team_exampleTeam123"}},
        )
        assert resp.status_code == 200, resp.text

        vendor = await async_db_session.get(Vendor, UUID(vendor_id))
        assert await collect_vendor(async_db_session, vendor, NOW) == "ok"
        runs = (
            (
                await async_db_session.execute(
                    select(CostImportRun).where(
                        CostImportRun.vendor_id == UUID(vendor_id)
                    )
                )
            )
            .scalars()
            .all()
        )
        assert [(r.transport, r.status, r.granularity) for r in runs] == [
            ("pull", "ok", "range")
        ]
        # First pull: 35 days through today.
        assert (runs[0].period_start, runs[0].period_end) == (
            date(2026, 8, 30),
            date(2026, 10, 3),
        )
        entries = (
            (
                await async_db_session.execute(
                    select(SpendLineItem).where(
                        SpendLineItem.vendor_id == UUID(vendor_id)
                    )
                )
            )
            .scalars()
            .all()
        )
        assert sum(e.amount_micros for e in entries) == 2_400_000

        # Inside the minimum interval: not pulled again.
        assert await collect_vendor(async_db_session, vendor, NOW) == "skipped:interval"

        summary = await _summary(admin, **{"from": "2026-10-01", "to": "2026-10-02"})
        v = summary["vendors"][0]
        assert v["status"] == "ok"
        assert v["credential_status"] == "linked"
        assert v["yesterday_micros"] == 400_000

    async def test_a_provider_refusal_is_a_failed_run_with_a_typed_reason(
        self, async_db_session, admin, provider, _clock_and_vault
    ) -> None:
        from app.models.overview import CostImportRun, Vendor
        from app.spend.collect import collect_vendor
        from app.spend.credentials import secret_name

        vendor_id = await _vendor(admin, "Cloudflare", "cloudflare_billing")
        _clock_and_vault.values[secret_name(TENANT_A, "cloudflare_billing")] = (
            json.dumps({"token": SENTINEL, "account_id": "acc1"})
        )
        provider(lambda r: httpx.Response(403, text=SENTINEL))
        vendor = await async_db_session.get(Vendor, UUID(vendor_id))
        assert await collect_vendor(async_db_session, vendor, NOW) == "failed:forbidden"
        run = await async_db_session.scalar(
            select(CostImportRun).where(CostImportRun.vendor_id == UUID(vendor_id))
        )
        assert run is not None
        assert (run.transport, run.status) == ("pull", "failed")
        assert run.error is not None and "forbidden" in run.error
        assert SENTINEL not in run.error
        summary = await _summary(admin)
        assert summary["vendors"][0]["status"] == "failed"

    async def test_an_unlinked_vendor_is_skipped_and_reads_not_linked(
        self, async_db_session, admin, provider
    ) -> None:
        from app.models.overview import Vendor
        from app.spend.collect import collect_vendor

        calls = provider(_github_ok)
        vendor_id = await _vendor(admin, "Vercel", "vercel_billing", "cloud")
        github_id = await _vendor(
            admin, "GitHub", "github_billing", "source_hosting", {"org": "o"}
        )
        vendor = await async_db_session.get(Vendor, UUID(vendor_id))
        assert (
            await collect_vendor(async_db_session, vendor, NOW) == "skipped:not_linked"
        )
        assert calls == []
        summary = await _summary(admin)
        by_id = {v["id"]: v for v in summary["vendors"]}
        assert by_id[vendor_id]["status"] == "not_linked"
        assert by_id[vendor_id]["month_to_date_micros"] is None
        # GitHub is pushed by the fleet importer with no credential: a GitHub
        # vendor with no run is still "never" (the Phase 1 acceptance).
        assert by_id[github_id]["status"] == "never"

    async def test_an_unreachable_vault_writes_no_failed_run(
        self, async_db_session, admin, provider
    ) -> None:
        from app.models.overview import CostImportRun, Vendor
        from app.spend import credentials
        from app.spend.collect import collect_vendor

        class DeniedStore(credentials.MemoryStore):
            async def get(self, name: str) -> str | None:
                raise credentials.StoreUnavailable("store_forbidden", "AccessDenied")

        credentials.set_store(DeniedStore())
        calls = provider(_github_ok)
        vendor_id = await _vendor(
            admin, "GitHub", "github_billing", "source_hosting", {"org": "o"}
        )
        vendor = await async_db_session.get(Vendor, UUID(vendor_id))
        outcome = await collect_vendor(async_db_session, vendor, NOW)
        assert outcome == "skipped:vault_store_forbidden"
        assert calls == []
        # The fleet importer's pushes must not be overruled by a vault outage.
        assert (
            await async_db_session.scalar(
                select(CostImportRun.id).where(
                    CostImportRun.vendor_id == UUID(vendor_id)
                )
            )
        ) is None
        status = await admin.get(f"{SPEND}/connectors/github_billing/credential")
        assert status.json()["status"] == "error:store_forbidden"

    async def test_collect_all_tenants_runs_every_due_vendor(
        self, async_db_session, admin, provider, _clock_and_vault, monkeypatch
    ) -> None:
        from contextlib import asynccontextmanager

        from app.spend import collect
        from app.spend.credentials import secret_name

        await _vendor(admin, "GitHub", "github_billing", "source_hosting", {"org": "o"})
        await _vendor(admin, "Vercel", "vercel_billing", "cloud")
        _clock_and_vault.values[secret_name(TENANT_A, "github_billing")] = json.dumps(
            {"token": SENTINEL, "org": "o"}
        )
        provider(_github_ok)

        @asynccontextmanager
        async def factory():
            yield async_db_session

        result = await collect.collect_all_tenants(
            session_factory=factory, now=NOW, evaluate=False
        )
        assert result["vendors"] == 2
        assert result["ok"] == 1
        assert result["skipped"] == 1

    async def test_a_tick_pulls_the_least_recently_pulled_first(
        self, async_db_session, admin, monkeypatch
    ) -> None:
        """Serial pulls under a task timeout: a tick that cannot finish must
        not starve the same (later-created) vendors every hour. The least
        recently pulled go first, and once the tick budget is spent the rest
        are deferred — they lead the next tick."""
        from contextlib import asynccontextmanager
        from datetime import timedelta

        from app.models.overview import CostImportRun
        from app.spend import collect

        github = await _vendor(
            admin, "GitHub", "github_billing", "source_hosting", {"org": "o"}
        )
        vercel = await _vendor(admin, "Vercel", "vercel_billing", "cloud")
        cloudflare = await _vendor(admin, "Cloudflare", "cloudflare_billing")
        # GitHub (created first) was pulled an hour ago, Cloudflare two hours
        # ago, Vercel never.
        for vendor_id, connector, age in (
            (github, "github_billing", 1),
            (cloudflare, "cloudflare_billing", 2),
        ):
            async_db_session.add(
                CostImportRun(
                    tenant_id=TENANT_A,
                    vendor_id=UUID(vendor_id),
                    connector=connector,
                    transport="pull",
                    granularity="range",
                    status="ok",
                    started_at=NOW - timedelta(hours=age),
                )
            )
        await async_db_session.commit()
        order: list[str] = []

        async def record(db, vendor, now):
            order.append(str(vendor.id))
            return "ok"

        monkeypatch.setattr(collect, "collect_vendor", record)

        @asynccontextmanager
        async def factory():
            yield async_db_session

        await collect.collect_all_tenants(
            session_factory=factory, now=NOW, evaluate=False
        )
        assert order == [vercel, cloudflare, github]

        # Out of budget after the first vendor: the rest are deferred, not lost.
        order.clear()
        monkeypatch.setattr(collect, "TICK_BUDGET_SECONDS", 0.0)
        result = await collect.collect_all_tenants(
            session_factory=factory, now=NOW, evaluate=False
        )
        assert order == [vercel]
        assert result["deferred"] == 2

    async def test_a_pull_still_running_at_the_deadline_is_a_failed_run(
        self, async_db_session, admin, monkeypatch
    ) -> None:
        """The budget stops NEW vendors; a pull already running is cut off at
        budget + margin (inside the task timeout) and recorded, instead of the
        scheduler cancelling the whole tick."""
        import asyncio
        from contextlib import asynccontextmanager

        from app.models.overview import CostImportRun
        from app.spend import collect

        vendor_id = await _vendor(
            admin, "GitHub", "github_billing", "source_hosting", {"org": "o"}
        )

        async def hang(db, vendor, now):
            await asyncio.sleep(30)
            return "ok"

        monkeypatch.setattr(collect, "collect_vendor", hang)
        monkeypatch.setattr(collect, "TICK_BUDGET_SECONDS", 0.0)
        monkeypatch.setattr(collect, "DEADLINE_MARGIN_SECONDS", 0.05)

        @asynccontextmanager
        async def factory():
            yield async_db_session

        result = await collect.collect_all_tenants(
            session_factory=factory, now=NOW, evaluate=False
        )
        assert result["failed"] == 1
        run = await async_db_session.scalar(
            select(CostImportRun).where(CostImportRun.vendor_id == UUID(vendor_id))
        )
        assert run is not None
        assert (run.transport, run.status) == ("pull", "failed")
        assert run.error is not None and "deadline" in run.error

    async def test_a_timeout_inside_the_pull_is_not_the_deadline(
        self, async_db_session, admin, monkeypatch
    ) -> None:
        """A driver command timeout raised by the pull itself, long before the
        tick deadline, is a collector error -- not a ``deadline`` run."""
        from contextlib import asynccontextmanager

        from app.models.overview import CostImportRun
        from app.spend import collect

        vendor_id = await _vendor(
            admin, "GitHub", "github_billing", "source_hosting", {"org": "o"}
        )

        async def query_timeout(db, vendor, now):
            raise TimeoutError("command timed out")

        monkeypatch.setattr(collect, "collect_vendor", query_timeout)

        @asynccontextmanager
        async def factory():
            yield async_db_session

        result = await collect.collect_all_tenants(
            session_factory=factory, now=NOW, evaluate=False
        )
        assert result["failed"] == 1
        run = await async_db_session.scalar(
            select(CostImportRun).where(CostImportRun.vendor_id == UUID(vendor_id))
        )
        assert run is None

    async def test_the_post_pull_evaluate_is_skipped_once_the_deadline_has_passed(
        self, async_db_session, admin, monkeypatch
    ) -> None:
        """A tick whose pulls finished ``ok`` evaluates the tenants it pulled —
        unless the tick deadline has passed by then, when the evaluate is left
        to the hourly job rather than run into the task timeout. The control
        run (same tick, no overrun) proves the evaluate is otherwise called."""
        import types
        from contextlib import asynccontextmanager

        from app.spend import collect
        from app.spend import evaluate as evaluate_module

        await _vendor(admin, "GitHub", "github_billing", "source_hosting", {"org": "o"})
        # A fake clock on the collector ONLY (the event loop keeps its own).
        clock = {"t": 1000.0}
        monkeypatch.setattr(
            collect, "time", types.SimpleNamespace(monotonic=lambda: clock["t"])
        )
        evaluated: list[UUID] = []

        async def record_evaluate(tenant_id: UUID) -> None:
            evaluated.append(tenant_id)

        monkeypatch.setattr(
            evaluate_module, "evaluate_and_deliver_tenant", record_evaluate
        )
        overrun = {"seconds": 0.0}

        async def ok_after(db, vendor, now):
            clock["t"] += overrun["seconds"]
            return "ok"

        monkeypatch.setattr(collect, "collect_vendor", ok_after)

        @asynccontextmanager
        async def factory():
            yield async_db_session

        result = await collect.collect_all_tenants(
            session_factory=factory, now=NOW, evaluate=True
        )
        assert result["ok"] == 1
        assert evaluated == [TENANT_A]

        evaluated.clear()
        overrun["seconds"] = (
            collect.TICK_BUDGET_SECONDS + collect.DEADLINE_MARGIN_SECONDS + 1.0
        )
        result = await collect.collect_all_tenants(
            session_factory=factory, now=NOW, evaluate=True
        )
        assert result["ok"] == 1  # the pull itself still counts
        assert evaluated == []

    @pytest.mark.parametrize("blocked_in", ["query", "flush"])
    async def test_a_pull_cancelled_in_a_real_statement_records_only_the_deadline(
        self, test_engine, monkeypatch, _clock_and_vault, blocked_in: str
    ) -> None:
        """The deadline cancels a pull while it is INSIDE a real Postgres
        statement: a running query (``pg_sleep``) or a flush blocked on a row
        lock another transaction holds. Real, separately committed sessions —
        as in production, where each vendor gets its own — so what the
        cut-off pull flushed is discarded, only the ``deadline`` run is
        stored, and the cancelled statement is not left running server-side."""
        import asyncio
        import dataclasses
        from contextlib import asynccontextmanager

        from sqlalchemy import delete
        from sqlalchemy.orm import sessionmaker

        from app.models.overview import CostImportRun, Vendor
        from app.spend import collect, credentials
        from app.spend.connectors import CONNECTORS, IngestQuery, Pull
        from app.spend.credentials import secret_name

        tenant = uuid4()
        # A token unique to this run, carried in each blocking statement as a
        # comment, so the server-side check below matches only OUR statements.
        marker = f"cutoff{uuid4().hex[:12]}"
        maker = sessionmaker(test_engine, class_=AsyncSession, expire_on_commit=False)

        @asynccontextmanager
        async def factory():
            async with maker() as db:
                yield db

        async def ours_on_server(db: AsyncSession, waiting_on_lock: bool) -> int:
            # pg_stat_activity is snapshotted once per transaction: clear the
            # snapshot or a polling session keeps reading its first answer.
            await db.execute(text("SELECT pg_stat_clear_snapshot()"))
            return int(
                await db.scalar(
                    text(
                        "SELECT count(*) FROM pg_stat_activity"
                        " WHERE datname = current_database()"
                        " AND pid <> pg_backend_pid()"
                        " AND state = 'active'"
                        " AND position(:m in query) > 0"
                        + (" AND wait_event_type = 'Lock'" if waiting_on_lock else "")
                    ),
                    {"m": marker},
                )
                or 0
            )

        vendor_id = None
        holder = None
        holder_tx = None
        try:
            async with factory() as db:
                vendor = Vendor(
                    tenant_id=tenant,
                    name="GitHub",
                    category="source_hosting",
                    connector="github_billing",
                    connector_config={"org": "o"},
                )
                db.add(vendor)
                await db.commit()
                vendor_id = vendor.id
            _clock_and_vault.values[secret_name(tenant, "github_billing")] = json.dumps(
                {"token": "t"}
            )

            async def one_pull(ctx):
                return [Pull(query=IngestQuery(2026, 10, 2), raw={})]

            monkeypatch.setitem(
                CONNECTORS,
                "github_billing",
                dataclasses.replace(CONNECTORS["github_billing"], fetch=one_pull),
            )
            seen_blocked: list[int] = []

            async def stuck_ingest(db, **kwargs):
                db.add(
                    CostImportRun(
                        tenant_id=tenant,
                        vendor_id=vendor_id,
                        connector="github_billing",
                        transport="pull",
                        granularity="range",
                        status="ok",
                        source=marker,
                        started_at=NOW,
                    )
                )
                await db.flush()
                if blocked_in == "query":
                    await db.execute(text(f"SELECT pg_sleep(30) /* {marker} */"))
                else:
                    # The holder inserted 'held' for this tenant and has not
                    # committed; uq_overview_vendors_name is unique on the
                    # trimmed, lower-cased name, so this INSERT waits on it.
                    await db.execute(
                        text(
                            f"INSERT INTO overview.vendors (tenant_id, name, category)"
                            f" VALUES (:t, 'held', 'other') /* {marker} */"
                        ),
                        {"t": tenant},
                    )
                raise AssertionError("the statement was expected to block")

            monkeypatch.setattr(collect, "ingest_payload", stuck_ingest)
            monkeypatch.setattr(collect, "TICK_BUDGET_SECONDS", 0.0)
            monkeypatch.setattr(collect, "DEADLINE_MARGIN_SECONDS", 1.5)

            holder = await test_engine.connect()
            holder_tx = await holder.begin()
            if blocked_in == "flush":
                await holder.execute(
                    text(
                        "INSERT INTO overview.vendors (tenant_id, name, category)"
                        " VALUES (:t, 'held', 'other')"
                    ),
                    {"t": tenant},
                )

                async def watch_the_wait() -> None:
                    # Proves the INSERT really waited on the holder's lock:
                    # polls until it is seen waiting or the tick returns.
                    async with factory() as probe:
                        while not tick_done.is_set():
                            seen_blocked.append(await ours_on_server(probe, True))
                            if seen_blocked[-1]:
                                return
                            await asyncio.sleep(0.05)

                watcher = asyncio.create_task(watch_the_wait())
            tick_done = asyncio.Event()
            try:
                result = await collect.collect_all_tenants(
                    session_factory=factory, now=NOW, evaluate=False
                )
            finally:
                tick_done.set()
            assert result["failed"] == 1
            if blocked_in == "flush":
                await watcher
                assert any(seen_blocked), seen_blocked
                # Checked BEFORE the holder lets go: a blocked INSERT that was
                # not cancelled would still be waiting here.
                async with factory() as db:
                    assert await ours_on_server(db, False) == 0
            await holder_tx.rollback()

            async with factory() as db:
                runs = (
                    await db.execute(
                        select(
                            CostImportRun.status,
                            CostImportRun.source,
                            CostImportRun.error,
                        ).where(CostImportRun.vendor_id == vendor_id)
                    )
                ).all()
                assert len(runs) == 1, runs
                status, source, error = runs[0]
                assert status == "failed" and source == collect.SOURCE
                assert error is not None and "deadline" in error

                # The cancelled statement is not still running on the server.
                lingering = -1
                for _ in range(20):
                    lingering = await ours_on_server(db, False)
                    if lingering == 0:
                        break
                    await asyncio.sleep(0.25)
                assert lingering == 0
        finally:
            if holder_tx is not None and holder_tx.is_active:
                await holder_tx.rollback()
            if holder is not None:
                await holder.close()
            async with factory() as db:
                await db.execute(
                    delete(CostImportRun).where(CostImportRun.tenant_id == tenant)
                )
                await db.execute(delete(Vendor).where(Vendor.tenant_id == tenant))
                await db.commit()
            if vendor_id is not None:
                collect._last_attempt.pop(vendor_id, None)
            for key in [k for k in credentials._cache if k[0] == tenant]:
                credentials._cache.pop(key, None)

    async def test_a_vendor_that_is_not_due_never_reads_the_vault(
        self, async_db_session, admin, provider
    ) -> None:
        from datetime import timedelta

        from app.models.overview import CostImportRun, Vendor
        from app.spend import credentials
        from app.spend.collect import collect_vendor

        reads: list[str] = []

        class CountingDeniedStore(credentials.MemoryStore):
            async def get(self, name: str) -> str | None:
                reads.append(name)
                raise credentials.StoreUnavailable("store_forbidden", "AccessDenied")

        credentials.set_store(CountingDeniedStore())
        vendor_id = await _vendor(
            admin, "GitHub", "github_billing", "source_hosting", {"org": "o"}
        )
        async_db_session.add(
            CostImportRun(
                tenant_id=TENANT_A,
                vendor_id=UUID(vendor_id),
                connector="github_billing",
                transport="pull",
                granularity="range",
                status="ok",
                started_at=NOW - timedelta(minutes=5),
            )
        )
        await async_db_session.commit()
        vendor = await async_db_session.get(Vendor, UUID(vendor_id))
        assert await collect_vendor(async_db_session, vendor, NOW) == (
            "skipped:interval"
        )
        assert reads == []

    async def test_spend_collect_is_scheduled_hourly_at_boot(self) -> None:
        from app.core.scheduler import SchedulerService, install_default_tasks

        service = SchedulerService()
        install_default_tasks(service)
        task = next(t for t in service._tasks.values() if t.name == "spend_collect")
        # :12 shares no tick with the */10, */15 and 5-59/10 sweeps, and runs
        # before the :22 evaluate.
        assert task.cron == "12 * * * *"
        assert task.run_at_boot is True


# ===========================================================================
# Phase 8 — AWS Cost Explorer: the tenant pin and the day-2 completeness
# ===========================================================================


async def _age_pull_runs(db: AsyncSession, vendor_id: str, by: Any) -> None:
    """Move a vendor's pull runs back in time, so the next pull is due at the
    same clock (the fake Cost Explorer answers fixed days)."""
    from app.models.overview import CostImportRun
    from app.spend import collect

    for run in (
        await db.execute(
            select(CostImportRun).where(CostImportRun.vendor_id == UUID(vendor_id))
        )
    ).scalars():
        run.started_at = run.started_at - by
        if run.finished_at is not None:
            run.finished_at = run.finished_at - by
    collect._last_attempt.pop(UUID(vendor_id), None)
    await db.commit()


class TestAwsTenantPin:
    @pytest.fixture(autouse=True)
    def _pin(self, monkeypatch: pytest.MonkeyPatch):
        from app.core.config import settings

        monkeypatch.setattr(settings, "SPEND_AWS_TASK_ROLE_TENANT_ID", str(TENANT_A))

    @pytest.fixture()
    def ce(self, monkeypatch: pytest.MonkeyPatch):
        from app.spend.connectors import aws_cost_explorer as aws

        seen: list[tuple[str, date, date]] = []
        raw = json.loads((FIXTURES / "aws_ce_range_documented.json").read_text())

        def fake_read(credential, arm, start, end_exclusive):
            seen.append((arm, start, end_exclusive))
            return {
                "account_id": raw["account_id"],
                "ResultsByTime": raw["ResultsByTime"],
            }

        monkeypatch.setattr(aws, "_read", fake_read)
        monkeypatch.setattr(aws, "BACKFILL_DAYS", 3)  # the fixture's three days
        return seen

    async def test_the_pinned_tenant_is_read_with_the_task_role(
        self, async_db_session, admin, ce
    ) -> None:
        from app.models.overview import CostImportRun, Vendor
        from app.spend.collect import collect_vendor

        status = await admin.get(f"{SPEND}/connectors/aws_cost_explorer/credential")
        assert status.json() == {
            "connector": "aws_cost_explorer",
            "status": "linked",
            "arm": "task_role",
        }
        vendor_id = await _vendor(admin, "AWS", "aws_cost_explorer")
        vendor = await async_db_session.get(Vendor, UUID(vendor_id))
        assert await collect_vendor(async_db_session, vendor, NOW) == "ok"
        assert ce == [("task_role", date(2026, 9, 30), date(2026, 10, 3))]
        run = await async_db_session.scalar(
            select(CostImportRun).where(CostImportRun.vendor_id == UUID(vendor_id))
        )
        assert run is not None and run.transport == "pull"
        # Twice a day at most.
        later = datetime(2026, 10, 3, 23, 0, tzinfo=UTC)
        assert (
            await collect_vendor(async_db_session, vendor, later) == "skipped:interval"
        )

        summary = await _summary(admin, **{"from": "2026-09-30", "to": "2026-10-02"})
        v = summary["vendors"][0]
        # The run finished 10-03 12:00: Cost Explorer's lag is 48 h, so a day
        # is complete only once a run finished 48 h after it ENDED — 09-30
        # (ended 10-01 00:00) is the newest complete day; 10-01 and 10-02 are
        # fetched, not complete.
        assert v["newest_complete_day"] == "2026-09-30"
        assert v["status"] == "ok"
        assert v["yesterday_micros"] == 0  # 10-02 was stated, with no service
        assert v["expected_lag_hours"] == 48

    async def test_a_vault_outage_repeats_a_task_role_read(
        self, async_db_session, admin, ce, _clock_and_vault
    ) -> None:
        """The task-role arm needs nothing from the vault, so a vendor whose
        last ok pull used it is read through a vault outage."""
        from datetime import timedelta

        from app.models.overview import CostImportRun, Vendor
        from app.spend import credentials
        from app.spend.collect import collect_vendor

        vendor_id = await _vendor(admin, "AWS", "aws_cost_explorer")
        vendor = await async_db_session.get(Vendor, UUID(vendor_id))
        assert await collect_vendor(async_db_session, vendor, NOW) == "ok"

        class DeniedStore(credentials.MemoryStore):
            async def get(self, name: str) -> str | None:
                raise credentials.StoreUnavailable("store_forbidden", "AccessDenied")

        credentials.set_store(DeniedStore())
        await _age_pull_runs(async_db_session, vendor_id, timedelta(hours=13))
        assert await collect_vendor(async_db_session, vendor, NOW) == "ok"
        assert [arm for arm, _start, _end in ce] == ["task_role", "task_role"]
        sources = set(
            (
                await async_db_session.execute(
                    select(CostImportRun.source).where(
                        CostImportRun.vendor_id == UUID(vendor_id)
                    )
                )
            ).scalars()
        )
        assert sources == {"pull:server:task_role"}

    async def test_a_vault_outage_never_swaps_a_linked_role_for_the_task_role(
        self, async_db_session, admin, ce, _clock_and_vault
    ) -> None:
        """The pinned tenant linked its OWN cross-account role. With the vault
        down, reading the hosting account's bill instead would store its
        spend beside the linked account's — so the pull is skipped."""
        from datetime import timedelta

        from app.models.overview import CostImportRun, SpendLineItem, Vendor
        from app.spend import credentials
        from app.spend.collect import collect_vendor
        from app.spend.credentials import secret_name

        _clock_and_vault.values[secret_name(TENANT_A, "aws_cost_explorer")] = (
            json.dumps(
                {"role_arn": "arn:aws:iam::210987654321:role/r", "external_id": "x"}
            )
        )
        vendor_id = await _vendor(admin, "AWS", "aws_cost_explorer")
        vendor = await async_db_session.get(Vendor, UUID(vendor_id))
        assert await collect_vendor(async_db_session, vendor, NOW) == "ok"
        assert [arm for arm, _start, _end in ce] == ["secret"]

        async def count(model: Any) -> int:
            return len(
                (
                    await async_db_session.execute(
                        select(model.id).where(model.vendor_id == UUID(vendor_id))
                    )
                ).all()
            )

        runs, items = await count(CostImportRun), await count(SpendLineItem)

        class DeniedStore(credentials.MemoryStore):
            async def get(self, name: str) -> str | None:
                raise credentials.StoreUnavailable("store_forbidden", "AccessDenied")

        credentials.set_store(DeniedStore())
        await _age_pull_runs(async_db_session, vendor_id, timedelta(hours=13))
        assert await collect_vendor(async_db_session, vendor, NOW) == (
            "skipped:vault_store_forbidden"
        )
        assert [arm for arm, _start, _end in ce] == ["secret"]  # no second read
        assert (await count(CostImportRun), await count(SpendLineItem)) == (
            runs,
            items,
        )

    @pytest.mark.parametrize(
        "change", ["linked", "linked_while_a_pull_ran", "linked_then_unlinked"]
    )
    async def test_the_arm_recorded_at_link_time_decides_a_vault_outage(
        self, async_db_session, admin, ce, _clock_and_vault, change: str
    ) -> None:
        """The pinned tenant was read with the task role, then changed its
        credential. Before a linked role's first pull the newest ok run still
        says ``task_role``, so only the arm recorded at LINK time tells the
        collector the vault is now the only honest answer:

        * ``linked`` — a vault outage skips; the hosting account is not read.
        * ``linked_while_a_pull_ran`` — the link row is OLDER than the newest
          task-role run (a pull that resolved its arm before the link and
          stamped its run after it). Still skips: the newest credential change
          decides, not a comparison of the two times.
        * ``linked_then_unlinked`` — the role is gone again, so the task role
          is the tenant's arm once more and the outage reads with it."""
        from datetime import timedelta

        from sqlalchemy import update

        from app.models.overview import ChangeLog, CostImportRun, Vendor
        from app.spend import credentials
        from app.spend.collect import collect_vendor

        vendor_id = await _vendor(admin, "AWS", "aws_cost_explorer")
        vendor = await async_db_session.get(Vendor, UUID(vendor_id))
        assert await collect_vendor(async_db_session, vendor, NOW) == "ok"
        assert [arm for arm, _start, _end in ce] == ["task_role"]

        linked = await admin.put(
            f"{SPEND}/connectors/aws_cost_explorer/credential",
            json={
                "credential": {
                    "role_arn": "arn:aws:iam::210987654321:role/qontinui-spend-r"
                }
            },
        )
        assert linked.status_code == 200, linked.text
        assert linked.json()["arm"] == "secret"
        if change == "linked_then_unlinked":
            gone = await admin.delete(
                f"{SPEND}/connectors/aws_cost_explorer/credential"
            )
            assert gone.status_code == 200, gone.text
            # Two back-to-back wall-clock stamps may tie; make the order the
            # one that happened, so the case cannot flake on the tie-break.
            await async_db_session.execute(
                update(ChangeLog)
                .where(
                    ChangeLog.tenant_id == TENANT_A,
                    ChangeLog.resource == credentials.CHANGE_LOG_RESOURCE,
                    ChangeLog.action == "delete",
                )
                .values(
                    created_at=select(func.max(ChangeLog.created_at))
                    .where(
                        ChangeLog.tenant_id == TENANT_A,
                        ChangeLog.resource == credentials.CHANGE_LOG_RESOURCE,
                        ChangeLog.action != "delete",
                    )
                    .scalar_subquery()
                    + timedelta(seconds=1)
                )
            )
        recorded = (
            await async_db_session.execute(
                select(ChangeLog.action, ChangeLog.after).where(
                    ChangeLog.tenant_id == TENANT_A,
                    ChangeLog.resource == credentials.CHANGE_LOG_RESOURCE,
                    ChangeLog.record_id == "aws_cost_explorer",
                )
            )
        ).all()
        assert {(action, (after or {}).get("arm")) for action, after in recorded} >= {
            ("update", "secret")
        }
        reads_before = len(ce)
        runs_before = await async_db_session.scalar(
            select(func.count(CostImportRun.id)).where(
                CostImportRun.vendor_id == UUID(vendor_id)
            )
        )

        class DeniedStore(credentials.MemoryStore):
            async def get(self, name: str) -> str | None:
                raise credentials.StoreUnavailable("store_forbidden", "AccessDenied")

        credentials.set_store(DeniedStore())
        await _age_pull_runs(async_db_session, vendor_id, timedelta(hours=13))
        if change == "linked_while_a_pull_ran":
            newest_run = await async_db_session.scalar(
                select(func.max(CostImportRun.started_at)).where(
                    CostImportRun.vendor_id == UUID(vendor_id)
                )
            )
            await async_db_session.execute(
                update(ChangeLog)
                .where(
                    ChangeLog.tenant_id == TENANT_A,
                    ChangeLog.resource == credentials.CHANGE_LOG_RESOURCE,
                )
                .values(created_at=newest_run - timedelta(minutes=1))
            )
        outcome = await collect_vendor(async_db_session, vendor, NOW)
        sources = (
            (
                await async_db_session.execute(
                    select(CostImportRun.source).where(
                        CostImportRun.vendor_id == UUID(vendor_id)
                    )
                )
            )
            .scalars()
            .all()
        )
        if change == "linked_then_unlinked":
            assert outcome == "ok"
            assert ce[-1][0] == "task_role" and len(ce) > reads_before
            assert len(sources) > runs_before
        else:
            assert outcome == "skipped:vault_store_forbidden"
            assert len(ce) == reads_before  # the hosting account was not read
            assert len(sources) == runs_before
        assert set(sources) == {"pull:server:task_role"}

    async def test_a_link_whose_record_fails_takes_the_secret_back_out(
        self, admin, ce, monkeypatch, _clock_and_vault
    ) -> None:
        """The collector trusts the link-time record, so a stored secret with
        no record must not survive: when recording the link fails after the
        vault put, the route removes the secret again and answers 500."""
        from app.overview import change_log as change_log_module
        from app.spend.credentials import secret_name

        async def broken_record(*args: Any, **kwargs: Any) -> None:
            raise RuntimeError("change log unavailable")

        monkeypatch.setattr(change_log_module, "record", broken_record)
        resp = await admin.put(
            f"{SPEND}/connectors/aws_cost_explorer/credential",
            json={
                "credential": {
                    "role_arn": "arn:aws:iam::210987654321:role/qontinui-spend-r"
                }
            },
        )
        assert resp.status_code == 500
        assert resp.json() == {
            "error": "credential_link_failed",
            "reason": "RuntimeError",
        }
        assert secret_name(TENANT_A, "aws_cost_explorer") not in _clock_and_vault.values
        assert "210987654321" not in resp.text

    async def test_a_database_down_before_the_put_stores_nothing(
        self, admin, ce, monkeypatch, _clock_and_vault
    ) -> None:
        """The relink decision reads the database BEFORE the vault put, so a
        database that cannot answer fails the link with nothing stored."""
        from app.spend import router as spend_router
        from app.spend.credentials import secret_name

        async def db_down(*args: Any, **kwargs: Any) -> bool:
            raise ConnectionError("database unavailable")

        monkeypatch.setattr(spend_router, "secret_arm_recorded", db_down)
        reads = len(ce)
        try:
            resp = await admin.put(
                f"{SPEND}/connectors/aws_cost_explorer/credential",
                json={
                    "credential": {
                        "role_arn": "arn:aws:iam::210987654321:role/qontinui-spend-r"
                    }
                },
            )
            assert resp.status_code == 500
        except ConnectionError:
            pass  # the in-process transport re-raises an unhandled error
        assert secret_name(TENANT_A, "aws_cost_explorer") not in _clock_and_vault.values
        assert len(ce) == reads  # not even validated

    async def test_a_failed_relink_record_keeps_the_new_role_stored(
        self, admin, ce, monkeypatch, _clock_and_vault
    ) -> None:
        """A RELINK whose record fails is not undone: the newest row already
        records the tenant's own role, and deleting the validated new value
        would leave a ``secret`` record over an empty vault."""
        from app.overview import change_log as change_log_module
        from app.spend.credentials import secret_name

        role = "arn:aws:iam::210987654321:role/qontinui-spend-{}"
        first = await admin.put(
            f"{SPEND}/connectors/aws_cost_explorer/credential",
            json={"credential": {"role_arn": role.format("a")}},
        )
        assert first.status_code == 200, first.text

        async def broken_record(*args: Any, **kwargs: Any) -> None:
            raise RuntimeError("change log unavailable")

        monkeypatch.setattr(change_log_module, "record", broken_record)
        resp = await admin.put(
            f"{SPEND}/connectors/aws_cost_explorer/credential",
            json={"credential": {"role_arn": role.format("b")}},
        )
        assert resp.status_code == 500
        stored = json.loads(
            _clock_and_vault.values[secret_name(TENANT_A, "aws_cost_explorer")]
        )
        assert stored["role_arn"] == role.format("b")

    async def test_a_secret_record_over_an_empty_vault_never_reads_the_task_role(
        self, async_db_session, admin, ce, _clock_and_vault
    ) -> None:
        """The vault is UP but holds no secret, while the tenant's newest
        recorded choice is its own role (a secret lost or removed outside the
        app). ``resolve`` answers the task role for the pinned tenant; the
        collector must refuse it rather than read the hosting account."""
        from datetime import timedelta

        from app.models.overview import CostImportRun, Vendor
        from app.spend.collect import collect_vendor
        from app.spend.credentials import secret_name

        vendor_id = await _vendor(admin, "AWS", "aws_cost_explorer")
        vendor = await async_db_session.get(Vendor, UUID(vendor_id))
        assert await collect_vendor(async_db_session, vendor, NOW) == "ok"
        linked = await admin.put(
            f"{SPEND}/connectors/aws_cost_explorer/credential",
            json={
                "credential": {
                    "role_arn": "arn:aws:iam::210987654321:role/qontinui-spend-r"
                }
            },
        )
        assert linked.status_code == 200, linked.text
        del _clock_and_vault.values[secret_name(TENANT_A, "aws_cost_explorer")]
        reads_before = len(ce)

        async def run_count() -> int:
            return int(
                await async_db_session.scalar(
                    select(func.count(CostImportRun.id)).where(
                        CostImportRun.vendor_id == UUID(vendor_id)
                    )
                )
                or 0
            )

        runs_before = await run_count()
        await _age_pull_runs(async_db_session, vendor_id, timedelta(hours=13))
        assert await collect_vendor(async_db_session, vendor, NOW) == (
            "skipped:linked_secret_missing"
        )
        assert len(ce) == reads_before
        assert await run_count() == runs_before

        # The way out: unlinking records the change even though the vault had
        # nothing left to remove, and the task role serves again.
        gone = await admin.delete(f"{SPEND}/connectors/aws_cost_explorer/credential")
        assert gone.status_code == 200, gone.text
        await _age_pull_runs(async_db_session, vendor_id, timedelta(hours=13))
        assert await collect_vendor(async_db_session, vendor, NOW) == "ok"
        assert ce[-1][0] == "task_role" and len(ce) > reads_before

    async def test_a_vault_outage_before_any_pull_reads_nothing(
        self, async_db_session, admin, ce
    ) -> None:
        from app.models.overview import Vendor
        from app.spend import credentials
        from app.spend.collect import collect_vendor

        class DeniedStore(credentials.MemoryStore):
            async def get(self, name: str) -> str | None:
                raise credentials.StoreUnavailable("store_forbidden", "AccessDenied")

        credentials.set_store(DeniedStore())
        vendor_id = await _vendor(admin, "AWS", "aws_cost_explorer")
        vendor = await async_db_session.get(Vendor, UUID(vendor_id))
        assert await collect_vendor(async_db_session, vendor, NOW) == (
            "skipped:vault_store_forbidden"
        )
        assert ce == []

    async def test_another_tenant_is_refused_on_the_task_role_arm(
        self, async_db_session, admin_b, ce
    ) -> None:
        from app.models.overview import Vendor
        from app.spend import credentials
        from app.spend.collect import collect_vendor

        assert credentials.task_role_serves(TENANT_A, "aws_cost_explorer")
        assert not credentials.task_role_serves(TENANT_B, "aws_cost_explorer")
        assert await credentials.resolve(TENANT_B, "aws_cost_explorer") is None
        status = await admin_b.get(f"{SPEND}/connectors/aws_cost_explorer/credential")
        assert status.json()["status"] == "not_linked"

        vendor_id = await _vendor(admin_b, "AWS", "aws_cost_explorer")
        vendor = await async_db_session.get(Vendor, UUID(vendor_id))
        assert (
            await collect_vendor(async_db_session, vendor, NOW) == "skipped:not_linked"
        )
        assert ce == []  # the hosting account's bill was never read for B
        summary = await _summary(admin_b)
        assert summary["vendors"][0]["status"] == "not_linked"

    async def test_a_linked_role_serves_another_tenant(
        self, async_db_session, admin_b, ce, _clock_and_vault
    ) -> None:
        from app.models.overview import Vendor
        from app.spend.collect import collect_vendor
        from app.spend.credentials import secret_name

        _clock_and_vault.values[secret_name(TENANT_B, "aws_cost_explorer")] = (
            json.dumps(
                {"role_arn": "arn:aws:iam::210987654321:role/r", "external_id": "x"}
            )
        )
        vendor_id = await _vendor(admin_b, "AWS", "aws_cost_explorer")
        vendor = await async_db_session.get(Vendor, UUID(vendor_id))
        assert await collect_vendor(async_db_session, vendor, NOW) == "ok"
        assert ce[0][0] == "secret"

    async def test_unset_pin_disables_the_arm(self, monkeypatch) -> None:
        from app.core.config import settings
        from app.spend import credentials

        monkeypatch.setattr(settings, "SPEND_AWS_TASK_ROLE_TENANT_ID", None)
        assert not credentials.task_role_serves(TENANT_A, "aws_cost_explorer")
        assert (await credentials.status(TENANT_A, "aws_cost_explorer")).status == (
            "not_linked"
        )


# ===========================================================================
# Phase 9 — the no-money connectors' effects
# ===========================================================================


async def _ingest_raw(
    db: AsyncSession, vendor_id: str, connector: str, raw: Any
) -> Any:
    from app.models.overview import Vendor
    from app.spend.connectors import IngestQuery
    from app.spend.ingest import ingest_payload

    vendor = await db.get(Vendor, UUID(vendor_id))
    result = await ingest_payload(
        db,
        tenant_id=TENANT_A,
        vendor=vendor,
        connector=connector,
        query=IngestQuery(2026, 10, 3),
        raw=raw,
        source="test",
        transport="pull",
    )
    await db.commit()
    return result


async def _schedule(client: httpx.AsyncClient, **body: Any) -> dict[str, Any]:
    """A recurring cost on the Costs page (main's ledger), never through spend."""
    resp = await client.post(f"{API}/recurring-costs", json=body)
    assert resp.status_code == 201, resp.text
    return dict(resp.json()["item"])


async def _ledger_writes_by_connectors(db: AsyncSession) -> list[Any]:
    from app.models.overview import ChangeLog

    return list(
        (
            await db.execute(
                select(ChangeLog.id).where(
                    ChangeLog.resource.in_(("recurring_costs", "cost_entries")),
                    ChangeLog.source == "import",
                )
            )
        ).scalars()
    )


class TestNoMoneyConnectors:
    async def test_workspace_seats_warn_and_never_write_money(
        self, async_db_session, admin
    ) -> None:
        from app.models.overview import RecurringCost, SpendLineItem

        vendor_id = await _vendor(
            admin, "Google Workspace", "google_workspace_seats", "saas"
        )
        schedule = await _schedule(
            admin,
            name="Workspace Business Starter",
            vendor="Google Workspace",
            cadence="monthly",
            amount_kind="fixed",
            amount_micros=21_600_000,
            currency="USD",
            start_date="2026-09-01",
            notes="3 seats, invoice 2026-09",
        )
        raw = json.loads(
            (
                FIXTURES / "google_workspace_license_assignments_documented.json"
            ).read_text()
        )
        result = await _ingest_raw(
            async_db_session, vendor_id, "google_workspace_seats", raw
        )
        assert result.status == "ok"
        assert (
            await async_db_session.scalar(
                select(SpendLineItem.id).where(
                    SpendLineItem.vendor_id == UUID(vendor_id)
                )
            )
        ) is None
        # The ledger is read, never written.
        cost = await async_db_session.get(RecurringCost, UUID(schedule["id"]))
        await async_db_session.refresh(cost)
        assert cost.version == 1 and cost.amount_micros == 21_600_000
        assert await _ledger_writes_by_connectors(async_db_session) == []

        summary = await _summary(admin, **{"from": "2026-10-01", "to": "2026-10-03"})
        v = summary["vendors"][0]
        assert v["status"] == "manual"  # the money is the Costs-ledger schedule
        assert v["connector_status"] == "ok"
        assert any("Seats changed" in w and "4 assigned" in w for w in v["warnings"])
        assert v["month_to_date_micros"] == 21_600_000  # a fixed period, known

    async def test_workspace_with_no_schedule_says_so(
        self, async_db_session, admin
    ) -> None:
        vendor_id = await _vendor(
            admin, "Google Workspace", "google_workspace_seats", "saas"
        )
        raw = json.loads(
            (
                FIXTURES / "google_workspace_license_assignments_documented.json"
            ).read_text()
        )
        await _ingest_raw(async_db_session, vendor_id, "google_workspace_seats", raw)
        v = (await _summary(admin))["vendors"][0]
        # No money is known for it: never a $0.
        assert v["status"] == "not_linked"
        assert v["month_to_date_micros"] is None
        assert v["connector_status"] == "ok"
        assert any("no recurring cost names" in w for w in v["warnings"])

    async def test_namecheap_compares_expiries_with_the_ledger_and_warns(
        self, async_db_session, admin
    ) -> None:
        from app.models.overview import RecurringCost

        vendor_id = await _vendor(admin, "Namecheap", "namecheap_domains", "saas")
        io = await _schedule(
            admin,
            name="EXAMPLE.io",
            vendor="namecheap",  # attribution ignores case
            cadence="annual",
            amount_kind="fixed",
            amount_micros=35_980_000,
            currency="USD",
            start_date="2024-11-02",
        )
        dev = await _schedule(
            admin,
            name="example.dev",
            vendor="Namecheap",
            cadence="annual",
            amount_kind="fixed",
            amount_micros=14_980_000,
            currency="USD",
            start_date="2025-06-20",
        )
        xml = (FIXTURES / "namecheap_domains_getlist_documented.xml").read_text()
        result = await _ingest_raw(
            async_db_session, vendor_id, "namecheap_domains", {"xml": xml}
        )
        assert result.status == "ok"
        # Nothing in the ledger moved: the schedule is the operator's.
        for item in (io, dev):
            cost = await async_db_session.get(RecurringCost, UUID(item["id"]))
            await async_db_session.refresh(cost)
            assert cost.version == 1
        assert await _ledger_writes_by_connectors(async_db_session) == []

        renewals = await admin.get(f"{SPEND}/renewals", params={"days": 60})
        row = next(r for r in renewals.json()["renewals"] if r["id"] == io["id"])
        assert row["renews_on"] == "2026-11-02"
        assert row["auto_renew"] is False  # Namecheap's AutoRenew, from the read

        summary = await _summary(admin)
        warnings = summary["vendors"][0]["warnings"]
        assert any("example.io" in w and "AutoRenew is OFF" in w for w in warnings)
        assert any(
            "example.com" in w and "no annual recurring cost" in w for w in warnings
        )
        # example.dev expires 2026-10-20; its schedule next falls due 2027-06-20.
        assert any(
            "example.dev" in w and "2027-06-20" in w and "move its start date" in w
            for w in warnings
        )
        # example.io's schedule falls due on its expiry: nothing to say.
        assert not any("example.io" in w and "move" in w for w in warnings)


# ===========================================================================
# Review round: escape paths, issued ExternalId, duplicates, push vs pull
# ===========================================================================


class TestReviewRound:
    async def test_a_crashing_validate_is_422_and_value_free(
        self, admin, monkeypatch, _clock_and_vault, caplog
    ) -> None:
        from app.spend.connectors import CONNECTORS

        async def boom(credential, config):
            raise RuntimeError(f"leaky {credential['token']}")

        object.__setattr__(CONNECTORS["vercel_billing"], "validate", boom)
        try:
            resp = await admin.put(
                f"{SPEND}/connectors/vercel_billing/credential",
                json={"credential": {"token": SENTINEL, "team_id": "t"}},
            )
        finally:
            from app.spend.connectors import vercel_billing

            object.__setattr__(
                CONNECTORS["vercel_billing"], "validate", vercel_billing.validate
            )
        assert resp.status_code == 422
        assert resp.json()["reason"] == "provider_error"
        assert SENTINEL not in resp.text
        assert SENTINEL not in caplog.text
        assert _clock_and_vault.values == {}

    async def test_a_non_ascii_character_is_refused_by_field_name(
        self, admin, provider, _clock_and_vault
    ) -> None:
        calls = provider(_github_ok)
        resp = await admin.put(
            f"{SPEND}/connectors/github_billing/credential",
            json={"credential": {"token": SENTINEL + "​", "org": "o"}},
        )
        assert resp.status_code == 422
        assert "token" in resp.json()["message"]
        assert SENTINEL not in resp.text
        assert calls == []

    async def test_aws_link_stores_the_issued_external_id(
        self, admin, monkeypatch, _clock_and_vault
    ) -> None:
        from app.spend.connectors import aws_cost_explorer as aws
        from app.spend.credentials import secret_name

        seen: list[dict[str, Any]] = []
        monkeypatch.setattr(
            aws, "_read", lambda c, arm, s, e: seen.append(dict(c)) or {}
        )
        listing = await admin.get(f"{SPEND}/connectors")
        issued = next(
            c for c in listing.json()["connectors"] if c["key"] == "aws_cost_explorer"
        )["issued"]
        assert issued == {"external_id": aws.external_id_for(TENANT_A)}
        chosen = await admin.put(
            f"{SPEND}/connectors/aws_cost_explorer/credential",
            json={
                "credential": {
                    "role_arn": "arn:aws:iam::210987654321:role/qontinui-spend-r",
                    "external_id": "i-choose-this",
                }
            },
        )
        assert chosen.status_code == 422  # not a field the tenant may send
        resp = await admin.put(
            f"{SPEND}/connectors/aws_cost_explorer/credential",
            json={
                "credential": {
                    "role_arn": "arn:aws:iam::210987654321:role/qontinui-spend-r"
                }
            },
        )
        assert resp.status_code == 200, resp.text
        assert seen[-1]["external_id"] == issued["external_id"]
        stored = json.loads(
            _clock_and_vault.values[secret_name(TENANT_A, "aws_cost_explorer")]
        )
        assert stored["external_id"] == issued["external_id"]

    async def test_only_the_oldest_vendor_per_connector_is_pulled(
        self, async_db_session, admin, provider, _clock_and_vault
    ) -> None:
        from contextlib import asynccontextmanager

        from app.models.overview import CostImportRun
        from app.spend import collect
        from app.spend.credentials import secret_name

        first = await _vendor(
            admin, "GitHub", "github_billing", "source_hosting", {"org": "o"}
        )
        second = await _vendor(
            admin, "GitHub again", "github_billing", "source_hosting", {"org": "o"}
        )
        _clock_and_vault.values[secret_name(TENANT_A, "github_billing")] = json.dumps(
            {"token": SENTINEL, "org": "o"}
        )
        provider(_github_ok)

        @asynccontextmanager
        async def factory():
            yield async_db_session

        result = await collect.collect_all_tenants(
            session_factory=factory, now=NOW, evaluate=False
        )
        assert result["ok"] == 1 and result["skipped"] == 1
        pulled = set(
            (await async_db_session.execute(select(CostImportRun.vendor_id))).scalars()
        )
        assert pulled == {UUID(first)}
        assert UUID(second) not in pulled

    async def test_a_pushed_namecheap_payload_changes_no_recurring_cost(
        self, async_db_session, admin
    ) -> None:
        """A connector reads the ledger and never writes it — whichever
        transport brought the payload (an import token may not edit costs)."""
        from app.models.overview import CostImportRun, RecurringCost, Vendor
        from app.spend.connectors import IngestQuery
        from app.spend.ingest import ingest_payload

        vendor_id = await _vendor(admin, "Namecheap", "namecheap_domains", "saas")
        item = await _schedule(
            admin,
            name="example.io",
            vendor="Namecheap",
            cadence="annual",
            amount_kind="fixed",
            amount_micros=1,
            currency="USD",
            start_date="2025-01-01",
        )
        xml = (FIXTURES / "namecheap_domains_getlist_documented.xml").read_text()
        vendor = await async_db_session.get(Vendor, UUID(vendor_id))
        result = await ingest_payload(
            async_db_session,
            tenant_id=TENANT_A,
            vendor=vendor,
            connector="namecheap_domains",
            query=IngestQuery(2026, 10, 3),
            raw={"xml": xml},
            source="import_token:x",
            transport="push",
        )
        await async_db_session.commit()
        assert result.status == "ok"
        cost = await async_db_session.get(RecurringCost, UUID(item["id"]))
        await async_db_session.refresh(cost)
        assert cost.version == 1
        assert str(cost.start_date) == "2025-01-01"
        assert await _ledger_writes_by_connectors(async_db_session) == []
        run = await async_db_session.get(CostImportRun, result.run_id)
        assert any(
            "example.io" in n and "move its start date" in n for n in run.notices
        )
        domains = {d["name"]: d for d in run.facts["domains"]}
        assert domains["example.io"]["auto_renew"] is False


# ===========================================================================
# Plan 2026-12-08-spend-vault-caches-absence-and-externalid-is-admin-only
# Phase 1 — an absence is cached for 60 s; the collector and link read fresh
# ===========================================================================


class _Clock:
    """A controllable clock for ``credentials._monotonic`` (the module seam —
    never ``time.monotonic`` itself, which asyncio reads too)."""

    def __init__(self) -> None:
        self.now = 1_000.0

    def __call__(self) -> float:
        return self.now


class TestAbsenceCache:
    GITHUB = f"qontinui/development/web/spend/{TENANT_A}/github_billing"

    @pytest.fixture()
    def vault(self):
        """A MemoryStore that counts ``get`` and can be made to deny."""
        from app.spend import credentials

        class CountingStore(credentials.MemoryStore):
            def __init__(self) -> None:
                super().__init__()
                self.gets: list[str] = []
                self.deny = False

            async def get(self, name: str) -> str | None:
                self.gets.append(name)
                if self.deny:
                    raise credentials.StoreUnavailable(
                        "store_forbidden", "AccessDenied"
                    )
                return await super().get(name)

        store = CountingStore()
        credentials.set_store(store)
        return store

    @pytest.fixture()
    def clock(self, monkeypatch: pytest.MonkeyPatch) -> _Clock:
        from app.spend import credentials

        c = _Clock()
        monkeypatch.setattr(credentials, "_monotonic", c)
        return c

    async def test_1_two_status_reads_of_an_unlinked_connector_read_once(
        self, vault
    ) -> None:
        from app.spend import credentials

        first = await credentials.status(TENANT_A, "github_billing")
        second = await credentials.status(TENANT_A, "github_billing")
        assert first.status == second.status == "not_linked"
        assert vault.gets == [self.GITHUB]

    async def test_2_two_summary_reads_read_an_unlinked_connector_once(
        self, admin, vault
    ) -> None:
        await _vendor(admin, "GitHub", "github_billing", "source_hosting", {"org": "o"})
        for _ in range(2):
            summary = await _summary(admin)
            assert summary["vendors"][0]["credential_status"] == "not_linked"
        assert vault.gets.count(self.GITHUB) == 1

    async def test_3_a_link_after_a_cached_absence_reads_linked_at_once(
        self, async_db_session, admin, provider, vault
    ) -> None:
        from app.spend import credentials

        provider(_github_ok)
        assert (await credentials.status(TENANT_A, "github_billing")).status == (
            "not_linked"
        )
        assert vault.gets == [self.GITHUB]
        resp = await admin.put(
            f"{SPEND}/connectors/github_billing/credential",
            json={"credential": {"token": SENTINEL, "org": "o"}},
        )
        assert resp.status_code == 200, resp.text
        # The link route's own ``before`` read is fresh: exactly one more get.
        assert vault.gets == [self.GITHUB, self.GITHUB]
        after = await credentials.status(TENANT_A, "github_billing")
        assert (after.status, after.arm) == ("linked", "secret")
        assert vault.gets == [self.GITHUB, self.GITHUB]
        action = (
            await async_db_session.execute(
                text(
                    "SELECT action FROM overview.change_log "
                    "WHERE resource = 'spend_credentials'"
                )
            )
        ).scalar_one()
        assert action == "create"

    async def test_4_an_unlink_after_a_cached_value_reads_not_linked_at_once(
        self, admin, provider, vault
    ) -> None:
        from app.spend import credentials

        provider(_github_ok)
        resp = await admin.put(
            f"{SPEND}/connectors/github_billing/credential",
            json={"credential": {"token": SENTINEL, "org": "o"}},
        )
        assert resp.status_code == 200, resp.text
        assert (await credentials.status(TENANT_A, "github_billing")).status == (
            "linked"
        )
        vault.gets.clear()
        gone = await admin.delete(f"{SPEND}/connectors/github_billing/credential")
        assert gone.status_code == 200, gone.text
        assert gone.json()["status"] == "not_linked"
        assert (await credentials.status(TENANT_A, "github_billing")).status == (
            "not_linked"
        )
        assert vault.gets == []

    async def test_5_a_fresh_resolve_always_reads_the_vault(self, vault) -> None:
        from app.spend import credentials

        for _ in range(2):
            assert (
                await credentials.resolve(TENANT_A, "github_billing", fresh=True)
                is None
            )
        assert vault.gets == [self.GITHUB, self.GITHUB]

    async def test_6_an_absence_expires_after_sixty_seconds(self, vault, clock) -> None:
        from app.spend import credentials

        await credentials.status(TENANT_A, "github_billing")
        clock.now += 59.0
        await credentials.status(TENANT_A, "github_billing")
        assert len(vault.gets) == 1
        clock.now += 2.0  # 61 s after the first read
        await credentials.status(TENANT_A, "github_billing")
        assert len(vault.gets) == 2

    async def test_7_another_replicas_link_is_seen_once_the_absence_expires(
        self, vault, clock
    ) -> None:
        from app.spend import credentials

        assert (await credentials.status(TENANT_A, "github_billing")).status == (
            "not_linked"
        )
        # Written behind this replica's cache, as another replica's link is.
        vault.values[self.GITHUB] = json.dumps({"token": SENTINEL, "org": "o"})
        clock.now += 59.0
        assert (await credentials.status(TENANT_A, "github_billing")).status == (
            "not_linked"
        )
        clock.now += 2.0
        after = await credentials.status(TENANT_A, "github_billing")
        assert (after.status, after.arm) == ("linked", "secret")

    async def test_8_the_pinned_tenant_reads_task_role_from_a_cached_absence(
        self, vault, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        from app.core.config import settings
        from app.spend import credentials

        monkeypatch.setattr(settings, "SPEND_AWS_TASK_ROLE_TENANT_ID", str(TENANT_A))
        for _ in range(2):
            got = await credentials.status(TENANT_A, "aws_cost_explorer")
            assert (got.status, got.arm) == ("linked", "task_role")
        assert len(vault.gets) == 1

    async def test_9_a_fresh_failure_drops_a_cached_absence(self, vault) -> None:
        from app.spend import credentials

        assert (await credentials.status(TENANT_A, "github_billing")).status == (
            "not_linked"
        )
        vault.deny = True
        with pytest.raises(credentials.StoreUnavailable):
            await credentials.resolve(TENANT_A, "github_billing", fresh=True)
        after = await credentials.status(TENANT_A, "github_billing")
        assert after.status == "error:store_forbidden"


# ===========================================================================
# Phase 2 — the issued ExternalId is served to project administrators only
# ===========================================================================


class TestIssuedIsAdminOnly:
    @pytest_asyncio.fixture()
    async def staff_user(self, async_db_session: AsyncSession):
        from app.models.user import User

        user = User(
            email=f"staff_{uuid4().hex[:8]}@example.com",
            username=f"staff_{uuid4().hex[:8]}",
            full_name="Staff Tester",
            is_active=True,
            is_verified=True,
            is_superuser=True,
        )
        async_db_session.add(user)
        await async_db_session.commit()
        await async_db_session.refresh(user)
        return user

    @pytest.mark.parametrize(
        ("principal", "sees"),
        [
            ("admin", True),
            ("staff", True),
            ("operator", False),
            ("device_for_admin", False),
            ("device_for_operator", False),
        ],
    )
    async def test_issued_is_served_to_project_admins_only(
        self, async_db_session, api_user, staff_user, principal: str, sees: bool
    ) -> None:
        from app.overview.permissions import (
            OverviewPrincipal,
            get_overview_principal,
        )
        from app.spend.connectors import aws_cost_explorer as aws

        user = staff_user if principal == "staff" else api_user
        roles: tuple[str, ...] = {
            "admin": ("admin",),
            "staff": (),
            "operator": ("operator",),
            "device_for_admin": ("admin",),
            "device_for_operator": ("operator",),
        }[principal]
        app = _app(async_db_session, user, TENANT_A, roles)
        if principal.startswith("device_"):
            app.dependency_overrides[get_overview_principal] = (
                lambda: OverviewPrincipal(
                    kind="device",
                    user=user,
                    device_id=uuid4(),
                    claims={"sub_type": "device"},
                    token="device-bearer-123",
                )
            )
        async with _client(app) as client:
            listing = await client.get(f"{SPEND}/connectors")
        assert listing.status_code == 200, listing.text
        by_key = {c["key"]: c for c in listing.json()["connectors"]}
        # The key is always present; only its value is withheld.
        assert all("issued" in c for c in by_key.values())
        if sees:
            assert by_key["aws_cost_explorer"]["issued"] == {
                "external_id": aws.external_id_for(TENANT_A)
            }
            # A connector that issues nothing reads {}, not null.
            assert by_key["github_billing"]["issued"] == {}
        else:
            assert all(c["issued"] is None for c in by_key.values())


class TestReadInFlightAcrossAWrite:
    """A vault read in flight while link/unlink completes on the same replica
    must not cache its older answer over the write's (the generation guard)."""

    GITHUB = f"qontinui/development/web/spend/{TENANT_A}/github_billing"

    @pytest.fixture()
    def gated(self):
        import asyncio

        from app.spend import credentials

        class GatedStore(credentials.MemoryStore):
            """The next ``get`` reads its value, then waits on ``release``
            (and then raises ``StoreUnavailable`` when ``fail`` is set)."""

            def __init__(self) -> None:
                super().__init__()
                self.armed = False
                self.fail = False
                self.entered = asyncio.Event()
                self.release = asyncio.Event()

            async def get(self, name: str) -> str | None:
                value = self.values.get(name)
                if self.armed:
                    self.armed = False
                    self.entered.set()
                    await self.release.wait()
                    if self.fail:
                        raise credentials.StoreUnavailable(
                            "store_forbidden", "AccessDenied"
                        )
                return value

        store = GatedStore()
        credentials.set_store(store)
        return store

    async def test_a_read_in_flight_across_a_link_does_not_cache_absence(
        self, gated, provider
    ) -> None:
        import asyncio

        from app.spend import credentials

        provider(_github_ok)
        gated.armed = True
        racing = asyncio.create_task(credentials.status(TENANT_A, "github_billing"))
        await asyncio.wait_for(gated.entered.wait(), 5)
        linked = await credentials.link(
            TENANT_A, "github_billing", {"token": SENTINEL, "org": "o"}, {}
        )
        assert linked.status == "linked"
        gated.release.set()
        racing_status = await asyncio.wait_for(racing, 5)
        assert racing_status.status == "not_linked"  # it read before the link
        after = await credentials.status(TENANT_A, "github_billing")
        assert (after.status, after.arm) == ("linked", "secret")

    async def test_a_read_in_flight_across_an_unlink_does_not_recache_the_value(
        self, gated
    ) -> None:
        import asyncio

        from app.spend import credentials

        gated.values[self.GITHUB] = json.dumps({"token": SENTINEL, "org": "o"})
        gated.armed = True
        racing = asyncio.create_task(credentials.status(TENANT_A, "github_billing"))
        await asyncio.wait_for(gated.entered.wait(), 5)
        assert await credentials.unlink(TENANT_A, "github_billing") is True
        gated.release.set()
        racing_status = await asyncio.wait_for(racing, 5)
        assert racing_status.status == "linked"  # it read before the unlink
        after = await credentials.status(TENANT_A, "github_billing")
        assert after.status == "not_linked"

    async def test_a_failing_read_in_flight_across_a_link_records_no_error(
        self, gated, provider
    ) -> None:
        import asyncio

        from app.spend import credentials

        provider(_github_ok)
        gated.armed = gated.fail = True
        racing = asyncio.create_task(credentials.status(TENANT_A, "github_billing"))
        await asyncio.wait_for(gated.entered.wait(), 5)
        await credentials.link(
            TENANT_A, "github_billing", {"token": SENTINEL, "org": "o"}, {}
        )
        gated.release.set()
        # status() turns the vault failure into a typed error status.
        racing_status = await asyncio.wait_for(racing, 5)
        assert racing_status.status == "error:store_forbidden"
        # The stale failure is not recorded (status() reads the cached value
        # before ``_errors``, so only the map itself can show it).
        assert (TENANT_A, "github_billing") not in credentials._errors
        after = await credentials.status(TENANT_A, "github_billing")
        assert (after.status, after.arm) == ("linked", "secret")

    async def test_a_failing_read_in_flight_across_an_unlink_records_no_error(
        self, gated
    ) -> None:
        import asyncio

        from app.spend import credentials

        gated.values[self.GITHUB] = json.dumps({"token": SENTINEL, "org": "o"})
        gated.armed = gated.fail = True
        racing = asyncio.create_task(credentials.status(TENANT_A, "github_billing"))
        await asyncio.wait_for(gated.entered.wait(), 5)
        assert await credentials.unlink(TENANT_A, "github_billing") is True
        gated.release.set()
        racing_status = await asyncio.wait_for(racing, 5)
        assert racing_status.status == "error:store_forbidden"
        # The stale failure must not drop unlink's cached absence nor record
        # an error over it.
        after = await credentials.status(TENANT_A, "github_billing")
        assert after.status == "not_linked"
