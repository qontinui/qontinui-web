"""The project sync socket the frontend dials is a route the backend serves.

The client once dialled a path without ``/api/v1``. Every try was refused, and it
looked like a connection that is not there yet.
"""

from __future__ import annotations

import re
from pathlib import Path

from fastapi.routing import APIWebSocketRoute

from app.main import app

_CLIENT = (
    Path(__file__).resolve().parents[2]
    / "frontend"
    / "src"
    / "lib"
    / "sync"
    / "sync-websocket.ts"
)


def test_the_clients_path_template_is_a_registered_route() -> None:
    match = re.search(
        r'^const SYNC_ROUTE = "([^"]+)";$', _CLIENT.read_text("utf-8"), re.MULTILINE
    )
    assert match, f"{_CLIENT.name} no longer declares SYNC_ROUTE"

    served = {
        route.path for route in app.routes if isinstance(route, APIWebSocketRoute)
    }
    assert match.group(1) in served
