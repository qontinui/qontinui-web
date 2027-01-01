"""``GET /api/v1/overview/style`` — what each product of the project looks like.

Plan ``2027-01-01-every-ui-project-keeps-style-and-media-in-one-layout-and-the-overview-shows-it``
Phase 4; the reading is :mod:`app.overview.style`.

``GET /style``                          every product and its state
``GET /style/{app}``                    one product with its whole style
``GET /style/{app}/files/{sha256}``     one of the files that style names

**Permission: any member of the active project with a team role.** Everyone else
gets 403 ``not_shared_with_you`` (:func:`get_overview_access`) until the plan's
Phase 10 gives a customer a read of their own. There is no write verb: a look
changes in the product's own repository.

**Two doors, chosen by the principal, never crossed**, as on the schedule: a
person's request reads coord's operator routes with their own bearer, a device's
reads coord's twins with the device bearer.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import structlog
from fastapi import APIRouter, Depends, Response
from fastapi.responses import StreamingResponse

from app.overview.files import clean_filename, disposition, stored_chunks
from app.overview.permissions import (
    OverviewAccess,
    OverviewPrincipal,
    get_overview_access,
    get_overview_principal,
)
from app.overview.style import (
    CoordStyleSource,
    DeviceStyleSource,
    OperatorStyleSource,
    StyleList,
    StyleProduct,
    StyleRefusal,
    StyleService,
    could_not_read,
    read_list,
)
from app.services.storage import object_storage

logger = structlog.get_logger(__name__)

router = APIRouter()

#: Nothing a product's repository holds may run here: a file opened directly is
#: a download in an opaque origin with every source refused.
FILE_CSP = "default-src 'none'; sandbox"

_SERVICE = StyleService()


def get_style_service() -> StyleService:
    return _SERVICE


def style_source(
    access: OverviewAccess = Depends(get_overview_access),
    principal: OverviewPrincipal = Depends(get_overview_principal),
) -> CoordStyleSource:
    """The coord door for this principal (see ``schedule_routes``)."""
    if principal.kind == "device":
        if principal.token is None:
            raise RuntimeError("a device principal reached the style with no bearer")
        return DeviceStyleSource(principal.token)
    return OperatorStyleSource(access.tenant_id)


@asynccontextmanager
async def _answered() -> AsyncIterator[None]:
    """A :class:`StyleRefusal` as the HTTP answer it stands for."""
    try:
        yield
    except StyleRefusal as refusal:
        raise refusal.http() from refusal


@router.get("/style", response_model=StyleList)
async def read_styles(
    access: OverviewAccess = Depends(get_overview_access),
    source: CoordStyleSource = Depends(style_source),
) -> StyleList:
    """Every product of the project. One with no recorded style and one that
    could not be read are both listed, each with its own state; ``unread`` names
    the repositories that could not say whether they hold a product."""
    async with _answered():
        return await read_list(source, access.tenant_id)


@router.get("/style/{app}", response_model=StyleProduct)
async def read_style(
    app: str,
    access: OverviewAccess = Depends(get_overview_access),
    source: CoordStyleSource = Depends(style_source),
    service: StyleService = Depends(get_style_service),
) -> StyleProduct:
    """One product. ``app`` is an ``app_id`` the list returned."""
    async with _answered():
        return await service.product(source, access.tenant_id, app)


@router.get("/style/{app}/files/{sha256}")
async def read_style_file(
    app: str,
    sha256: str,
    access: OverviewAccess = Depends(get_overview_access),
    source: CoordStyleSource = Depends(style_source),
    service: StyleService = Depends(get_style_service),
) -> Response:
    """The bytes of a file the product's style names today, by its SHA-256.

    Always a download, so an address opened on its own never renders. The page
    shows a file from the bytes it fetched."""
    async with _answered():
        stored = await service.file(source, access.tenant_id, app, sha256)
        try:
            stream = await asyncio.to_thread(object_storage.open_stream, stored.key)
        except Exception as exc:  # noqa: BLE001
            logger.exception("overview_style_file_open_failed", app_id=app)
            raise could_not_read("storage_unavailable") from exc
    return StreamingResponse(
        stored_chunks(stream),
        media_type=stored.content_type,
        headers={
            "Content-Length": str(stored.size),
            # As on every overview download: the GZip middleware passes it by.
            "Content-Encoding": "identity",
            "Content-Disposition": disposition(
                "attachment", clean_filename(stored.path)
            ),
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": FILE_CSP,
            "Cache-Control": "private, no-store",
        },
    )


__all__ = ["get_style_service", "router", "style_source"]
