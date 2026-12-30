"""A 4xx is never labelled as a server failure, read off the real app.

``get_default_error_code`` answered ``INTERNAL_SERVER_ERROR`` for every status
it did not map, so a 405 — which Starlette raises itself, for any wrong method
on any path — reached the client as ``405 {"error": "INTERNAL_SERVER_ERROR"}``.
This test asks the booted application, through its real handler registration,
and names no symbol of the fix, so it can be run against the code before it.
"""

from __future__ import annotations

from fastapi.testclient import TestClient
from starlette.routing import Match, Route

from app.main import app

#: The route the defect was reported on; any other POST-only path will do.
_PREFERRED = "/api/v1/plan-library/{artifact_id}/edges"


def _concrete(path_format: str) -> str:
    """The path with every parameter filled in by a well-formed UUID."""
    parts = [
        "00000000-0000-4000-8000-000000000000" if part.startswith("{") else part
        for part in path_format.split("/")
    ]
    return "/".join(parts)


def _post_only_path() -> str | None:
    """A path where GET reaches one route, which has the path but not the method."""
    candidates = [
        route.path_format
        for route in app.routes
        if isinstance(route, Route) and route.methods == {"POST"}
    ]
    candidates.sort(key=lambda path_format: path_format != _PREFERRED)
    for path_format in candidates:
        path = _concrete(path_format)
        scope = {"type": "http", "method": "GET", "path": path, "headers": []}
        matches = [route.matches(scope)[0] for route in app.routes]
        if matches.count(Match.PARTIAL) == 1 and Match.FULL not in matches:
            return path
    return None


def test_a_wrong_method_is_not_a_server_error(test_client: TestClient) -> None:
    path = _post_only_path()
    assert path is not None, "the app has no path that only POST reaches"

    response = test_client.get(path)

    assert response.status_code == 405, f"{path}: {response.text}"
    assert response.headers["allow"] == "POST", path
    body = response.json()
    assert body["error"] == "METHOD_NOT_ALLOWED", path
    assert body["message"] == "Method Not Allowed", path
