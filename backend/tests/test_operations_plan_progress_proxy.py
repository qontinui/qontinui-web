"""How far a plan got: the two reads, as a browser gets them.

``GET /operations/plans/progress`` and ``GET /operations/plans/{slug}/progress``
ask coord. To each plan of the list the first adds what the plan library says.

Every test goes through the production router with the production error
handlers, because two of the rules live there. ``/plans/progress`` must win over
``/plans/{slug}``, which would take "progress" for the name of a plan. And a
refusal of coord must reach the browser with its fields.

Coord is a mocked HTTP client. The library is mocked as well, except in the
last class, which reads real documents.
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from fastapi.testclient import TestClient
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.core.config import settings
from app.models.organization import Organization
from app.models.work_artifact import WorkArtifact

PLANS = "/api/v1/operations/plans"
A_PLAN = "2026-12-30-a-plan"
THE_LIST = "/progress"
ONE_PLAN = f"/{A_PLAN}/progress"
BOTH = pytest.mark.parametrize("path", [THE_LIST, ONE_PLAN])

TENANT_ID = UUID("7d1e5b8a-3c2f-4a6e-9b0d-1f2e3a4b5c6d")
BEARER = "what-the-caller-signed-in-with"

_SERVICE = "app.services.plan_document_status"
_SOMEBODY = SimpleNamespace(id=uuid4())


def _answer(body: object, status_code: int = 200) -> httpx.Response:
    """An answer of coord."""
    return httpx.Response(status_code, content=json.dumps(body))


def _list_of(*plans: str) -> dict[str, Any]:
    """Coord's list, cut down to what these tests look at."""
    return {
        "generated_at": "2027-01-02T06:00:00Z",
        "view": "stopped",
        "total": len(plans),
        "truncated": False,
        "plans": [{"slug": plan, "status": "in_progress"} for plan in plans],
    }


def _one(plan: str) -> dict[str, Any]:
    """Coord's answer about one plan, cut down in the same way."""
    return {
        "generated_at": "2027-01-02T06:00:00Z",
        "slug": plan,
        "class": {"state": "read", "class": "stopped", "rule": "Nothing starts it."},
        "sessions": {"state": "could_not_read", "reason": "timed out"},
    }


@pytest.fixture(scope="module")
def production_app() -> FastAPI:
    """The router and the error handlers that ``app/main.py`` uses."""
    from app.api.v1.api import api_router
    from app.middleware.error_handler import (
        http_exception_handler,
        validation_exception_handler,
    )

    app = FastAPI()
    app.add_exception_handler(
        StarletteHTTPException,
        http_exception_handler,  # type: ignore[arg-type]
    )
    app.add_exception_handler(
        RequestValidationError,
        validation_exception_handler,  # type: ignore[arg-type]
    )
    app.include_router(api_router, prefix="/api/v1")
    return app


@dataclass
class _Exchange:
    """One request: the answer, and what happened behind it."""

    response: httpx.Response
    coord_client_class: MagicMock
    library: AsyncMock
    #: "commit", "coord" and "library", in the order in which they happened.
    steps: list[str]

    @property
    def coord(self) -> MagicMock:
        """The client that coord was asked with."""
        client: MagicMock = self.coord_client_class.return_value
        return client

    @property
    def asked(self) -> tuple[str, dict[str, Any] | None]:
        """What coord was asked, once: the path and the parameters."""
        [call] = self.coord.get.await_args_list
        return call.args[0].removeprefix(settings.COORD_URL), call.kwargs["params"]


