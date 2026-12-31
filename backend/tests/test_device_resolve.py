"""Coord's device resolver, as the web backend forwards and consumes it.

Plan ``2026-09-20-runner-selector-drives-a-transport-not-a-target`` Phase 3.

* ``POST /api/v1/devices/resolve`` forwards to coord's
  ``POST /coord/devices/resolve`` AS the caller: the caller's bearer is
  forwarded, and **no ``user_id`` ever leaves** — not in the body (coord
  refuses one 400), not as ``x-qontinui-user-id`` (coord ignores it here).
* Each of coord's outcomes is passed through typed (an unknown tag is a
  named ``unknown_outcome``); every way of NOT
  getting coord's answer is ``unavailable`` (UNKNOWN), never a pick.
* The dispatcher's ``target="auto"`` delegates to the resolver, keeps the
  deploy-state join only as a post-filter over coord's eligibility, and has
  NO fallback ordering when the resolver is unavailable — for a caller WITH
  a bearer. A caller with NO bearer (scheduled dispatch) cannot ask coord and
  uses the explicitly named ``_pick_auto_runner_without_caller_credential``.
* A runner somebody NAMED is asked about too, on both dispatch doors, before
  anything is sent to it (plan
  ``2026-10-01-explicit-runner-dispatch-is-not-drain-aware``). A cron fire is
  not: it has nobody to ask as.

Coord is mocked at ``httpx.AsyncClient``; no live coord is needed.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from types import SimpleNamespace
from typing import Any, Literal, cast
from unittest.mock import MagicMock
from uuid import UUID, uuid4

import httpx
import pytest
import structlog.testing
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.requests import Request

from app.api.v1.endpoints import devices as devices_endpoint
from app.schemas.device import DispatchDeviceRequest
from app.schemas.device_resolve import (
    KNOWN_COORD_OUTCOMES,
    KNOWN_PIN_REASONS,
    AllCapableAtCapacityOutcome,
    AllCapableOfflineOutcome,
    AllCapableRoleClosedOutcome,
    DeviceResolveRequest,
    DeviceResolveResult,
    DrainUnreadableOutcome,
    NoCapableDeviceOutcome,
    PinIneligibleOutcome,
    ResolvedOutcome,
    UnavailableOutcome,
    UnknownOutcome,
)
from app.services import coord_device_resolve, workflow_dispatcher
from app.services.coord_device_resolve import NO_CALLER, CoordCaller, resolve_device
from app.services.workflow_dispatcher import (
    AutoPickRefusal,
    DispatchError,
    _pick_auto_runner,
    _pick_auto_runner_without_caller_credential,
    dispatch_to_fresh_host,
    dispatch_workflow_to_runner,
)

DEVICE_A = UUID("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")
DEVICE_B = UUID("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb")
DEVICE_C = UUID("cccccccc-cccc-4ccc-8ccc-cccccccccccc")
USER = UUID("11111111-1111-4111-8111-111111111111")
BEARER = "caller-cognito-token"
CALLER = CoordCaller(bearer=BEARER, active_tenant="tenant-xyz")

# Sync (TestClient) tests in this module ignore the marker.
pytestmark = pytest.mark.asyncio(loop_scope="function")


# ---------------------------------------------------------------------------
# A recording fake for httpx.AsyncClient
# ---------------------------------------------------------------------------


class _Coord:
    """Stands in for coord: records every request, answers from a script."""

    def __init__(
        self,
        status: int = 200,
        body: Any = None,
        *,
        raise_exc: Exception | None = None,
        text: str | None = None,
    ) -> None:
        self.status = status
        self.body = body
        self.raise_exc = raise_exc
        self.text = text
        self.calls: list[dict[str, Any]] = []

    def install(self, monkeypatch: pytest.MonkeyPatch) -> None:
        coord = self

        class _FakeClient:
            def __init__(self, *a: Any, **kw: Any) -> None:
                pass

            async def __aenter__(self) -> _FakeClient:
                return self

            async def __aexit__(self, *a: Any) -> bool:
                return False

            async def post(
                self, url: str, *, json: Any = None, headers: Any = None
            ) -> httpx.Response:
                coord.calls.append({"url": url, "json": json, "headers": headers})
                if coord.raise_exc is not None:
                    raise coord.raise_exc
                request = httpx.Request("POST", url)
                if coord.text is not None:
                    return httpx.Response(
                        coord.status, text=coord.text, request=request
                    )
                return httpx.Response(coord.status, json=coord.body, request=request)

        monkeypatch.setattr(coord_device_resolve.httpx, "AsyncClient", _FakeClient)


def _placeable(**kw: Any) -> DeviceResolveRequest:
    return DeviceResolveRequest(
        required_capabilities=kw.pop("required_capabilities", []),
        work_class=kw.pop("work_class", "placeable"),
        **kw,
    )


def _assert_no_user_id_sent(call: dict[str, Any]) -> None:
    assert "user_id" not in call["json"], call["json"]
    lowered = {k.lower() for k in call["headers"]}
    assert "x-qontinui-user-id" not in lowered, call["headers"]


# ---------------------------------------------------------------------------
# The service: forwarding + outcome mapping
# ---------------------------------------------------------------------------


async def test_forwards_the_callers_bearer_and_never_a_user_id(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    coord = _Coord(
        body={
            "outcome": "resolved",
            "device_id": str(DEVICE_A),
            "via": "pin",
            "pin_released_reason": None,
            "pin_released_detail": None,
        }
    )
    coord.install(monkeypatch)

    out = await resolve_device(
        _placeable(required_capabilities=["os:linux"], preferred_device=DEVICE_A),
        CALLER,
    )

    assert isinstance(out, ResolvedOutcome)
    assert out.device_id == DEVICE_A and out.via == "pin"
    (call,) = coord.calls
    assert call["url"].endswith("/coord/devices/resolve")
    assert call["headers"]["Authorization"] == f"Bearer {BEARER}"
    assert call["headers"]["X-Qontinui-Active-Tenant"] == "tenant-xyz"
    assert call["json"] == {
        "required_capabilities": ["os:linux"],
        "preferred_device": str(DEVICE_A),
        "work_class": "placeable",
    }
    _assert_no_user_id_sent(call)


async def test_an_absent_pin_is_absent_not_null(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    coord = _Coord(body={"outcome": "drain_unreadable"})
    coord.install(monkeypatch)
    await resolve_device(_placeable(), CALLER)
    assert coord.calls[0]["json"] == {
        "required_capabilities": [],
        "work_class": "placeable",
    }


@pytest.mark.parametrize(
    "body",
    [
        {
            "outcome": "resolved",
            "device_id": str(DEVICE_B),
            "via": "pool",
            "pin_released_reason": "offline",
            "pin_released_detail": "device … has not sent a heartbeat",
        },
        {
            "outcome": "pin_ineligible",
            "device_id": str(DEVICE_A),
            "reason": "missing_capabilities",
            "detail": "device … does not advertise: shell:powershell",
            "missing_capabilities": ["shell:powershell"],
        },
        {
            "outcome": "no_capable_device",
            "missing": ["os:windows"],
            "online_devices": 2,
            "stale_capable": 1,
            "unprobed_online_devices": 0,
            "pin_released_reason": None,
            "pin_released_detail": None,
        },
        {
            "outcome": "all_capable_offline",
            "capable_offline": 2,
            "pin_released_reason": "offline",
            "pin_released_detail": "device … has not sent a heartbeat",
        },
        {
            "outcome": "all_capable_at_capacity",
            "capable_devices": 1,
            "pin_released_reason": None,
            "pin_released_detail": None,
        },
        {
            "outcome": "all_capable_drained",
            "pin_released_reason": None,
            "pin_released_detail": None,
        },
        {
            "outcome": "all_capable_role_closed",
            "pin_released_reason": "role_closes_agent_lane",
            "pin_released_detail": "device …'s dispatch role takes no runner work",
        },
        {
            "outcome": "pin_ineligible",
            "device_id": str(DEVICE_A),
            "reason": "role_closes_agent_lane",
            "detail": "device …'s dispatch role (bench / ci_node) takes no runner work",
            "missing_capabilities": [],
        },
        {"outcome": "drain_unreadable"},
    ],
    ids=lambda b: b["outcome"],
)
async def test_each_coord_outcome_passes_through_typed(
    monkeypatch: pytest.MonkeyPatch, body: dict[str, Any]
) -> None:
    _Coord(body=body).install(monkeypatch)
    out = await resolve_device(_placeable(), CALLER)
    assert out.model_dump(mode="json") == body


async def test_a_no_capable_device_from_an_older_coord_defaults_the_new_counts(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A coord predating ``stale_capable`` / ``unprobed_online_devices``."""
    _Coord(
        body={"outcome": "no_capable_device", "missing": [], "online_devices": 0}
    ).install(monkeypatch)
    out = await resolve_device(_placeable(), CALLER)
    assert isinstance(out, NoCapableDeviceOutcome)
    assert out.stale_capable == 0 and out.unprobed_online_devices == 0


