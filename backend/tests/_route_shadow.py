"""Which routes can never be reached, computed from a live route table.

FastAPI matches in registration order, so a route is dead when an earlier
route of the same method also matches every path it serves. Shared by the
``/operations`` split guard and the app-wide guard.
"""

from __future__ import annotations

import re
from collections import defaultdict
from collections.abc import Iterable
from typing import Any

from fastapi.routing import APIWebSocketRoute

IndexedRoute = tuple[int, Any]

# A path parameter and its convertor, if any (``{name}``, ``{p:path}``).
PARAM = re.compile(r"\{[^}:]+(?::([^}]+))?\}")
# Never equal to a literal segment, so a parameter's sample cannot match a
# literal route by accident.
_TOKEN = "\x00sample"
_SAMPLES = {
    None: _TOKEN,
    "str": _TOKEN,
    "int": "0",
    "float": "0.5",
    "uuid": "00000000-0000-0000-0000-000000000000",
}


def methods(route: Any) -> list[str]:
    if isinstance(route, APIWebSocketRoute):
        return ["WS"]
    return sorted(route.methods)


def sample_paths(path: str) -> list[str]:
    """Concrete paths the route serves, one sample per parameter.

    A ``path`` parameter spans any number of segments, so it is sampled at one
    and at three: a route that takes a fixed number matches at most one of them.
    """
    samples = []
    for wide in (_TOKEN, "/".join([_TOKEN] * 3)):
        values = {**_SAMPLES, "path": wide}
        samples.append(PARAM.sub(lambda param, v=values: v[param.group(1)], path))
    return list(dict.fromkeys(samples))


def _overlaps(routes: Iterable[IndexedRoute]) -> list[tuple[IndexedRoute, Any, bool]]:
    """``[(route, other, mutual)]``: same-method ``other`` matches every sample
    of ``route``; ``mutual`` when the reverse holds too."""
    by_method: dict[str, list[IndexedRoute]] = defaultdict(list)
    for indexed in routes:
        for method in methods(indexed[1]):
            by_method[method].append(indexed)
    found: dict[tuple[int, int], tuple[IndexedRoute, Any, bool]] = {}
    for group in by_method.values():
        samples = [sample_paths(route.path) for _, route in group]
        for route, own in zip(group, samples, strict=True):
            for other, others in zip(group, samples, strict=True):
                if other is route or not all(map(other[1].path_regex.match, own)):
                    continue
                mutual = all(map(route[1].path_regex.match, others))
                found[route[0], other[0]] = (route, other, mutual)
    return list(found.values())


def shadow_pairs(
    routes: Iterable[IndexedRoute],
) -> list[tuple[IndexedRoute, IndexedRoute]]:
    """``[(literal, shadow)]``: same-method routes where ``shadow`` matches
    everything ``literal`` does but not the reverse, so ``literal`` is
    reachable only if it is registered first."""
    return [(route, other) for route, other, mutual in _overlaps(routes) if not mutual]


def duplicate_pairs(
    routes: Iterable[IndexedRoute],
) -> list[tuple[IndexedRoute, IndexedRoute]]:
    """``[(first, second)]``: same-method routes that match the same paths,
    whatever their parameters are called, so ``second`` never runs."""
    return [
        (route, other)
        for route, other, mutual in _overlaps(routes)
        if mutual and route[0] < other[0]
    ]


def describe(indexed: IndexedRoute) -> str:
    index, route = indexed
    return f"{','.join(methods(route))} {route.path} (#{index}, {route.name})"
