"""``/health`` names the served commit and never prints exception text.

Coord compares ``build_sha`` with a landed commit to say what is deployed, so
the key has to be there on a failing backend too.
"""

import json

import pytest
from fastapi.testclient import TestClient

import app.main as main
from app.config.redis_config import RedisConfig
from app.core.build_info import BUILD_SHA_ENV

SECRET = "postgres://admin:hunter2@db.internal"


class BrokenDatabase:
    async def __aenter__(self) -> None:
        raise ConnectionRefusedError(SECRET)

    async def __aexit__(self, *_: object) -> None:
        return None


def fail(*_: object, **__: object) -> None:
    raise ConnectionRefusedError(SECRET)


async def fail_async() -> None:
    fail()


@pytest.fixture
def client(monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setattr(main.settings, "REDIS_ENABLED", False)
    return TestClient(main.app)


def test_it_returns_the_image_commit(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(BUILD_SHA_ENV, "deadbeef")

    assert client.get("/health").json()["build_sha"] == "deadbeef"


@pytest.mark.parametrize("value", [None, "", "  "])
def test_an_unset_commit_reads_unknown(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, value: str | None
) -> None:
    if value is None:
        monkeypatch.delenv(BUILD_SHA_ENV, raising=False)
    else:
        monkeypatch.setenv(BUILD_SHA_ENV, value)

    assert client.get("/health").json()["build_sha"] == "unknown"


def test_every_failure_keeps_the_commit_and_hides_the_text(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(BUILD_SHA_ENV, "deadbeef")
    monkeypatch.setattr(main.settings, "REDIS_ENABLED", True)
    monkeypatch.setattr("app.db.session.AsyncSessionLocal", BrokenDatabase)
    monkeypatch.setattr(RedisConfig, "get_client", fail_async)
    monkeypatch.setattr("app.core.db_pool_metrics.observe_async_engine_pool", fail)
    monkeypatch.setattr("app.core.scheduler.scheduler_status", fail)

    response = client.get("/health")
    health = response.json()

    assert response.status_code == 200
    assert health["build_sha"] == "deadbeef"
    assert health["status"] == "degraded"
    assert health["database"] == "error: ConnectionRefusedError"
    assert health["redis"] == "error: ConnectionRefusedError"
    assert health["db_pool"] == {"error": "ConnectionRefusedError"}
    assert health["scheduler"] == {"error": "ConnectionRefusedError"}
    assert "hunter2" not in json.dumps(health)