async def test_an_unknown_outcome_tag_is_named_not_malformed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Coord adding an arm reads as "this build is behind", not "coord broke"."""
    _Coord(body={"outcome": "all_capable_teleported", "extra": 1}).install(monkeypatch)
    out = await resolve_device(_placeable(), CALLER)
    assert out == UnknownOutcome(raw_outcome="all_capable_teleported")
    assert out.model_dump(mode="json") == {
        "outcome": "unknown_outcome",
        "raw_outcome": "all_capable_teleported",
    }


async def test_a_known_tag_with_a_broken_body_is_still_malformed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _Coord(body={"outcome": "all_capable_offline"}).install(monkeypatch)
    out = await resolve_device(_placeable(), CALLER)
    assert out == UnavailableOutcome(reason="malformed_response", status=200)


@pytest.mark.parametrize(
    "body",
    [
        {
            "outcome": "pin_ineligible",
            "device_id": str(DEVICE_A),
            "reason": "quarantined",
            "detail": "device … is quarantined",
            "missing_capabilities": [],
        },
        {
            "outcome": "resolved",
            "device_id": str(DEVICE_B),
            "via": "pool",
            "pin_released_reason": "quarantined",
            "pin_released_detail": "device … is quarantined",
        },
        {
            "outcome": "all_capable_offline",
            "capable_offline": 1,
            "pin_released_reason": "quarantined",
            "pin_released_detail": None,
        },
    ],
    ids=lambda b: b["outcome"],
)
async def test_an_unknown_pin_reason_is_passed_through_not_malformed(
    monkeypatch: pytest.MonkeyPatch, body: dict[str, Any]
) -> None:
    """A pin code coord added after this build is coord's answer, verbatim —
    the refused or released pin still reads as one, never as a broken coord."""
    _Coord(body=body).install(monkeypatch)
    out = await resolve_device(_placeable(), CALLER)
    assert out.model_dump(mode="json") == body


@pytest.mark.parametrize(
    ("field", "body", "logged"),
    [
        (
            "reason",
            {
                "outcome": "pin_ineligible",
                "device_id": str(DEVICE_A),
                "reason": "quarantined",
                "detail": "…",
            },
            True,
        ),
        (
            "pin_released_reason",
            {
                "outcome": "all_capable_drained",
                "pin_released_reason": "quarantined",
            },
            True,
        ),
        (
            "reason",
            {
                "outcome": "pin_ineligible",
                "device_id": str(DEVICE_A),
                "reason": "offline",
                "detail": "…",
            },
            False,
        ),
    ],
    ids=["unknown-reason", "unknown-released", "known"],
)
async def test_an_unknown_pin_reason_is_logged_by_name(
    monkeypatch: pytest.MonkeyPatch, field: str, body: dict[str, Any], logged: bool
) -> None:
    _Coord(body=body).install(monkeypatch)
    with structlog.testing.capture_logs() as logs:
        await resolve_device(_placeable(), CALLER)
    named = [e for e in logs if e["event"] == "device_resolve_unknown_pin_reason"]
    if logged:
        assert named == [
            {
                "event": "device_resolve_unknown_pin_reason",
                "log_level": "warning",
                "outcome": body["outcome"],
                "field": field,
                "raw_reason": "quarantined",
            }
        ]
    else:
        assert named == []


@pytest.mark.parametrize("reason", ["", 7, ["offline"]], ids=["empty", "int", "list"])
async def test_an_empty_or_non_string_pin_reason_is_still_malformed(
    monkeypatch: pytest.MonkeyPatch, reason: object
) -> None:
    _Coord(
        body={
            "outcome": "pin_ineligible",
            "device_id": str(DEVICE_A),
            "reason": reason,
            "detail": "…",
        }
    ).install(monkeypatch)
    out = await resolve_device(_placeable(), CALLER)
    assert out == UnavailableOutcome(reason="malformed_response", status=200)


def test_known_pin_reasons_are_coords_codes() -> None:
    assert KNOWN_PIN_REASONS == {
        "not_a_paired_device",
        "offline",
        "missing_capabilities",
        "drained",
        "role_closes_agent_lane",
        "at_capacity",
    }


def test_known_outcomes_cover_coords_arms() -> None:
    """Every arm coord's ``ResolveOutcome`` (``device_resolve.rs``) has had or
    is adding. A superset is safe: an arm coord stops sending (its resolve door
    may drop ``all_capable_at_capacity``) is simply never seen, and an arm this
    list lacks is a named ``unknown_outcome``, not a failure."""
    assert KNOWN_COORD_OUTCOMES == {
        "resolved",
        "pin_ineligible",
        "no_capable_device",
        "all_capable_offline",
        "all_capable_at_capacity",
        "all_capable_drained",
        "all_capable_role_closed",
        "drain_unreadable",
    }


async def test_no_bearer_is_unavailable_and_coord_is_not_asked(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    coord = _Coord(body={"outcome": "drain_unreadable"})
    coord.install(monkeypatch)
    out = await resolve_device(_placeable(), NO_CALLER)
    assert out == UnavailableOutcome(reason="no_credential")
    assert coord.calls == []


@pytest.mark.parametrize(
    ("coord", "reason", "status", "code"),
    [
        (
            _Coord(raise_exc=httpx.ConnectError("refused")),
            "coord_unreachable",
            None,
            None,
        ),
        (_Coord(raise_exc=httpx.ReadTimeout("slow")), "coord_unreachable", None, None),
        # qontinui-coord#2402 not deployed: the route does not exist.
        (_Coord(404, text="Not Found"), "not_deployed", 404, None),
        (_Coord(405, text=""), "not_deployed", 405, None),
        (
            _Coord(500, {"error": "device_resolve_failed"}),
            "upstream_error",
            500,
            "device_resolve_failed",
        ),
        (_Coord(503, text="<html>bad gateway</html>"), "upstream_error", 503, None),
        (
            _Coord(403, {"error": "principal_not_accepted"}),
            "refused",
            403,
            "principal_not_accepted",
        ),
        (
            _Coord(400, {"error": "user_id_not_accepted"}),
            "refused",
            400,
            "user_id_not_accepted",
        ),
        # No string tag at all is not the contract (an unknown STRING tag is
        # ``unknown_outcome`` — see its own test).
        (_Coord(200, {"outcome": 7}), "malformed_response", 200, None),
        (_Coord(200, {"outcome": ""}), "malformed_response", 200, None),
        (_Coord(200, {"device_id": "x"}), "malformed_response", 200, None),
        (_Coord(200, ["resolved"]), "malformed_response", 200, None),
        (_Coord(200, text="not json"), "malformed_response", 200, None),
    ],
    ids=[
        "connect_error",
        "timeout",
        "404_not_deployed",
        "405_not_deployed",
        "500",
        "503_html",
        "403",
        "400",
        "non_string_outcome",
        "empty_outcome",
        "no_outcome",
        "non_object",
        "non_json",
    ],
)
async def test_every_failure_to_get_an_answer_is_unavailable(
    monkeypatch: pytest.MonkeyPatch,
    coord: _Coord,
    reason: str,
    status: int | None,
    code: str | None,
) -> None:
    coord.install(monkeypatch)
    out = await resolve_device(_placeable(), CALLER)
    assert out.model_dump() == {
        "outcome": "unavailable",
        "reason": reason,
        "status": status,
        "code": code,
    }


async def test_an_unresolvable_coord_base_is_unavailable_misconfigured(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def _boom() -> str:
        raise RuntimeError("COORD_URL unset")

    coord = _Coord(body={"outcome": "drain_unreadable"})
    coord.install(monkeypatch)
    monkeypatch.setattr(coord_device_resolve, "coord_device_base", _boom)
    out = await resolve_device(_placeable(), CALLER)
    assert out.model_dump() == {
        "outcome": "unavailable",
        "reason": "misconfigured",
        "status": None,
        "code": None,
    }
    assert coord.calls == []


@pytest.mark.parametrize(
    "exc",
    [httpx.InvalidURL("bad"), httpx.UnsupportedProtocol("no scheme")],
    ids=["invalid_url", "unsupported_protocol"],
)
async def test_a_bad_coord_url_is_unavailable_misconfigured(
    monkeypatch: pytest.MonkeyPatch, exc: Exception
) -> None:
    _Coord(raise_exc=exc).install(monkeypatch)
    out = await resolve_device(_placeable(), CALLER)
    assert out == UnavailableOutcome(reason="misconfigured", status=None, code=None)


async def test_an_empty_coord_base_is_misconfigured_with_real_httpx(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """No fake client: a real httpx call against an empty base URL."""
    monkeypatch.setattr(coord_device_resolve, "coord_device_base", lambda: "")
    out = await resolve_device(_placeable(), CALLER)
    assert out.model_dump()["reason"] == "misconfigured"


# ---------------------------------------------------------------------------
# The endpoint: POST /api/v1/devices/resolve
# ---------------------------------------------------------------------------


@pytest.fixture()
def client() -> TestClient:
    from app.api.deps import get_current_active_user_async
    from app.api.v1.endpoints.device_resolve import router

    app = FastAPI()
    user = MagicMock()
    user.id = USER
    user.is_active = True
    app.dependency_overrides[get_current_active_user_async] = lambda: user
    app.include_router(router, prefix="/api/v1/devices")
    return TestClient(app)


def test_endpoint_forwards_as_the_caller_and_returns_the_outcome(
    monkeypatch: pytest.MonkeyPatch, client: TestClient
) -> None:
    body = {
        "outcome": "resolved",
        "device_id": str(DEVICE_A),
        "via": "pool",
        "pin_released_reason": None,
        "pin_released_detail": None,
    }
    coord = _Coord(body=body)
    coord.install(monkeypatch)

    resp = client.post(
        "/api/v1/devices/resolve",
        json={"required_capabilities": [], "work_class": "placeable"},
        headers={"Authorization": f"Bearer {BEARER}"},
    )

    assert resp.status_code == 200
    assert resp.json() == body
    (call,) = coord.calls
    assert call["headers"]["Authorization"] == f"Bearer {BEARER}"
    _assert_no_user_id_sent(call)


def test_endpoint_forwards_the_cookie_bearer(
    monkeypatch: pytest.MonkeyPatch, client: TestClient
) -> None:
    coord = _Coord(body={"outcome": "drain_unreadable"})
    coord.install(monkeypatch)
    client.cookies.set("access_token", "cookie-token")
    resp = client.post(
        "/api/v1/devices/resolve",
        json={"required_capabilities": [], "work_class": "machine_bound"},
    )
    assert resp.json() == {"outcome": "drain_unreadable"}
    assert coord.calls[0]["headers"]["Authorization"] == "Bearer cookie-token"


def test_endpoint_answers_unavailable_with_200_before_coord_deploys(
    monkeypatch: pytest.MonkeyPatch, client: TestClient
) -> None:
    _Coord(404, text="Not Found").install(monkeypatch)
    resp = client.post(
        "/api/v1/devices/resolve",
        json={"required_capabilities": [], "work_class": "placeable"},
        headers={"Authorization": f"Bearer {BEARER}"},
    )
    assert resp.status_code == 200
    assert resp.json() == {
        "outcome": "unavailable",
        "reason": "not_deployed",
        "status": 404,
        "code": None,
    }


@pytest.mark.parametrize(
    "payload",
    [
        {
            "required_capabilities": [],
            "work_class": "placeable",
            "user_id": str(uuid4()),
        },
        {"required_capabilities": [], "work_class": "placeable", "user_id": None},
        {"work_class": "placeable"},  # required_capabilities is not optional
        {"required_capabilities": [], "work_class": "anywhere"},
    ],
    ids=["user_id", "null_user_id", "no_capabilities", "bad_work_class"],
)
def test_endpoint_refuses_a_bad_body_without_asking_coord(
    monkeypatch: pytest.MonkeyPatch, client: TestClient, payload: dict[str, Any]
) -> None:
    coord = _Coord(body={"outcome": "drain_unreadable"})
    coord.install(monkeypatch)
    resp = client.post(
        "/api/v1/devices/resolve",
        json=payload,
        headers={"Authorization": f"Bearer {BEARER}"},
    )
    assert resp.status_code == 422
    assert coord.calls == []


# ---------------------------------------------------------------------------
# The dispatcher: target="auto" delegates; deploy state is a post-filter
# ---------------------------------------------------------------------------


def _device(device_id: UUID, user_id: UUID = USER) -> SimpleNamespace:
    return SimpleNamespace(
        device_id=device_id,
        user_id=user_id,
        ws_session_id=None,
        hostname="h",
        port=9876,
    )


class _RefusingDb:
    """A session that fails the test if any query runs — proves the old
    heartbeat-ordered query is gone."""

    async def execute(self, *a: Any, **kw: Any) -> Any:
        raise AssertionError("no web-side device query may run here")


class _FreshDb:
    """A session whose one query (the deploy-state join) returns ``devices``."""

    def __init__(self, devices: list[SimpleNamespace]) -> None:
        self.devices = devices
        self.queries = 0

    async def execute(self, *a: Any, **kw: Any) -> Any:
        self.queries += 1
        devices = self.devices
        return SimpleNamespace(
            scalars=lambda: SimpleNamespace(all=lambda: list(devices))
        )


class _Resolver:
    """Scripted stand-in for ``resolve_device`` inside the dispatcher."""

    def __init__(self, answer: Any) -> None:
        self.answer = answer
        self.requests: list[DeviceResolveRequest] = []
        self.callers: list[CoordCaller] = []

    async def __call__(self, request: DeviceResolveRequest, caller: CoordCaller) -> Any:
        self.requests.append(request)
        self.callers.append(caller)
        return self.answer(request) if callable(self.answer) else self.answer


def _install(
    monkeypatch: pytest.MonkeyPatch,
    resolver: _Resolver,
    owned: dict[UUID, SimpleNamespace],
) -> None:
    monkeypatch.setattr(workflow_dispatcher, "resolve_device", resolver)

    async def _by_id(db: Any, runner_id: UUID) -> SimpleNamespace | None:
        return owned.get(runner_id)

    monkeypatch.setattr(workflow_dispatcher, "_get_runner_by_id", _by_id)


def _resolved(
    device_id: UUID | None, via: Literal["pin", "pool"] = "pool"
) -> ResolvedOutcome:
    assert device_id is not None
    return ResolvedOutcome(device_id=device_id, via=via)


async def test_auto_pick_is_coords_placeable_pool_pick(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    resolver = _Resolver(_resolved(DEVICE_B))
    _install(monkeypatch, resolver, {DEVICE_B: _device(DEVICE_B)})

    picked = await _pick_auto_runner(
        cast(AsyncSession, _RefusingDb()),
        USER,
        CALLER,
        required_capabilities=[],
    )

    assert getattr(picked, "device_id", None) == DEVICE_B
    (req,) = resolver.requests
    assert req.work_class == "placeable"
    assert req.preferred_device is None
    assert req.required_capabilities == []
    assert resolver.callers == [CALLER]


async def test_auto_pick_refuses_when_the_resolver_is_unavailable(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    resolver = _Resolver(UnavailableOutcome(reason="not_deployed", status=404))
    # A device exists and is owned; the old code would have found it by
    # heartbeat order. _RefusingDb proves no such query runs.
    _install(monkeypatch, resolver, {DEVICE_A: _device(DEVICE_A)})

    picked = await _pick_auto_runner(
        cast(AsyncSession, _RefusingDb()),
        USER,
        CALLER,
        required_capabilities=[],
    )

    assert isinstance(picked, AutoPickRefusal)
    assert picked.code == "device_resolver_unavailable"


async def test_auto_pick_refuses_a_resolved_device_the_user_does_not_own(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _install(
        monkeypatch,
        _Resolver(_resolved(DEVICE_C)),
        {DEVICE_C: _device(DEVICE_C, user_id=uuid4())},
    )
    picked = await _pick_auto_runner(
        cast(AsyncSession, _RefusingDb()),
        USER,
        CALLER,
        required_capabilities=[],
    )
    assert isinstance(picked, AutoPickRefusal)
    assert picked.code == "resolved_device_not_owned"
    # The foreign device id is never echoed back to the caller.
    body = str(picked.to_dispatch_error().detail)
    assert str(DEVICE_C) not in body
    assert "resolver_outcome" not in body


async def test_auto_pick_maps_no_capable_device(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _install(
        monkeypatch,
        _Resolver(NoCapableDeviceOutcome(missing=[], online_devices=0)),
        {},
    )
    picked = await _pick_auto_runner(
        cast(AsyncSession, _RefusingDb()),
        USER,
        CALLER,
        required_capabilities=[],
    )
    assert isinstance(picked, AutoPickRefusal)
    assert picked.code == "no_healthy_runner"


@pytest.mark.parametrize(
    ("answer", "says", "never"),
    [
        (
            NoCapableDeviceOutcome(
                missing=["cred:gh"], online_devices=2, unprobed_online_devices=1
            ),
            [
                "(missing: cred:gh)",
                "1 runner online has not yet run the credential probes",
            ],
            ["last seen", "Start a runner"],
        ),
        (
            # A probe can add cred:gh and nothing else, so the unprobed runners
            # are not worth waiting for: no gpu will appear.
            NoCapableDeviceOutcome(
                missing=["gpu", "cred:gh"], online_devices=2, unprobed_online_devices=2
            ),
            ["(missing: gpu, cred:gh)", "Start a runner so it connects"],
            ["credential probes", "retry once"],
        ),
        (
            # The credential token first: the rule reads every missing token,
            # not the first one.
            NoCapableDeviceOutcome(
                missing=["cred:gh", "gpu"], online_devices=2, unprobed_online_devices=2
            ),
            ["(missing: cred:gh, gpu)", "Start a runner so it connects"],
            ["credential probes", "retry once"],
        ),
        (
            NoCapableDeviceOutcome(
                missing=["os:windows"], online_devices=2, unprobed_online_devices=1
            ),
            ["(missing: os:windows)", "Start a runner so it connects"],
            ["credential probes"],
        ),
        (
            NoCapableDeviceOutcome(missing=[], online_devices=0, stale_capable=3),
            ["3 runners able to take this work were last seen too long ago"],
            ["credential probes", "missing"],
        ),
        (
            NoCapableDeviceOutcome(
                missing=[], online_devices=2, unprobed_online_devices=2
            ),
            ["2 runners online have not yet run", "retry once they have."],
            ["Start a runner"],
        ),
        (
            NoCapableDeviceOutcome(missing=[], online_devices=0, stale_capable=1),
            [
                "1 runner able to take this work was last seen too long ago",
                "Start a runner",
            ],
            ["credential probes"],
        ),
        (
            # Waiting for the probe does not bring back the quiet runner, so
            # the advice to start one stays.
            NoCapableDeviceOutcome(
                missing=[],
                online_devices=1,
                unprobed_online_devices=1,
                stale_capable=1,
            ),
            [
                "1 runner online has not yet run the credential probes this "
                "work needs; retry once it has. 1 runner able to take this "
                "work was last seen too long ago to wait for. "
                "Start a runner so it connects, then retry."
            ],
            [],
        ),
        (
            NoCapableDeviceOutcome(missing=[], online_devices=0),
            ["No online runner of yours can run this.", "Start a runner"],
            ["credential probes", "last seen"],
        ),
    ],
    ids=[
        "unprobed",
        "unprobed-mixed-with-a-non-cred-token",
        "unprobed-cred-token-first-then-a-non-cred-token",
        "unprobed-non-cred-token",
        "stale",
        "unprobed-plural",
        "stale-singular",
        "both",
        "neither",
    ],
)
async def test_no_capable_device_names_coords_counts(
    monkeypatch: pytest.MonkeyPatch,
    answer: NoCapableDeviceOutcome,
    says: list[str],
    never: list[str],
) -> None:
    _install(monkeypatch, _Resolver(answer), {})
    picked = await _pick_auto_runner(
        cast(AsyncSession, _RefusingDb()),
        USER,
        CALLER,
        required_capabilities=[],
    )
    assert isinstance(picked, AutoPickRefusal)
    assert picked.code == "no_healthy_runner"
    for text in says:
        assert text in picked.message
    for text in never:
        assert text not in picked.message


@pytest.mark.parametrize(
    ("answer", "code", "says"),
    [
        (
            AllCapableOfflineOutcome(capable_offline=2),
            "all_capable_runners_offline",
            "offline (2 seen recently)",
        ),
        (
            AllCapableRoleClosedOutcome(),
            "all_capable_runners_role_closed",
            "does not accept this work",
        ),
        (
            AllCapableAtCapacityOutcome(capable_devices=1),
            "all_capable_runners_at_capacity",
            "limit on concurrent sessions",
        ),
        (
            UnknownOutcome(raw_outcome="all_capable_teleported"),
            "device_resolver_unknown_outcome",
            "'all_capable_teleported'",
        ),
    ],
    ids=["offline", "role_closed", "at_capacity", "unknown_outcome"],
)
async def test_auto_pick_maps_each_new_outcome_to_its_own_refusal(
    monkeypatch: pytest.MonkeyPatch,
    answer: DeviceResolveResult,
    code: str,
    says: str,
) -> None:
    _install(monkeypatch, _Resolver(answer), {})
    picked = await _pick_auto_runner(
        cast(AsyncSession, _RefusingDb()),
        USER,
        CALLER,
        required_capabilities=[],
    )
    assert isinstance(picked, AutoPickRefusal)
    assert picked.code == code
    assert says in picked.message
    err = picked.to_dispatch_error()
    assert err.detail["resolver_outcome"] == answer.model_dump(mode="json")


async def test_fresh_host_post_filters_deploy_state_through_coord_eligibility(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # A and B are fresh (newest deploy first); A is offline per coord.
    def answer(req: DeviceResolveRequest) -> Any:
        assert req.work_class == "machine_bound"
        if req.preferred_device == DEVICE_A:
            return PinIneligibleOutcome(
                device_id=DEVICE_A, reason="offline", detail="stale heartbeat"
            )
        return _resolved(req.preferred_device, via="pin")

    resolver = _Resolver(answer)
    _install(
        monkeypatch,
        resolver,
        {DEVICE_A: _device(DEVICE_A), DEVICE_B: _device(DEVICE_B)},
    )
    db = cast(AsyncSession, _FreshDb([_device(DEVICE_A), _device(DEVICE_B)]))

    picked = await dispatch_to_fresh_host(cast(AsyncSession, db), USER, "app", CALLER)

    assert getattr(picked, "device_id", None) == DEVICE_B
    assert [r.preferred_device for r in resolver.requests] == [DEVICE_A, DEVICE_B]


async def test_fresh_only_never_returns_coords_pool_pick_of_a_stale_host(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def answer(req: DeviceResolveRequest) -> Any:
        if req.preferred_device is not None:
            return PinIneligibleOutcome(
                device_id=req.preferred_device, reason="drained", detail="drained"
            )
        return _resolved(DEVICE_C)  # an eligible but NOT fresh host

    _install(monkeypatch, _Resolver(answer), {DEVICE_C: _device(DEVICE_C)})

    fresh_only = await dispatch_to_fresh_host(
        cast(AsyncSession, _FreshDb([_device(DEVICE_A)])),
        USER,
        "app",
        CALLER,
        strategy="fresh_only",
    )
    assert fresh_only is None

    best_effort = await dispatch_to_fresh_host(
        cast(AsyncSession, _FreshDb([_device(DEVICE_A)])),
        USER,
        "app",
        CALLER,
        strategy="best_effort",
    )
    assert getattr(best_effort, "device_id", None) == DEVICE_C


async def test_fresh_host_unavailable_resolver_is_a_refusal_not_a_host(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    resolver = _Resolver(UnavailableOutcome(reason="coord_unreachable"))
    _install(monkeypatch, resolver, {DEVICE_A: _device(DEVICE_A)})

    picked = await dispatch_to_fresh_host(
        cast(AsyncSession, _FreshDb([_device(DEVICE_A)])),
        USER,
        "app",
        CALLER,
    )

    assert isinstance(picked, AutoPickRefusal)
    assert picked.code == "device_resolver_unavailable"
    # It stopped at the first UNKNOWN: no best_effort pool fallback either.
    assert len(resolver.requests) == 1


# ---------------------------------------------------------------------------
# No caller credential (scheduled / background): the explicit web fallback
# ---------------------------------------------------------------------------


def _row(
    device_id: UUID,
    *,
    ws: bool = False,
    status: str = "healthy",
    heartbeat_age_s: float | None = 5,
) -> SimpleNamespace:
    from datetime import timedelta

    from qontinui_schemas.common import utc_now

    return SimpleNamespace(
        device_id=device_id,
        user_id=USER,
        ws_session_id=1 if ws else None,
        derived_status=status,
        last_heartbeat=(
            None
            if heartbeat_age_s is None
            else utc_now() - timedelta(seconds=heartbeat_age_s)
        ),
        hostname="h",
        port=9876,
    )


async def test_scheduled_auto_pick_uses_the_no_credential_fallback(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A cron fire has no bearer: coord cannot be asked, so the explicitly
    named web fallback picks (WS-connected healthy first), and coord is not
    called."""
    coord = _Coord(body={"outcome": "drain_unreadable"})
    coord.install(monkeypatch)
    # Rows come back in the query's order (WS-connected first).
    db = _FreshDb([_row(DEVICE_B, ws=True), _row(DEVICE_A)])

    picked = await _pick_auto_runner(
        cast(AsyncSession, db), USER, NO_CALLER, required_capabilities=[]
    )

    assert getattr(picked, "device_id", None) == DEVICE_B
    assert db.queries == 1
    assert coord.calls == []


