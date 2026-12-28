"""The authoring contract's HTTP pieces, shared by every overview route.

``If-Match`` parsing, the ``ETag`` spelling, and the refusal bodies — one copy,
so the generic resource routes (``app.overview.router``) and the routes beyond
them (page versions and revert, file upload) cannot drift apart on what a 409
or a 428 looks like. :func:`refusable` is the other half of a refusal: the
database keeps nothing a refused write did.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import HTTPException
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.overview.resource import StaleVersion, StoreRefused


@asynccontextmanager
async def refusable(db: AsyncSession) -> AsyncIterator[None]:
    """Run a store's write so that a refusal leaves nothing behind.

    A refusal is ANSWERED, not raised, so the request ends normally and
    ``get_async_db`` commits whatever the session still holds. This puts the
    store call in a savepoint and rolls it back when the store raises. Catch
    the refusal OUTSIDE the ``async with``.

    A store may open savepoints of its own inside it. It may also commit (a
    report snapshot does, before it asks coord a question), which ends this
    savepoint; a raise after that rolls back everything since that commit.
    For that reason the savepoint is not entered as a context manager:
    SQLAlchemy refuses all further SQL inside one whose transaction ended.
    """
    savepoint = await db.begin_nested()

    def standing() -> bool:
        return db.sync_session.get_nested_transaction() is savepoint.sync_transaction

    try:
        yield
    except Exception:
        if standing():
            await savepoint.rollback()
        else:
            await db.rollback()
        raise
    if standing():
        await savepoint.commit()


def parse_if_match(value: str | None) -> int:
    """``If-Match: "3"`` (or ``W/"3"``, or a bare ``3``) → ``3``.

    Absent is 428 Precondition Required: this contract never accepts a write
    that did not say which version it was built on.
    """
    if value is None or not value.strip():
        raise HTTPException(
            status_code=428,
            detail={
                "error": "if_match_required",
                "message": "Send If-Match with the version you read.",
            },
        )
    token = value.strip()
    if token.startswith("W/"):
        token = token[2:]
    token = token.strip('"')
    if not token.isdigit():
        raise HTTPException(
            status_code=400,
            detail={
                "error": "bad_if_match",
                "message": 'If-Match is the record\'s version, e.g. "3".',
            },
        )
    return int(token)


def etag(version: int) -> str:
    return f'"{version}"'


def stale(exc: StaleVersion) -> JSONResponse:
    current = exc.current.model_dump(mode="json")
    return JSONResponse(
        status_code=409,
        content={
            "error": "version_conflict",
            "message": (
                "Somebody else saved this since you loaded it. Their version is "
                "attached, so you can compare it with yours before saving again."
            ),
            "current_version": current.get("version"),
            "current": current,
        },
        headers={"ETag": etag(int(current.get("version") or 0))},
    )


def refused(exc: StoreRefused) -> JSONResponse:
    return JSONResponse(
        status_code=exc.status_code,
        content={**exc.extra, "error": exc.error, "message": exc.message},
    )


def not_found() -> HTTPException:
    return HTTPException(
        status_code=404,
        detail={"error": "not_found", "message": "There is no such record here."},
    )
