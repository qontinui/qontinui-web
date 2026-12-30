"""The account-workspaces proxy: who may call it, what it forwards, what it reports.

Plan ``2026-11-07-pair-a-runner-once-to-the-account-and-reach-every-tenant``
Phase 3. The routes are entered through the production ``api_router`` and the
production ``HTTPException`` handler, and coord is an ``httpx.MockTransport``, so
the requests asserted on are the ones httpx would really send.

Properties pinned:

1. any active signed-in user may call; nobody else may;
2. the caller's bearer goes to coord, and nothing in the request can name an
   operator, user or device;
3. coord's typed refusals keep their status and body;
4. an answer that is not coord's documented one is an error, never an empty list;
5. a PUT coord may have applied says ``outcome: unknown``; one it cannot have
   applied says ``not_applied``.
"""

from __future__ import annotations

import functools
import json
from collections.abc import Callable, Iterator
from typing import Any
from unittest.mock import MagicMock
from uuid import uuid4

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.api.deps import get_current_active_user_async
from app.api.v1.api import api_router
from app.core.config import settings
from app.middleware.error_handler import http_exception_handler

COORD_URL = f"{settings.COORD_URL}/coord/me/tenant-consents"
URL = "/api/v1/operations/coord/me/tenant-consents"
TENANT = "7d1e5b8a-3c2f-4a6e-9b0d-1f2e3a4b5c6d"
OTHER_TENANT = "8e2f6c9b-4d30-4b7f-8c1e-2a3f4b5c6d7e"
DEVICE = "11111111-1111-4111-8111-111111111111"
BEARER = "Bearer member-access"
AT = "2026-12-01T10:00:00Z"

LISTING: dict[str, Any] = {
    "operator_id": "99999999-9999-4999-8999-999999999999",
    "tenants": [
        {
            "tenant_id": TENANT,
            "slug": "acme",
            "display_name": "Acme Ops",
            "state": "awaiting_acceptance",
            "accepted_at": None,
            "accepted_via": None,
            "withdrawn_at": None,
            "devices": [
                {
                    "device_id": DEVICE,
                    "name": "studio",
                    "paired": True,
                    "bound": False,
                    "connected": False,
                    "unbound_reason": "owner_declined",
                    "bindable": False,
                    "autobind": "account",
                }
            ],
        }
    ],
}
WRITTEN: dict[str, Any] = {
    "tenant_id": TENANT,
    "state": "withdrawn",
    "accepted_at": AT,
    "accepted_via": "web",
    "withdrawn_at": AT,
    "unbound_device_ids": [DEVICE],
    "still_home_device_ids": [DEVICE],
}

Answer = httpx.Response | Exception