async def test_no_credential_fallback_keeps_the_health_rules() -> None:
    stale_unhealthy = _row(DEVICE_A, status="offline", heartbeat_age_s=3600)
    stale = _row(DEVICE_B, heartbeat_age_s=3600)
    fresh = _row(DEVICE_C)

    picked = await _pick_auto_runner_without_caller_credential(
        cast(AsyncSession, _FreshDb([stale_unhealthy, stale, fresh])), USER
    )
    assert getattr(picked, "device_id", None) == DEVICE_C

    none = await _pick_auto_runner_without_caller_credential(
        cast(AsyncSession, _FreshDb([stale_unhealthy, stale])), USER
    )
    assert isinstance(none, AutoPickRefusal)
    assert none.code == "no_healthy_runner"


async def test_a_bearerless_interactive_caller_is_refused_not_fallen_back(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """No bearer is not the same as background: an interactive request that
    arrives without one is refused (typed), and the fallback is not used."""
    fallback_calls: list[UUID] = []

    async def _spy(db: Any, user_id: UUID) -> Any:
        fallback_calls.append(user_id)
        return _device(DEVICE_A)

    monkeypatch.setattr(
        workflow_dispatcher, "_pick_auto_runner_without_caller_credential", _spy
    )
    coord = _Coord(body={"outcome": "drain_unreadable"})
    coord.install(monkeypatch)

    picked = await _pick_auto_runner(
        cast(AsyncSession, _RefusingDb()),
        USER,
        CoordCaller(bearer=None),
        required_capabilities=[],
    )

    assert isinstance(picked, AutoPickRefusal)
    assert picked.code == "device_resolver_unavailable"
    assert picked.outcome == UnavailableOutcome(
        reason="no_credential", status=None, code=None
    )
    assert fallback_calls == []
    assert coord.calls == []


async def test_an_interactive_auto_dispatch_never_uses_the_fallback(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """With a bearer, an UNKNOWN resolver is a refusal — the web fallback is
    unreachable, and no device query runs."""
    fallback_calls: list[UUID] = []

    async def _spy(db: Any, user_id: UUID) -> Any:
        fallback_calls.append(user_id)
        return _device(DEVICE_A)

    monkeypatch.setattr(
        workflow_dispatcher, "_pick_auto_runner_without_caller_credential", _spy
    )
    _Coord(404, text="Not Found").install(monkeypatch)

    async def _owned_workflow(*a: Any, **kw: Any) -> object:
        return object()

    monkeypatch.setattr(workflow_dispatcher, "get_accessible_workflow", _owned_workflow)

    with pytest.raises(DispatchError) as err:
        await dispatch_workflow_to_runner(
            cast(AsyncSession, _RefusingDb()),
            user_id=USER,
            workflow_id=uuid4(),
            target="auto",
            caller=CALLER,
        )
    assert err.value.status_code == 503
    assert err.value.code == "device_resolver_unavailable"
    assert err.value.detail["resolver_outcome"]["reason"] == "not_deployed"
    assert fallback_calls == []


# ---------------------------------------------------------------------------
# A NAMED runner: both dispatch doors ask coord about it before the relay
# ---------------------------------------------------------------------------


class _Relay:
    """Stand-in for the WebSocket manager: connected, and records each send."""

    def __init__(self) -> None:
        self.sent: list[UUID] = []

    def is_connected(self, device_id: UUID) -> bool:
        return True

    async def is_connected_redis(self, device_id: UUID) -> bool:
        return True

    async def send_dispatch(self, device_id: UUID, *a: Any, **kw: Any) -> bool:
        self.sent.append(device_id)
        return True


def _install_relay(monkeypatch: pytest.MonkeyPatch) -> _Relay:
    relay = _Relay()

    async def _manager(redis: Any) -> _Relay:
        return relay

    async def _redis() -> None:
        return None

    async def _workflow(*a: Any, **kw: Any) -> object:
        return object()

    async def _owned(*a: Any, **kw: Any) -> dict[str, Any]:
        return {"ws_session_id": 1}

    for module in (workflow_dispatcher, devices_endpoint):
        monkeypatch.setattr(module, "get_runner_websocket_manager", _manager)
        monkeypatch.setattr(module, "get_redis", _redis)
    monkeypatch.setattr(workflow_dispatcher, "get_accessible_workflow", _workflow)
    monkeypatch.setattr(devices_endpoint.coord_device, "get_owned_device", _owned)
    return relay


async def _through_the_workflows_door(caller: CoordCaller = CALLER) -> None:
    await dispatch_workflow_to_runner(
        cast(AsyncSession, _RefusingDb()),
        user_id=USER,
        workflow_id=uuid4(),
        target=DEVICE_A,
        caller=caller,
    )


async def _through_the_devices_door() -> None:
    await devices_endpoint.dispatch_to_device(
        request=Request(
            {
                "type": "http",
                "headers": [
                    (b"authorization", f"Bearer {BEARER}".encode()),
                    (b"x-qontinui-active-tenant", b"tenant-xyz"),
                ],
            }
        ),
        current_user=cast(Any, SimpleNamespace(id=USER)),
        device_id=DEVICE_A,
        payload=DispatchDeviceRequest(workflow_id=uuid4()),
    )


_DOORS = pytest.mark.parametrize(
    "door",
    [_through_the_workflows_door, _through_the_devices_door],
    ids=["workflows", "devices"],
)


@_DOORS
@pytest.mark.parametrize(
    ("answer", "code", "says"),
    [
        (
            PinIneligibleOutcome(
                device_id=DEVICE_A, reason="drained", detail="device a is drained"
            ),
            "runner_ineligible",
            "device a is drained",
        ),
        (
            UnavailableOutcome(reason="coord_unreachable"),
            "device_resolver_unavailable",
            "nothing was sent to it",
        ),
        (
            UnknownOutcome(raw_outcome="new_tag"),
            "device_resolver_unknown_outcome",
            "'new_tag'",
        ),
        (
            DrainUnreadableOutcome(),
            "drain_unreadable",
            "whether this runner is drained",
        ),
        # machine_bound never re-targets: another device is a broken answer.
        (
            ResolvedOutcome(device_id=DEVICE_B, via="pool"),
            "device_resolver_unavailable",
            "malformed_response",
        ),
    ],
    ids=["drained", "unavailable", "unknown", "drain_unreadable", "other_device"],
)
async def test_a_named_runner_coord_does_not_confirm_gets_nothing(
    monkeypatch: pytest.MonkeyPatch,
    door: Callable[[], Awaitable[None]],
    answer: Any,
    code: str,
    says: str,
) -> None:
    _install(monkeypatch, _Resolver(answer), {DEVICE_A: _row(DEVICE_A, ws=True)})
    relay = _install_relay(monkeypatch)

    with pytest.raises((DispatchError, HTTPException)) as err:
        await door()

    assert err.value.status_code == 503
    detail = cast(dict[str, Any], err.value.detail)
    assert detail["code"] == code
    assert says in detail["message"]
    # They DID choose one; telling them to is the automatic pick's advice.
    assert "Choose a runner explicitly" not in detail["message"]
    assert relay.sent == []


@_DOORS
async def test_a_named_runner_coord_confirms_is_sent_the_workflow(
    monkeypatch: pytest.MonkeyPatch, door: Callable[[], Awaitable[None]]
) -> None:
    resolver = _Resolver(_resolved(DEVICE_A, via="pin"))
    # A heartbeat the old web-side check called stale: coord decides now.
    _install(
        monkeypatch,
        resolver,
        {DEVICE_A: _row(DEVICE_A, ws=True, heartbeat_age_s=3600)},
    )
    relay = _install_relay(monkeypatch)

    await door()

    assert relay.sent == [DEVICE_A]
    (req,) = resolver.requests
    assert req.work_class == "machine_bound"
    assert req.preferred_device == DEVICE_A
    assert req.required_capabilities == []
    assert resolver.callers == [CALLER]


async def test_a_cron_fire_of_a_named_runner_does_not_ask_coord(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Not drain-aware yet: there is nobody to ask as, and asking anyway would
    refuse every schedule that names a runner. Phase 2 of plan
    2026-10-01-explicit-runner-dispatch-is-not-drain-aware replaces this."""
    resolver = _Resolver(UnavailableOutcome(reason="no_credential"))
    _install(monkeypatch, resolver, {DEVICE_A: _row(DEVICE_A, ws=True)})
    relay = _install_relay(monkeypatch)

    await _through_the_workflows_door(NO_CALLER)

    assert relay.sent == [DEVICE_A]
    assert resolver.requests == []


async def test_a_cron_fire_keeps_the_health_check(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _install(
        monkeypatch,
        _Resolver(UnavailableOutcome(reason="no_credential")),
        {DEVICE_A: _row(DEVICE_A, heartbeat_age_s=3600)},
    )
    relay = _install_relay(monkeypatch)

    with pytest.raises(DispatchError) as err:
        await _through_the_workflows_door(NO_CALLER)

    assert err.value.code == "runner_unhealthy"
    assert relay.sent == []


async def test_a_bearerless_request_for_a_named_runner_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def _by_id(db: Any, runner_id: UUID) -> SimpleNamespace:
        return _row(runner_id, ws=True)

    monkeypatch.setattr(workflow_dispatcher, "_get_runner_by_id", _by_id)
    relay = _install_relay(monkeypatch)

    with pytest.raises(DispatchError) as err:
        await _through_the_workflows_door(CoordCaller(bearer=None))

    assert err.value.detail["resolver_outcome"]["reason"] == "no_credential"
    assert relay.sent == []