def _get(
    app: FastAPI,
    path: str,
    coord_says: httpx.Response | Exception,
    *,
    library_has: Mapping[str, str] | Exception | None = None,
    user: object | None = _SOMEBODY,
) -> _Exchange:
    """Ask for ``/plans<path>`` as a signed-in caller."""
    from app.api.coord_proxy import _caller_bearer, get_tenant_id
    from app.api.deps import get_async_db, get_audit_actor_user_optional

    steps: list[str] = []

    async def tenant() -> UUID:
        # Async, because the bearer is kept in a context variable. A plain
        # function would run in a thread and set it there.
        _caller_bearer.set(BEARER)
        return TENANT_ID

    async def commit() -> None:
        steps.append("commit")

    async def coord_get(url: str, **_: Any) -> httpx.Response:
        steps.append("coord")
        if isinstance(coord_says, Exception):
            raise coord_says
        return coord_says

    async def query(
        db: object, *, org_id: UUID | None, slugs: list[str], kind: str
    ) -> dict[str, str]:
        steps.append("library")
        if isinstance(library_has, Exception):
            raise library_has
        has = library_has or {}
        return {plan: has[plan] for plan in slugs if plan in has}

    app.dependency_overrides = {
        get_tenant_id: tenant,
        get_async_db: lambda: SimpleNamespace(commit=commit),
        get_audit_actor_user_optional: lambda: user,
    }
    library = AsyncMock(side_effect=query)
    # The library holds documents, if perhaps none for the plans asked for.
    documents = AsyncMock(return_value=3)
    with (
        patch("app.api.v1.endpoints.operations.httpx.AsyncClient") as client_class,
        patch(
            f"{_SERVICE}.resolve_personal_organization",
            AsyncMock(return_value=SimpleNamespace(id=uuid4())),
        ),
        patch(f"{_SERVICE}.crud.latest_status_by_work_unit_slug", library),
        patch(f"{_SERVICE}.crud.count_artifacts", documents),
    ):
        client = client_class.return_value
        client.__aenter__ = AsyncMock(return_value=client)
        client.__aexit__ = AsyncMock(return_value=False)
        client.get = AsyncMock(side_effect=coord_get)
        response = TestClient(app).get(f"{PLANS}{path}")
    return _Exchange(response, client_class, library, steps)


