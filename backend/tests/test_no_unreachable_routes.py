"""Every mounted route can be reached.

``POST /projects/{id}/images/upload`` was mounted twice, so the handler that
recorded the image never ran; an S3-key delete shadowed the delete by image id.
Both answered 200, so nothing but the route table shows it. There is no
baseline list: a new unreachable route is fixed by order or removal.
"""

from __future__ import annotations

from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.routing import APIRoute, APIWebSocketRoute

from tests._route_shadow import describe, duplicate_pairs, sample_paths, shadow_pairs


def _routes(app: FastAPI) -> list[tuple[int, Any]]:
    return [
        (index, route)
        for index, route in enumerate(app.routes)
        if isinstance(route, APIRoute | APIWebSocketRoute)
    ]


def _is_ours(indexed: tuple[int, Any]) -> bool:
    """False for a cloud-control handler, which only its own repo can delete.

    Its routers mount after this app's, so where both serve a path the dead
    one is theirs. One that hides a route of ours is still reported.
    """
    return not indexed[1].endpoint.__module__.startswith("qontinui_cloud_control")


@pytest.fixture(scope="module")
def served() -> list[tuple[int, Any]]:
    from app.main import app

    routes = _routes(app)
    assert len(routes) > 100, "control: the app's routers are not mounted"
    return routes


def test_every_route_matches_its_own_sample(served: list[tuple[int, Any]]) -> None:
    unmatched = [
        describe(indexed)
        for indexed in served
        if not all(map(indexed[1].path_regex.match, sample_paths(indexed[1].path)))
    ]
    assert not unmatched, "The checks below are blind to:\n" + "\n".join(unmatched)


def test_no_two_routes_share_a_method_and_path(served: list[tuple[int, Any]]) -> None:
    dead = [
        f"{describe(second)} never runs: {describe(first)} serves the same paths"
        for first, second in duplicate_pairs(served)
        if _is_ours(second)
    ]
    assert not dead, "Duplicate routes:\n" + "\n".join(dead)


def test_no_route_is_registered_after_one_that_matches_it(
    served: list[tuple[int, Any]],
) -> None:
    pairs = shadow_pairs(served)
    assert pairs, "control: no order-dependent pair found, so nothing was compared"
    dead = [
        f"{describe(literal)} never runs: {describe(shadow)} matches it first"
        for literal, shadow in pairs
        if literal[0] > shadow[0] and _is_ours(literal)
    ]
    assert not dead, "Shadowed routes:\n" + "\n".join(dead)


def _app(*paths: str) -> list[tuple[int, Any]]:
    app = FastAPI()
    for path in paths:
        app.add_api_route(path, lambda: None, methods=["DELETE"])
    return _routes(app)


def test_the_checks_see_each_shape_of_overlap() -> None:
    # Same paths under different parameter names: a duplicate, not a shadow.
    renamed = _app("/i/{image_id}", "/i/{other}")
    assert len(duplicate_pairs(renamed)) == 1
    assert shadow_pairs(renamed) == []
    # A ``path`` parameter also matches a single segment, but not the reverse.
    wider = _app("/i/{key:path}", "/i/{image_id}")
    assert duplicate_pairs(wider) == []
    [(literal, shadow)] = shadow_pairs(wider)
    assert (literal[1].path, shadow[1].path) == ("/i/{image_id}", "/i/{key:path}")
    assert shadow_pairs(_app("/i/a", "/i/b/{x}")) == []
    # The first of each pair takes only some of the second's paths, so both run.
    for narrow, wide in [
        ("/f/{a}/{b}", "/f/{p:path}"),
        ("/g/{a}/{p:path}", "/g/{q:path}"),
    ]:
        both_run = _app(narrow, wide)
        assert duplicate_pairs(both_run) == []
        assert [literal[1].path for literal, _ in shadow_pairs(both_run)] == [narrow]
