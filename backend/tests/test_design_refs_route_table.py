"""What ``/api/v1/design-refs`` mounts, pinned for the split of its two files.

Plan ``2026-12-30-web-design-refs-routes-hold-rules-and-sql``: the route
module moves into services and then into a package of route modules. Every
move must leave these unchanged:

* ``test_design_refs_route_table`` — one line per mounted route (methods,
  path, name, response model, status code, sorted tags, route class, and the
  qualnames of every dependency FastAPI resolves for it) equals the committed
  fixture. The lines are sorted, because the package registers its routes in
  another order than the single file did. Regenerate after an INTENDED route
  change, and review the diff::

      UPDATE_DESIGN_REFS_ROUTE_TABLE=1 poetry run pytest tests/test_design_refs_route_table.py

* ``test_no_design_refs_route_shadows_another`` — FastAPI matches in
  registration order, so a pair where one route's pattern also matches another
  route's path would make that order matter. There is none.

* ``test_an_unknown_query_key_is_refused`` — every router of the package has
  to be built with ``StrictQueryRoute``; a plain ``APIRouter()`` ignores an
  unknown key in silence.
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient

from tests.test_operations_route_table import (
    _dependency_names,
    _methods,
    _shadow_pairs,
    _type_name,
)

PREFIX = "/api/v1/design-refs"
FIXTURE = Path(__file__).parent / "fixtures" / "design_refs_route_table.txt"
UPDATE_ENV = "UPDATE_DESIGN_REFS_ROUTE_TABLE"
REGEN_COMMAND = (
    f"{UPDATE_ENV}=1 poetry run pytest tests/test_design_refs_route_table.py"
)


def _routes() -> list[tuple[int, Any]]:
    """``(registration index, route)`` for every mounted design-refs route."""
    from app.main import app

    return [
        (index, route)
        for index, route in enumerate(app.routes)
        if isinstance(route, APIRoute) and route.path.startswith(PREFIX + "/")
    ]


def _route_line(route: APIRoute) -> str:
    return " ".join(
        [
            ",".join(_methods(route)),
            route.path,
            route.name,
            _type_name(route.response_model),
            str(route.status_code),
            f"tags={','.join(sorted(str(tag) for tag in route.tags))}",
            f"class={type(route).__name__}",
            f"[{', '.join(_dependency_names(route.dependant))}]",
        ]
    )


def test_design_refs_route_table() -> None:
    table = sorted(_route_line(route) for _, route in _routes())
    if os.environ.get(UPDATE_ENV) == "1":
        FIXTURE.write_text("\n".join(table) + "\n", encoding="utf-8", newline="\n")
    expected = FIXTURE.read_text(encoding="utf-8").splitlines()
    assert expected, f"{FIXTURE.name} is empty"
    missing = sorted(set(expected) - set(table))
    added = sorted(set(table) - set(expected))
    assert table == expected, (
        f"The mounted {PREFIX} route table differs from {FIXTURE.name}.\n"
        f"  in the fixture, not served: {missing}\n"
        f"  served, not in the fixture: {added}\n"
        "If the change is intended, regenerate and review the diff:\n"
        f"  {REGEN_COMMAND}"
    )


def test_no_design_refs_route_shadows_another() -> None:
    pairs = _shadow_pairs(_routes())
    assert not pairs, [(a[1].path, b[1].path) for a, b in pairs]


@pytest.mark.parametrize(
    "path",  # one GET per route module
    [
        "/sites",
        "/captures",
        "/capture-jobs",
        f"/examples/site/{UUID(int=0)}",
        "/ratings",
        "/principles",
        "/do-not-capture",
        "/vocab",
    ],
)
def test_an_unknown_query_key_is_refused(path: str) -> None:
    """The check runs before any dependency, so no database is needed."""
    from app.main import app

    resp = TestClient(app).get(f"{PREFIX}{path}", params={"not_a_filter": "x"})
    assert resp.status_code == 422, resp.text
    body = resp.json()
    assert body["error"] == "unknown_query_parameter", body
    assert body["unknown"] == ["not_a_filter"], body
