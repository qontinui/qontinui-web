"""The code-execution routes that ran code or opened project files stay deleted.

Plan ``2027-01-01-the-code-execution-file-routes-are-removed``, Phase 1. The
four ``/api/v1/code-execution/files/*`` routes and ``POST
/api/v1/code-execution/execute`` are gone. Project files are served by
``/api/v1/projects/{project_id}/files``, which checks the caller's access to the
project; ``tests/test_project_files_listing_access.py`` covers that check.

Re-adding a handler under ``/files`` or at ``/execute`` in
``endpoints/code_execution.py`` turns
``test_no_code_execution_file_route_is_served`` red.
"""

from __future__ import annotations

from typing import Any

import pytest
from fastapi.testclient import TestClient

PREFIX = "/api/v1/code-execution"
RETIRED_EXACT = f"{PREFIX}/execute"
RETIRED_PREFIX = f"{PREFIX}/files"

#: Served by the same router. If the walk stops seeing it, the walk is vacuous.
CONTROL_PATH = f"{PREFIX}/validate"


@pytest.fixture(scope="module")
def live_app() -> Any:
    from app.main import app

    return app


def _route_paths(routes: list[Any]) -> list[str]:
    paths: list[str] = []
    for route in routes:
        path = getattr(route, "path", None)
        if isinstance(path, str):
            paths.append(path)
        # A mounted sub-application or included router exposes its own routes.
        sub_routes = getattr(route, "routes", None)
        if sub_routes:
            prefix = path or ""
            paths.extend(prefix + p for p in _route_paths(list(sub_routes)))
    return paths


def _retired(paths: list[str]) -> list[str]:
    return sorted(
        p
        for p in paths
        if p in (RETIRED_EXACT, RETIRED_PREFIX) or p.startswith(RETIRED_PREFIX + "/")
    )


def test_no_code_execution_file_route_is_served(live_app: Any) -> None:
    served = _route_paths(list(live_app.routes))
    documented = list(live_app.openapi()["paths"])

    for source, paths in (("route table", served), ("OpenAPI document", documented)):
        assert CONTROL_PATH in paths, (
            f"control: {CONTROL_PATH} is not in the {source}, so finding no "
            "retired route there proves nothing"
        )
        assert _retired(paths) == [], f"a retired route is back in the {source}"


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("POST", RETIRED_EXACT),
        ("GET", f"{RETIRED_PREFIX}/list"),
        ("POST", f"{RETIRED_PREFIX}/validate"),
        ("POST", f"{RETIRED_PREFIX}/load"),
        ("POST", f"{RETIRED_PREFIX}/execute"),
    ],
)
def test_a_request_to_a_retired_route_is_not_found(
    live_app: Any, method: str, path: str
) -> None:
    # No ``with`` block: routing needs no lifespan (DB/Redis startup).
    client = TestClient(live_app, raise_server_exceptions=False)
    # 404, not 401 or 405: either would mean a route still owns the path.
    assert client.request(method, path, json={}).status_code == 404
