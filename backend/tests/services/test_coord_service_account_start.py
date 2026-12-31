"""A web start with nothing listening at COORD_URL, seen from outside.

Beside ``test_coord_service_account.py`` on purpose: this file uses only names
that existed before the start stopped depending on coord, so it fails by what
the client does, not by an import, when that change is taken out (plan
``2026-12-29-devops-web-cannot-start-while-coord-does-not-answer``).
"""

from __future__ import annotations

import asyncio
import socket

import pytest

from app.services.coord_service_account import CoordServiceAccountClient


@pytest.mark.asyncio
async def test_a_start_finishes_and_keeps_asking_when_nothing_listens() -> None:
    # Bound and never listening: a connection is refused, and no other process
    # can take the port meanwhile.
    with socket.socket() as taken:
        taken.bind(("127.0.0.1", 0))
        url = f"http://127.0.0.1:{taken.getsockname()[1]}"
        client = CoordServiceAccountClient(url, "admin-secret", "web")
        await client.startup()

    refresh = client._refresh_task
    assert refresh is not None
    assert not refresh.done()
    await client.shutdown()
    await asyncio.gather(refresh, return_exceptions=True)
