"""The default ``error`` label says whose fault a status is, for every status.

``get_default_error_code`` used to answer ``INTERNAL_SERVER_ERROR`` for every
status it did not map, so a client's own mistake (a 405, a 410, a 413) was
labelled as a server fault. Every expectation here is a literal: a test that
read ``DEFAULT_ERROR_CODES`` back would agree with whatever the map says.

``test_error_envelope_status_class.py`` asks the same of the booted app.
"""

from __future__ import annotations

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.core.error_codes import DEFAULT_ERROR_CODES, get_default_error_code
from app.core.refusal import NextActionKind, RefusalCode, refusal_error
from app.middleware.error_handler import AppError, http_exception_handler

#: Every 4xx with a label of its own. Any other 4xx reads ``CLIENT_ERROR``.
_NAMED_4XX = {
    400: "BAD_REQUEST",
    401: "UNAUTHORIZED",
    403: "FORBIDDEN",
    404: "NOT_FOUND",
    405: "METHOD_NOT_ALLOWED",
    409: "CONFLICT",
    410: "GONE",
    411: "LENGTH_REQUIRED",
    413: "PAYLOAD_TOO_LARGE",
    415: "UNSUPPORTED_MEDIA_TYPE",
    422: "VALIDATION_ERROR",
    423: "RESOURCE_LOCKED",
    429: "RATE_LIMIT_EXCEEDED",
}

_NAMED_5XX = {
    500: "INTERNAL_SERVER_ERROR",
    501: "NOT_IMPLEMENTED",
    502: "BAD_GATEWAY",
    503: "SERVICE_UNAVAILABLE",
    504: "GATEWAY_TIMEOUT",
}


def test_the_map_names_exactly_these_statuses() -> None:
    assert {
        status_code: code.value for status_code, code in DEFAULT_ERROR_CODES.items()
    } == {**_NAMED_4XX, **_NAMED_5XX}


@pytest.mark.parametrize("status_code", range(400, 500))
def test_every_4xx_status_carries_its_client_label(status_code: int) -> None:
    expected = _NAMED_4XX.get(status_code, "CLIENT_ERROR")
    assert get_default_error_code(status_code).value == expected


@pytest.mark.parametrize(
    ("status_code", "expected"),
    [
        *_NAMED_5XX.items(),
        (505, "INTERNAL_SERVER_ERROR"),
        (507, "INTERNAL_SERVER_ERROR"),
    ],
)
def test_a_5xx_is_never_a_client_label(status_code: int, expected: str) -> None:
    assert get_default_error_code(status_code).value == expected


def _app() -> FastAPI:
    app = FastAPI()
    app.add_exception_handler(StarletteHTTPException, http_exception_handler)  # type: ignore[arg-type]

    @app.get("/string-detail")
    async def string_detail() -> None:
        raise HTTPException(status_code=418, detail="short and stout")

    @app.get("/dict-detail")
    async def dict_detail() -> None:
        raise HTTPException(
            status_code=418, detail={"message": "short and stout", "pot": 1}
        )

    @app.get("/refusal")
    async def refusal() -> None:
        raise refusal_error(
            418,
            RefusalCode.invalid_request,
            NextActionKind.fix_request,
            "short and stout",
            discriminator="example",
        )

    return app


@pytest.mark.parametrize("path", ["/string-detail", "/dict-detail", "/refusal"])
def test_every_detail_shape_without_a_code_gets_a_client_label(path: str) -> None:
    """The three detail shapes that end up with a default label, each with a
    status that has no label of its own."""
    response = TestClient(_app()).get(path)

    assert response.status_code == 418, response.text
    assert response.json()["error"] == "CLIENT_ERROR"
    assert response.json()["message"] == "short and stout"


def test_an_app_error_without_a_code_infers_it_from_its_status() -> None:
    assert AppError(status_code=410, detail="it was here").error_code == "GONE"