class TestWhatCoordIsAsked:
    def test_for_the_list(self, production_app: FastAPI) -> None:
        got = _get(production_app, THE_LIST, _answer(_list_of()))
        assert got.response.status_code == 200
        # No parameters. Coord's own defaults apply, not a copy of them.
        assert got.asked == ("/coord/work-units/progress", None)

    @pytest.mark.parametrize(
        ("query", "name", "value"),
        [
            ("view=needs_operator", "view", "needs_operator"),
            ("group=one_phase_left", "group", "one_phase_left"),
            ("slugs=2026-12-30-a,2026-12-31-b", "slugs", "2026-12-30-a,2026-12-31-b"),
            ("limit=50", "limit", 50),
            ("offset=100", "offset", 100),
            # Zero is a value. A test for truth would drop it.
            ("limit=0", "limit", 0),
            ("offset=0", "offset", 0),
        ],
    )
    def test_each_parameter_reaches_coord_and_nothing_else_does(
        self, production_app: FastAPI, query: str, name: str, value: object
    ) -> None:
        got = _get(production_app, f"{THE_LIST}?{query}", _answer(_list_of()))
        assert got.response.status_code == 200
        assert got.asked == ("/coord/work-units/progress", {name: value})

    def test_several_parameters_reach_coord_together(
        self, production_app: FastAPI
    ) -> None:
        got = _get(
            production_app,
            f"{THE_LIST}?view=stopped&group=no_phases&limit=50&offset=100",
            _answer(_list_of()),
        )
        assert got.asked == (
            "/coord/work-units/progress",
            {"view": "stopped", "group": "no_phases", "limit": 50, "offset": 100},
        )

    def test_a_value_that_coord_will_refuse_is_still_coords_to_refuse(
        self, production_app: FastAPI
    ) -> None:
        got = _get(production_app, f"{THE_LIST}?view=all&limit=-1", _answer(_list_of()))
        assert got.asked[1] == {"view": "all", "limit": -1}

    def test_progress_is_not_taken_for_the_name_of_a_plan(
        self, production_app: FastAPI
    ) -> None:
        """With the two routes the other way round, ``/plans/{slug}`` answers.

        It asks coord for the very same path. Only what it leaves out tells
        them apart: the parameters, and the library's word in every row.
        """
        got = _get(
            production_app,
            f"{THE_LIST}?view=stopped",
            _answer(_list_of(A_PLAN)),
            library_has={A_PLAN: "VETTED"},
        )
        assert got.asked == ("/coord/work-units/progress", {"view": "stopped"})
        assert got.response.json()["plans"][0]["document_status"] == "VETTED"

    def test_for_one_plan(self, production_app: FastAPI) -> None:
        got = _get(production_app, ONE_PLAN, _answer(_one(A_PLAN)))
        assert got.response.status_code == 200
        assert got.asked == (f"/coord/work-units/{A_PLAN}/progress", None)

    @BOTH
    def test_coord_has_twenty_five_seconds(
        self, production_app: FastAPI, path: str
    ) -> None:
        """The usual limit is five. The list takes coord longer."""
        got = _get(production_app, path, _answer({}))
        assert got.coord_client_class.call_args.kwargs["timeout"] == httpx.Timeout(
            25.0, connect=5.0
        )

    @BOTH
    def test_coord_is_asked_as_the_caller(
        self, production_app: FastAPI, path: str
    ) -> None:
        got = _get(production_app, path, _answer({}))
        headers = got.coord.get.await_args.kwargs["headers"]
        assert headers["Authorization"] == f"Bearer {BEARER}"

    @pytest.mark.parametrize(
        ("path", "body", "steps"),
        [
            (THE_LIST, _list_of(A_PLAN), ["commit", "coord", "library"]),
            (ONE_PLAN, _one(A_PLAN), ["commit", "coord"]),
        ],
    )
    def test_no_database_connection_waits_for_coord(
        self, production_app: FastAPI, path: str, body: object, steps: list[str]
    ) -> None:
        """Looking up the caller took one. It goes back before coord is asked."""
        got = _get(production_app, path, _answer(body))
        assert got.steps == steps


class TestWhatIsRefusedBeforeCoordIsAsked:
    @pytest.mark.parametrize("name", ["a%2Fb", "a%20b", "a%3Fb", "a%23b", "%2E%2E"])
    def test_a_name_that_the_route_does_not_take(
        self, production_app: FastAPI, name: str
    ) -> None:
        """A slash, ``?``, ``#`` and ``..`` would make it another path at coord.

        A space would not. ``PlanSlug`` refuses it all the same, here as on
        ``GET /plans/{slug}``.
        """
        got = _get(production_app, f"/{name}/progress", _answer(_one(A_PLAN)))
        # With a slash in it the path is another one, which does not exist.
        assert got.response.status_code == (404 if name == "a%2Fb" else 422)
        got.coord.get.assert_not_awaited()

    @pytest.mark.parametrize(
        ("path", "unknown"),
        [(f"{THE_LIST}?veiw=stopped", "veiw"), (f"{ONE_PLAN}?view=stopped", "view")],
    )
    def test_a_parameter_that_the_route_does_not_have(
        self, production_app: FastAPI, path: str, unknown: str
    ) -> None:
        """Ignored, it would give a list that looks like the one asked for."""
        got = _get(production_app, path, _answer({}))
        assert got.response.status_code == 422
        assert got.response.json()["error"] == "unknown_query_parameter"
        assert got.response.json()["unknown"] == [unknown]
        got.coord.get.assert_not_awaited()

    @pytest.mark.parametrize("query", ["limit=many", "offset=1.5"])
    def test_a_number_that_is_none(self, production_app: FastAPI, query: str) -> None:
        got = _get(production_app, f"{THE_LIST}?{query}", _answer(_list_of()))
        assert got.response.status_code == 422
        got.coord.get.assert_not_awaited()

    @BOTH
    def test_a_caller_who_is_not_signed_in(
        self, production_app: FastAPI, path: str
    ) -> None:
        production_app.dependency_overrides = {}
        with patch("app.api.v1.endpoints.operations.httpx.AsyncClient") as client_class:
            response = TestClient(production_app).get(f"{PLANS}{path}")
        assert response.status_code == 401
        client_class.assert_not_called()


