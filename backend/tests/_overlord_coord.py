"""A stand-in for coord, for the tests of the overlord's Activity page.

Only coord is replaced: :class:`Coord` answers as coord does and remembers what it
was asked. What becomes of the decisions is pinned in ``test_overlord_activity.py``.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from functools import partial
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import UUID

import httpx
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.deps import get_current_active_user_async
from app.api.v1.endpoints import overlord_activity
from app.api.v1.endpoints.operations import require_coord_tenant_member_target
from app.services import overlord_activity_reads, overlord_ledger
from tests._overlord import new_id

URL = "/api/v1/admin/coord/overlord/activity"
USER = UUID("44444444-4444-4444-4444-444444444444")
TENANT = UUID("11111111-1111-1111-1111-111111111111")
OTHER_TENANT = UUID("22222222-2222-2222-2222-222222222222")

LEDGER = "/coord/overlord/interventions"
PASSES = "/coord/overlord/passes"
PENDING = "/coord/agent-questions/pending"
NOTES = "/coord/findings"
COMPUTERS = "/coord/computers"
TITLES = "/coord/subprojects/by-sessions"

RealClient = httpx.AsyncClient


def ago(hours: float) -> datetime:
    return datetime.now(UTC) - timedelta(hours=hours)


def row(answer: str = "A", *, hours_ago: float = 1, **fields: Any) -> dict[str, Any]:
    """One decision as coord holds it, about a session of its own: its newest row.
    ``chain``: the rows before it, oldest first."""
    at = ago(hours_ago).isoformat()
    newest = {
        "intervention_id": new_id(),
        "session_id": None,
        "claude_code_session_id": new_id(),
        "observed_at": at,
        "recorded_at": at,
        "stop_class": answer,
        "mapped_class": answer,
        "verb": "leave",
        "mode": "live",
        "recorded_by_device_id": None,
        "inputs_unreadable": [],
        "evidence": {},
        "chain": [],
    }
    return newest | fields


def rows(number: int, *, hours_ago: float = 1, **fields: Any) -> list[dict[str, Any]]:
    """Newest first, a minute apart."""
    return [row(hours_ago=hours_ago + n / 60, **fields) for n in range(number)]


def _was_wrong(row: dict[str, Any]) -> bool:
    """Coord judges the whole chain."""
    return any(
        one.get("label_kind") == "false_finish"
        or one["evidence"].get("audit", {}).get("false_finish")
        for one in [*row["chain"], row]
    )


class Coord:
    """Coord with these decisions, newest first."""

    def __init__(
        self, rows: list[dict[str, Any]] | None = None, *, old: bool = False
    ) -> None:
        self.rows = rows or []
        #: True: a coord without the filters for a window. It refuses their names.
        self.old = old
        self.refusal = "invalid_overlord_intervention_body"
        self.requests: list[httpx.Request] = []
        #: How often the page at an offset still fails.
        self.broken: Counter[int] = Counter()
        #: Which other reads of the list fail every time.
        self.fails: Callable[[httpx.QueryParams], bool] = lambda asked: False
        #: Done once, after the page at an offset was served.
        self.then: dict[int, Callable[[], None]] = {}
        #: What the other doors answer: a body, or the status of a refusal.
        self.doors: dict[str, Any] = {
            PASSES: {"passes": []},
            PENDING: {"questions": []},
            NOTES: {"findings": [], "available": True, "next_cursor": None},
            COMPUTERS: {"computers": [], "unreported_devices": None},
            TITLES: {"items": {}, "missing": []},
        }

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        path, asked = request.url.path, request.url.params
        if path == LEDGER:
            return self._decisions(asked)
        answer = self.doors.get(path, 404)
        if callable(answer):
            answer = answer(asked)
        if isinstance(answer, int):
            return httpx.Response(answer, json={"error": "refused"})
        return httpx.Response(200, json=answer)

    def _decisions(self, asked: httpx.QueryParams) -> httpx.Response:
        new = ("observed_since", "evidence_keys", "history", "finish_counts")
        if self.old and any(name in asked for name in new):
            return httpx.Response(422, json={"error": self.refusal})
        offset, limit = int(asked["offset"]), int(asked["limit"])
        if self.broken[offset] > 0 or self.fails(asked):
            self.broken[offset] -= 1
            return httpx.Response(503, json={"error": "overloaded"})
        found = [row for row in self.rows if self._matches(row, asked)]
        served = [self._served(row, asked) for row in found[offset : offset + limit]]
        page: dict[str, Any] = {"interventions": served, "total_matching": len(found)}
        if asked.get("finish_counts") == "true":
            page["finish_counts"] = {
                "finish": 40,
                "audited": 10,
                "false_finish": 1,
                "unchecked_due": 20,
                "due_after_hours": 72,
                "last_audit_at": ago(2).isoformat(),
            }
        self.then.pop(offset, lambda: None)()
        return httpx.Response(200, json=page)

    @staticmethod
    def _matches(row: dict[str, Any], asked: httpx.QueryParams) -> bool:
        since = asked.get("observed_since")
        filters = ("session_id", "claude_code_session_id", "stop_class", "mode")
        return (
            (since is None or row["observed_at"] >= since)
            and all(row[name] == asked.get(name, row[name]) for name in filters)
            and (asked.get("wrong_finish") != "true" or _was_wrong(row))
        )

    def _served(self, row: dict[str, Any], asked: httpx.QueryParams) -> dict[str, Any]:
        """Its newest row; an older coord adds the chain, a newer one who judged."""
        newest = {name: value for name, value in row.items() if name != "chain"}
        chain = [*row["chain"], newest]
        keys = asked.get("evidence_keys")
        if keys is not None:
            newest["evidence"] = {
                key: value
                for key, value in row["evidence"].items()
                if key in keys.split(",")
            }
        if asked.get("history") != "false":
            newest = newest | {"history": chain}
        if not self.old:
            first = chain[0]["recorded_by_device_id"]
            newest = newest | {"judged_by_device_id": first}
        return newest

    def asked(self, path: str = LEDGER, **params: str) -> list[httpx.QueryParams]:
        """What a door was asked, where the request carried these filters."""
        return [
            request.url.params
            for request in self.requests
            if request.url.path == path
            and params.items() <= dict(request.url.params).items()
        ]


@contextmanager
def new_process() -> Iterator[MagicMock]:
    """Nothing is kept yet, and web has its service credential."""
    for kept in (
        overlord_activity._answers,
        overlord_ledger.older_coord,
        overlord_activity_reads.computers,
        overlord_activity_reads.titles,
    ):
        kept.clear()
    account = MagicMock()
    account._headers = AsyncMock(
        side_effect=lambda user: {
            "Authorization": "Bearer service-token",
            "X-Qontinui-User-Id": user,
        }
    )
    with patch("app.api.v1.endpoints.overlord_labels.coord_service_account", account):
        yield account


def app_of(tenant: UUID | None = TENANT) -> FastAPI:
    """The route for a member of ``tenant``; None: with the real gate."""
    app = FastAPI()
    app.include_router(overlord_activity.router, prefix="/api/v1/admin/coord/overlord")
    app.dependency_overrides[get_current_active_user_async] = lambda: MagicMock(
        id=USER, is_superuser=False
    )
    if tenant is not None:
        app.dependency_overrides[require_coord_tenant_member_target] = lambda: tenant
    return app


def answering(coord: Callable[[httpx.Request], Any]) -> Any:
    client = partial(RealClient, transport=httpx.MockTransport(coord))
    return patch("app.api.v1.endpoints.overlord_activity.httpx.AsyncClient", client)


def ask(coord: Coord, query: str = "", *, tenant: UUID = TENANT) -> httpx.Response:
    with answering(coord):
        return TestClient(app_of(tenant)).get(f"{URL}{query}")


def answer_of(coord: Coord, query: str = "", **tenant: UUID) -> dict[str, Any]:
    resp = ask(coord, query, **tenant)
    assert resp.status_code == 200, resp.json()
    answer: dict[str, Any] = resp.json()
    return answer
