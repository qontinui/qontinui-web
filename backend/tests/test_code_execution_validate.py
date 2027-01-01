"""``POST /api/v1/code-execution/validate`` accepts good code and names bad code."""

from __future__ import annotations

from collections.abc import Iterator
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.api.deps import current_active_user
from app.db.session import get_async_db
from app.main import app


@pytest.fixture
def client(monkeypatch: pytest.MonkeyPatch) -> Iterator[TestClient]:
    monkeypatch.setitem(
        app.dependency_overrides, current_active_user, lambda: SimpleNamespace(id="u")
    )
    monkeypatch.setitem(app.dependency_overrides, get_async_db, lambda: None)
    yield TestClient(app)


def _validate(client: TestClient, **body: Any) -> dict[str, Any]:
    response = client.post("/api/v1/code-execution/validate", json=body)
    assert response.status_code == 200, response.text
    result: dict[str, Any] = response.json()
    return result


def test_good_code_is_valid(client: TestClient) -> None:
    assert _validate(client, code="import json\nresult = json.dumps({})") == {
        "valid": True,
        "errors": [],
    }


@pytest.mark.parametrize(
    ("code", "error_type", "message"),
    [
        ("import os", "import_error", "Import of blocked module 'os'"),
        ("from os import path", "import_error", "Import from blocked module 'os'"),
        ("import numpy", "import_error", "'numpy' is not whitelisted"),
        ("from numpy import array", "import_error", "'numpy' is not whitelisted"),
        ("eval('1')", "security_error", "eval() is not allowed"),
        ("x = ().__class__", "security_error", "Dunder methods are not allowed"),
    ],
)
def test_refused_code_says_why(
    client: TestClient, code: str, error_type: str, message: str
) -> None:
    result = _validate(client, code=code)
    assert result["valid"] is False
    assert [error["type"] for error in result["errors"]] == [error_type]
    assert message in result["errors"][0]["message"]


def test_a_syntax_error_names_its_line(client: TestClient) -> None:
    result = _validate(client, code="x = 1\ny = (")
    assert result["valid"] is False
    syntax = [e for e in result["errors"] if e["type"] == "syntax_error"]
    assert [error["line"] for error in syntax] == [2]


def test_the_caller_may_name_the_allowed_imports(client: TestClient) -> None:
    assert _validate(client, code="import numpy", allowed_imports=["numpy"])["valid"]
    # A blocked module stays blocked whatever the caller allows.
    assert not _validate(client, code="import os", allowed_imports=["os"])["valid"]