class TestWhenCoordDoesNotAnswerWell:
    @BOTH
    def test_a_refusal_arrives_with_its_fields(
        self, production_app: FastAPI, path: str
    ) -> None:
        refusal = {
            "error": "invalid_query_parameter",
            "parameter": "view",
            "detail": "there is no view named all",
            "accepted": ["stopped", "ends_without_restart", "needs_operator"],
            "route": "/coord/work-units/progress",
        }
        got = _get(production_app, path, _answer(refusal, 400))
        assert got.response.status_code == 400
        body = got.response.json()
        assert {field: body.get(field) for field in refusal} == refusal
        got.library.assert_not_awaited()

    @pytest.mark.parametrize(
        ("coord_says", "status_code"),
        [
            (_answer({"error": "work_unit_not_found"}, 404), 404),
            # A coord that does not have the two reads yet.
            (httpx.Response(404), 404),
            (httpx.Response(500, text="it broke"), 500),
            (httpx.ConnectError("refused"), 502),
            (httpx.ReadTimeout("too slow"), 504),
            # Coord restarts while it answers, or something before it answers.
            (httpx.ReadError("reset"), 502),
            (httpx.RemoteProtocolError("closed without an answer"), 502),
            (httpx.Response(200, text="<html>maintenance</html>"), 502),
            (httpx.Response(200), 502),
        ],
        ids=[
            "no-such-plan",
            "no-such-route",
            "broken",
            "unreachable",
            "too-slow",
            "reset",
            "cut-off",
            "no-json",
            "no-body",
        ],
    )
    @BOTH
    def test_a_failure_stays_what_it_is(
        self,
        production_app: FastAPI,
        path: str,
        coord_says: httpx.Response | Exception,
        status_code: int,
    ) -> None:
        got = _get(production_app, path, coord_says)
        assert got.response.status_code == status_code
        got.library.assert_not_awaited()


class TestTheLibrarysWord:
    def test_every_row_of_the_list_has_it(self, production_app: FastAPI) -> None:
        got = _get(
            production_app,
            THE_LIST,
            _answer(_list_of("known", "unknown", "without-a-status")),
            library_has={"known": "SHIPPED 2026-12-30", "without-a-status": ""},
        )
        body = got.response.json()
        assert body["document_status_read"] is True
        assert [(row["slug"], row["document_status"]) for row in body["plans"]] == [
            ("known", "SHIPPED 2026-12-30"),
            ("unknown", None),
            ("without-a-status", ""),
        ]
        # One query for all rows.
        [query] = got.library.await_args_list
        assert query.kwargs["slugs"] == ["known", "unknown", "without-a-status"]

    def test_the_answer_about_one_plan_is_coords_alone(
        self, production_app: FastAPI
    ) -> None:
        """``GET /plans/{slug}`` has the word, and the page reads that as well."""
        got = _get(
            production_app,
            ONE_PLAN,
            _answer(_one(A_PLAN)),
            library_has={A_PLAN: "VETTED"},
        )
        assert got.response.json() == _one(A_PLAN)
        got.library.assert_not_awaited()

    @pytest.mark.parametrize(
        "why",
        [{"user": None}, {"library_has": RuntimeError("statement timeout")}],
        ids=["no-user", "the-query-fails"],
    )
    def test_a_library_that_cannot_be_read_costs_only_its_own_word(
        self, production_app: FastAPI, why: dict[str, Any]
    ) -> None:
        the_list = _get(production_app, THE_LIST, _answer(_list_of("a", "b")), **why)
        assert the_list.response.status_code == 200
        expected = _list_of("a", "b")
        for row in expected["plans"]:
            row["document_status"] = None
        assert the_list.response.json() == {**expected, "document_status_read": False}

    def test_an_empty_list_stays_empty(self, production_app: FastAPI) -> None:
        got = _get(production_app, THE_LIST, _answer(_list_of()))
        assert got.response.json() == {**_list_of(), "document_status_read": True}

    def test_a_row_of_another_shape_is_left_alone(
        self, production_app: FastAPI
    ) -> None:
        rows = ["a name", None, {"title": "no name"}, {"slug": "known"}]
        got = _get(
            production_app,
            THE_LIST,
            _answer({"plans": rows}),
            library_has={"known": "VETTED"},
        )
        assert got.response.json() == {
            "plans": [
                "a name",
                None,
                {"title": "no name", "document_status": None},
                {"slug": "known", "document_status": "VETTED"},
            ],
            "document_status_read": True,
        }

    @pytest.mark.parametrize(
        ("path", "body"),
        [
            *((THE_LIST, body) for body in (None, [], "soon", {}, {"plans": {}})),
            *((ONE_PLAN, body) for body in (None, [], "soon", {}, {"slug": 7})),
        ],
    )
    def test_an_answer_of_another_shape_is_handed_on(
        self, production_app: FastAPI, path: str, body: object
    ) -> None:
        got = _get(production_app, path, _answer(body))
        assert got.response.status_code == 200
        assert got.response.json() == body
        got.library.assert_not_awaited()


