"""No route creates or starts a training job.

Plan ``2027-01-01-training-job-create-and-start-routes-are-removed``, finding
``890b73d6``. ``POST /api/v1/training/jobs`` and
``POST /api/v1/training/jobs/{job_id}/start`` took a dataset or annotation set
from any signed-in user without asking whether that user may see it, while the
training-dataset routes are for superusers only. Nothing called them, so they
were deleted together with the worker task the start route queued.

A route that creates or starts a job again has to check access to the data it
trains on. Restoring either handler in ``app/api/v1/endpoints/training.py``
turns both tests red.

Routes are compared as (method, path): ``GET /jobs`` is still served on the
path of the deleted ``POST /jobs``.
"""

from __future__ import annotations

from typing import Any

import pytest

JOBS = "/api/v1/training/jobs"
START = f"{JOBS}/{{job_id}}/start"

RETIRED = {("POST", JOBS), ("POST", START)}

#: Served by the same router. If a read stops seeing them, its silence about
#: the retired routes proves nothing.
CONTROLS = {("GET", JOBS), ("POST", f"{JOBS}/{{job_id}}/cancel")}


@pytest.fixture(scope="module")
def live_app() -> Any:
    from app.main import app

    return app


def _served(app: Any) -> set[tuple[str, str]]:
    return {
        (method, route.path)
        for route in app.routes
        for method in getattr(route, "methods", None) or ()
    }


def _documented(app: Any) -> set[tuple[str, str]]:
    return {
        (method.upper(), path)
        for path, operations in app.openapi()["paths"].items()
        for method in operations
    }


def test_no_training_job_create_or_start_route_is_served(live_app: Any) -> None:
    for source, pairs in (
        ("the route table", _served(live_app)),
        ("the OpenAPI document", _documented(live_app)),
    ):
        missing = CONTROLS - pairs
        assert not missing, f"control: {source} does not show {sorted(missing)}"
        back = RETIRED & pairs
        assert not back, (
            f"{source} shows a retired training-job route again: {sorted(back)}. "
            "It took a dataset without checking the caller's access to it"
        )


def test_creating_or_starting_a_training_job_reaches_no_handler(live_app: Any) -> None:
    from fastapi.testclient import TestClient

    # No ``with`` block: the lifespan (DB/Redis startup) is not needed to route.
    client = TestClient(live_app, raise_server_exceptions=False)
    job = f"{JOBS}/00000000-0000-0000-0000-000000000000"

    control = client.post(f"{job}/cancel")
    assert control.status_code not in (404, 405), (
        f"control: POST {job}/cancel answered {control.status_code}, so this "
        "client does not reach the training router"
    )
    # 405: the path is still there for GET, but no handler takes a POST.
    assert client.post(JOBS, json={}).status_code == 405
    assert client.post(f"{job}/start").status_code == 404