class Coord:
    """Coord behind ``httpx``: one scripted answer, and every request it saw."""

    def __init__(self) -> None:
        self.answer: Answer = httpx.Response(200, json=LISTING)
        self.requests: list[httpx.Request] = []

    def handle(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if isinstance(self.answer, Exception):
            raise self.answer
        return self.answer


@pytest.fixture
def coord(monkeypatch: pytest.MonkeyPatch) -> Coord:
    stub = Coord()
    real_client = httpx.AsyncClient

    def _client(**kwargs: Any) -> httpx.AsyncClient:
        return real_client(transport=httpx.MockTransport(stub.handle), **kwargs)

    monkeypatch.setattr(
        "app.api.v1.endpoints.account_workspaces.httpx.AsyncClient", _client
    )
    return stub


@functools.cache
def _app() -> FastAPI:
    """The production router. Built once: it is large, and holds no state here."""
    app = FastAPI()
    app.include_router(api_router, prefix="/api/v1")
    app.add_exception_handler(StarletteHTTPException, http_exception_handler)  # type: ignore[arg-type]
    return app


@pytest.fixture
def member() -> Iterator[TestClient]:
    """A signed-in member who is an admin of nothing.

    Only the sign-in dependency is overridden. Were a route to gain a tenant or
    admin dependency, that would run for real, ask coord who this is, and fail.
    """
    app = _app()
    user = MagicMock(id=uuid4(), is_active=True, is_superuser=False)
    app.dependency_overrides[get_current_active_user_async] = lambda: user
    with TestClient(app, headers={"Authorization": BEARER}) as client:
        yield client
    app.dependency_overrides.clear()


Send = Callable[[TestClient], httpx.Response]


def _get(client: TestClient) -> httpx.Response:
    return client.get(URL)


def _put(client: TestClient) -> httpx.Response:
    return client.put(f"{URL}/{TENANT}", json={"accepted": False})


BOTH = pytest.mark.parametrize("send", [_get, _put], ids=["get", "put"])


class TestWhoMayCall:
    def test_a_member_who_administers_nothing_reads_and_writes(
        self, member: TestClient, coord: Coord
    ) -> None:
        assert _get(member).status_code == 200
        coord.answer = httpx.Response(200, json=WRITTEN)
        assert _put(member).status_code == 200
        # One coord call each: nobody asked coord which tenant or role this is.
        assert [(r.method, str(r.url)) for r in coord.requests] == [
            ("GET", COORD_URL),
            ("PUT", f"{COORD_URL}/{TENANT}"),
        ]

    @BOTH
    def test_an_unauthenticated_caller_is_refused_before_coord(
        self, coord: Coord, send: Send
    ) -> None:
        with TestClient(_app()) as anonymous:
            assert send(anonymous).status_code == 401
        assert coord.requests == []


class TestWhatIsForwarded:
    @pytest.mark.parametrize("accepted", [True, False])
    def test_the_callers_bearer_and_the_choice_alone(
        self, member: TestClient, coord: Coord, accepted: bool
    ) -> None:
        coord.answer = httpx.Response(200, json=WRITTEN)
        member.put(
            f"{URL}/{TENANT}?operator_id={uuid4()}",
            json={"accepted": accepted},
            headers={
                "X-Qontinui-Active-Tenant": OTHER_TENANT,
                "X-Qontinui-User-Id": str(uuid4()),
            },
        )
        (sent,) = coord.requests
        assert str(sent.url) == f"{COORD_URL}/{TENANT}"
        assert sent.headers["authorization"] == BEARER
        assert not [h for h in sent.headers if h.startswith("x-qontinui")]
        assert json.loads(sent.content) == {"accepted": accepted}

    @pytest.mark.parametrize(
        "body",
        [
            {"accepted": True, "operator_id": str(uuid4())},
            {"accepted": True, "user_id": str(uuid4())},
            {"accepted": True, "device_id": DEVICE},
            {"accepted": True, "via": "backfill"},
            {"accepted": "yes"},
            {"accepted": 1},
            {},
        ],
    )
    def test_any_other_body_is_refused_before_coord(
        self, member: TestClient, coord: Coord, body: dict[str, Any]
    ) -> None:
        assert member.put(f"{URL}/{TENANT}", json=body).status_code == 422
        assert coord.requests == []

    def test_a_tenant_that_is_not_a_uuid_is_refused_before_coord(
        self, member: TestClient, coord: Coord
    ) -> None:
        resp = member.put(f"{URL}/acme", json={"accepted": True})
        assert resp.status_code == 422
        assert coord.requests == []


class TestWhatComesBack:
    def test_the_listing_without_the_operator_id(
        self, member: TestClient, coord: Coord
    ) -> None:
        assert _get(member).json() == {"tenants": LISTING["tenants"]}

    def test_the_write_with_both_device_lists(
        self, member: TestClient, coord: Coord
    ) -> None:
        coord.answer = httpx.Response(200, json=WRITTEN)
        assert _put(member).json() == WRITTEN

    @BOTH
    @pytest.mark.parametrize(
        ("status", "error"),
        [
            (401, "invalid operator token"),
            (403, "non_interactive_write_forbidden"),
        ],
    )
    def test_a_refusal_with_only_an_error_keeps_its_status_and_body(
        self, member: TestClient, coord: Coord, send: Send, status: int, error: str
    ) -> None:
        coord.answer = httpx.Response(status, json={"error": error})
        resp = send(member)
        assert resp.status_code == status
        assert resp.json()["error"] == error

    @BOTH
    @pytest.mark.parametrize(
        ("status", "code"),
        [
            (403, "account_credential_required"),
            (403, "tenant_membership_required"),
            (409, "membership_start_unknown"),
            (409, "membership_changed"),
            (503, "account_consent_unavailable"),
        ],
    )
    def test_a_typed_refusal_keeps_its_status_and_body(
        self, member: TestClient, coord: Coord, send: Send, status: int, code: str
    ) -> None:
        coord.answer = httpx.Response(
            status, json={"error": code, "code": code, "hint": "what to do"}
        )
        resp = send(member)
        body = resp.json()
        assert resp.status_code == status
        assert (body["error"], body["code"], body["hint"]) == (code, code, "what to do")
        assert "outcome" not in body

    @BOTH
    def test_a_bare_401_stays_a_401(
        self, member: TestClient, coord: Coord, send: Send
    ) -> None:
        coord.answer = httpx.Response(401)
        assert send(member).status_code == 401


def _assert_unknown(resp: httpx.Response, status: int, error: str) -> dict[str, Any]:
    body: dict[str, Any] = resp.json()
    assert (resp.status_code, body["error"]) == (status, error)
    assert "tenants" not in body
    return body


class TestAnAnswerThatIsNotCoords:
    @BOTH
    @pytest.mark.parametrize(
        "answer",
        [
            httpx.Response(404, json={"error": "no_such_route", "did_you_mean": []}),
            httpx.Response(404, text="<html>not found</html>"),
            httpx.Response(405),
        ],
    )
    def test_a_coord_without_the_route_is_unknown(
        self, member: TestClient, coord: Coord, send: Send, answer: httpx.Response
    ) -> None:
        coord.answer = answer
        body = _assert_unknown(send(member), 503, "account_consent_route_missing")
        assert body.get("outcome") == ("not_applied" if send is _put else None)

    @BOTH
    @pytest.mark.parametrize(
        "answer",
        [
            httpx.Response(200, text="<html>sign in to the wifi</html>"),
            httpx.Response(200, content=b""),
            httpx.Response(200, json={}),
            httpx.Response(200, json=[]),
            httpx.Response(200, json=None),
            httpx.Response(200, json={"tenants": None}),
            httpx.Response(200, json={"tenants": [{"slug": "acme"}]}),
            httpx.Response(302, headers={"location": "https://elsewhere.example"}),
            httpx.Response(403, text="<html>blocked</html>"),
            httpx.Response(502, text="<html>bad gateway</html>"),
            httpx.Response(504, json={"message": "Endpoint request timed out"}),
        ],
    )
    def test_garbage_is_unknown_never_an_empty_list(
        self, member: TestClient, coord: Coord, send: Send, answer: httpx.Response
    ) -> None:
        coord.answer = answer
        body = _assert_unknown(send(member), 502, "coord_answer_unreadable")
        assert body.get("outcome") == ("unknown" if send is _put else None)

    def test_an_answer_about_another_workspace_is_unknown(
        self, member: TestClient, coord: Coord
    ) -> None:
        coord.answer = httpx.Response(200, json={**WRITTEN, "tenant_id": OTHER_TENANT})
        body = _assert_unknown(_put(member), 502, "coord_answer_unreadable")
        assert body["outcome"] == "unknown"


class TestCoordDoesNotAnswer:
    @BOTH
    @pytest.mark.parametrize(
        ("raised", "status"),
        [(httpx.ReadTimeout("slow"), 504), (httpx.ReadError("reset"), 502)],
    )
    def test_a_lost_answer_leaves_a_put_unknown(
        self,
        member: TestClient,
        coord: Coord,
        send: Send,
        raised: Exception,
        status: int,
    ) -> None:
        coord.answer = raised
        body = _assert_unknown(send(member), status, "coord_answer_lost")
        assert body.get("outcome") == ("unknown" if send is _put else None)
        # Never re-sent from here.
        assert len(coord.requests) == 1

    @BOTH
    @pytest.mark.parametrize(
        ("raised", "status"),
        [(httpx.ConnectError("refused"), 502), (httpx.ConnectTimeout("slow"), 504)],
    )
    def test_a_request_never_sent_was_not_applied(
        self,
        member: TestClient,
        coord: Coord,
        send: Send,
        raised: Exception,
        status: int,
    ) -> None:
        coord.answer = raised
        body = _assert_unknown(send(member), status, "coord_unreachable")
        assert body.get("outcome") == ("not_applied" if send is _put else None)

    @pytest.mark.parametrize(
        ("status", "code"),
        [(500, "internal"), (503, "account_consent_outcome_unknown")],
    )
    def test_a_5xx_that_may_have_been_saved_leaves_a_put_unknown(
        self, member: TestClient, coord: Coord, status: int, code: str
    ) -> None:
        coord.answer = httpx.Response(status, json={"error": code})
        body = _assert_unknown(_put(member), status, code)
        assert body["outcome"] == "unknown"

    def test_a_failure_before_the_save_is_not_called_unknown(
        self, member: TestClient, coord: Coord
    ) -> None:
        coord.answer = httpx.Response(
            503, json={"error": "account_consent_unavailable"}
        )
        resp = _put(member)
        assert resp.status_code == 503
        assert "outcome" not in resp.json()
