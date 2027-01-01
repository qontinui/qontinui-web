"""Blobs of the design reference library: their keys, and deleting the objects.

A key is tier-prefixed and content-addressed
(``design-refs/<tier>/<tenant>/sha256/<h[:2]>/<h><ext>``), through
:func:`app.services.storage.content_addressed_key`.
"""

from __future__ import annotations

import asyncio
import re
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Final
from uuid import UUID

import structlog
from sqlalchemy import Text, bindparam, select, text
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.design_refs import Blob
from app.services.storage import ObjectStorageService, content_addressed_key

logger = structlog.get_logger(__name__)

KEY_ROOT: Final = "design-refs"
#: ``design-refs/<tier>/<tenant>/sha256/<h[:2]>/<h><ext>``.
_KEY_RE: Final = re.compile(
    r"\Adesign-refs/(?P<tier>private|public)/(?P<tenant>[0-9a-f-]{36})/sha256/"
    r"(?P<fan>[0-9a-f]{2})/(?P<sha>[0-9a-f]{64})(?P<ext>\.[a-z0-9]{1,10})\Z"
)


def blob_prefix(tier: str) -> str:
    return f"{KEY_ROOT}/{tier}"


def blob_key(tier: str, tenant_id: UUID, sha256: str, ext: str) -> str:
    """The content-addressed key of one blob under its tier prefix."""
    return content_addressed_key(blob_prefix(tier), tenant_id, sha256, ext)


@dataclass(frozen=True)
class ParsedKey:
    tier: str
    tenant_id: UUID
    sha256: str
    ext: str


def parse_blob_key(key: str) -> ParsedKey | None:
    """The parts of a well-formed design-refs key, or None."""
    match = _KEY_RE.match(key)
    if match is None or match["fan"] != match["sha"][:2]:
        return None
    try:
        tenant = UUID(match["tenant"])
    except ValueError:
        return None
    return ParsedKey(
        tier=match["tier"], tenant_id=tenant, sha256=match["sha"], ext=match["ext"]
    )


async def referenced_keys(
    db: AsyncSession, tenant_id: UUID, keys: Iterable[str]
) -> set[str]:
    """Which of ``keys`` a surviving record of the tenant still names, read
    from every blob-key column at call time."""
    wanted = sorted(set(keys))
    if not wanted:
        return set()
    rows = await db.execute(
        text(
            """
            SELECT k FROM unnest(:keys) AS k
             WHERE EXISTS (SELECT 1 FROM design_refs.capture c
                            WHERE c.tenant_id = :tenant
                              AND k IN (c.screenshot_key, c.structure_key,
                                        c.styles_key, c.a11y_key))
                OR EXISTS (SELECT 1 FROM design_refs.component m
                            WHERE m.tenant_id = :tenant AND m.crop_key = k)
                OR EXISTS (SELECT 1 FROM design_refs.replay_bundle b
                            WHERE b.tenant_id = :tenant AND b.bundle_key = k)
                OR EXISTS (SELECT 1 FROM design_refs.capture_source s,
                                         jsonb_each(s.parts) AS p
                            WHERE s.tenant_id = :tenant AND p.value->>'key' = k)
            """
        ).bindparams(bindparam("keys", type_=ARRAY(Text))),
        {"keys": wanted, "tenant": tenant_id},
    )
    return {row[0] for row in rows.all()}


async def delete_objects(
    storage: ObjectStorageService,
    keys: Iterable[str],
    *,
    db: AsyncSession,
    tenant_id: UUID,
) -> int:
    """Delete objects after the takedown committed; a failure is logged,
    not raised (the row is already gone, so the object is unreachable).

    Each key is re-checked first: a blob row recreated for it since the
    takedown committed (the same bytes uploaded again) names the object, so
    it is kept."""
    deleted = 0
    for key in keys:
        if (
            await db.execute(
                select(Blob.key).where(Blob.tenant_id == tenant_id, Blob.key == key)
            )
        ).scalar() is not None:
            logger.info("design_refs_object_kept_rerecorded", key=key)
            continue
        ok = await asyncio.to_thread(storage.delete_file, key)
        if ok:
            deleted += 1
        else:
            logger.warning("design_refs_object_delete_failed", key=key)
    return deleted