@pytest.mark.asyncio
class TestWithRealDocuments:
    """From the route to the rows: the caller, the organization, the query."""

    async def test_the_list_gives_the_word_of_the_newest_document(
        self,
        production_app: FastAPI,
        async_db_session: AsyncSession,
        test_user: Any,
    ) -> None:
        from app.api.coord_proxy import get_tenant_id
        from app.api.deps import get_async_db, get_audit_actor_user_optional

        plan, unknown = f"known-{uuid4().hex[:10]}", f"unknown-{uuid4().hex[:10]}"
        own = Organization(
            id=uuid4(),
            name="A personal organization",
            slug=f"personal-{uuid4().hex[:10]}",
            owner_id=test_user.id,
            settings={"is_personal": True},
        )
        async_db_session.add(own)
        await async_db_session.flush()
        async_db_session.add_all(
            WorkArtifact(
                organization_id=own.id,
                kind="plan",
                slug=plan,
                work_unit_slug=plan,
                title=plan,
                status=status,
                body="",
                content_sha256="0" * 64,
                source_repo=repo,
                created_at=created_at,
                updated_at=datetime(2026, 12, 30, tzinfo=UTC),
            )
            for repo, status, created_at in (
                ("repo-a", "SHIPPED 2026-12-30", datetime(2026, 12, 30, tzinfo=UTC)),
                ("repo-b", "DRAFT", datetime(2026, 12, 2, tzinfo=UTC)),
            )
        )
        await async_db_session.flush()
        production_app.dependency_overrides = {
            get_tenant_id: lambda: TENANT_ID,
            get_async_db: lambda: async_db_session,
            get_audit_actor_user_optional: lambda: test_user,
        }

        # Made before the patch, which replaces this class for everybody.
        browser = httpx.AsyncClient(
            transport=httpx.ASGITransport(app=production_app), base_url="http://test"
        )
        with patch("app.api.v1.endpoints.operations.httpx.AsyncClient") as client_class:
            client = client_class.return_value
            client.__aenter__ = AsyncMock(return_value=client)
            client.__aexit__ = AsyncMock(return_value=False)
            client.get = AsyncMock(return_value=_answer(_list_of(plan, unknown)))
            async with browser:
                the_list = (await browser.get(f"{PLANS}/progress")).json()

        assert the_list["document_status_read"] is True
        assert [row["document_status"] for row in the_list["plans"]] == [
            "SHIPPED 2026-12-30",
            None,
        ]
