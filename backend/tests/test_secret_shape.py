"""Unit tests for ``app/services/secret_shape.py``: one test per shape."""

from __future__ import annotations

import secrets

import pytest

from app.services.secret_shape import secret_shape


@pytest.mark.parametrize(
    "value",
    [
        "<your-key>",
        "$DB_PASSWORD",
        "$db_password",
        "${API_KEY:-none}",
        "%TOKEN%",
        "{{ api_key }}",
        "qontinui_test_pw1",
        "AKIAIOSFODNN7EXAMPLE",
        '"changeme"',
        "xxxxxxxx",
    ],
)
def test_a_stand_in_is_an_example(value: str) -> None:
    assert secret_shape(value) == "example"


@pytest.mark.parametrize(
    "value", ["get_key(name)", 'os.environ["DB_KEY"]', "settings.db.key", "Env::Key"]
)
def test_an_expression_is_code(value: str) -> None:
    assert secret_shape(value) == "code"


def test_a_long_random_value_is_likely() -> None:
    # `g` is no hex digit, so no example word can appear by chance.
    assert secret_shape(f"ghp_a1{secrets.token_hex(16)}") == "likely"
    assert secret_shape("$tr0ngPhraseValue99") == "likely"


@pytest.mark.parametrize(
    "value", ["hunter2", "$uperS3cretXy9", "correct-horse-battery", "abc123" * 3, ""]
)
def test_anything_else_is_unclear(value: str) -> None:
    assert secret_shape(value) == "unclear"
