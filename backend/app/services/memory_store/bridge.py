"""The MEMORY.md bridge (``coord.memories_latest`` to ``memory_records``)."""

from __future__ import annotations

import json
from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import bindparam, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.services.memory_store._sql import _not_lifecycle_held

# ===========================================================================
# Phase 5 — MEMORY.md bridge (coord.memories_latest → memory_records)
# ===========================================================================

# ``source.bridge`` discriminator on bridged reference records.
BRIDGE_SOURCE_NAME = "coord.memories"


async def list_bridge_source_keys(
    session: AsyncSession,
) -> list[tuple[UUID, str, int]]:
    """(tenant_id, name, version) for every latest live coord memory.

    Reads the ``coord.memories_latest`` view: the latest version per
    ``(tenant_id, name)``, absent when that version is a tombstone
    (revision ``coordmem_01``). Rows without a tenant binding are skipped —
    the bridge writes into ``coord.memory_records``, whose ``tenant_id`` is
    NOT NULL.
    """
    rows = await session.execute(
        text(
            """
            SELECT tenant_id, name, version
            FROM coord.memories_latest
            WHERE tenant_id IS NOT NULL
            """
        )
    )
    return [(UUID(str(r.tenant_id)), str(r.name), int(r.version)) for r in rows]


async def fetch_bridge_source_contents(
    session: AsyncSession, tenant_id: UUID, names: list[str]
) -> dict[str, tuple[int, str]]:
    """``{name: (version, content)}`` for the named latest coord memories."""
    if not names:
        return {}
    stmt = text(
        """
        SELECT name, version, content
        FROM coord.memories_latest
        WHERE tenant_id = :tenant_id AND name IN :names
        """
    ).bindparams(bindparam("names", expanding=True))
    rows = await session.execute(stmt, {"tenant_id": tenant_id, "names": names})
    return {str(r.name): (int(r.version), str(r.content)) for r in rows}


async def list_bridged_records(
    session: AsyncSession, *, now: datetime
) -> dict[tuple[UUID, str], tuple[UUID, int]]:
    """Live bridged records: ``{(tenant_id, name): (memory_id, version)}``.

    A bridged record is a live (non-tombstone, non-superseded, valid)
    ``reference`` row whose ``source.bridge`` names the coord memories
    bridge.

    Rows held by :func:`_not_lifecycle_held` are excluded, and THIS is the
    bridge's lifecycle-hold gate. ``bridge_sync_once`` is fully automatic
    (15-minute cadence) and this selector is the sole source of the ids it
    hands to :func:`~app.services.memory_store.records.mark_superseded` (a version bump on an existing name)
    and :func:`~app.services.memory_store.records.tombstone_record` (a name that vanished upstream) — both of
    which deliberately honour no hold, because the explicit API path uses
    them to LAND an adjudication. Gating them would break that; gating
    this selector closes both automatic writes at once.

    A held row therefore drops out of ``bridged``, which makes its name
    look absent to the diff, so the pass re-upserts it as a NEW record
    (or dedups onto the held row itself when the content is unchanged).
    That is additive and harmless — the adjudicator's row stays live and
    intact — and it converges the moment the hold is released.
    """
    rows = await session.execute(
        text(
            f"""
            SELECT tenant_id, memory_id,
                   source->>'memory_name' AS memory_name,
                   CAST(source->>'version' AS bigint) AS version
            FROM coord.memory_records
            WHERE kind = 'reference'
              AND source->>'bridge' = :bridge
              AND is_tombstone = false
              AND superseded_by IS NULL
              AND (valid_until IS NULL OR valid_until > CAST(:now AS timestamptz))
              AND source->>'memory_name' IS NOT NULL
              AND {_not_lifecycle_held()}
            """
        ),
        {"bridge": BRIDGE_SOURCE_NAME, "now": now},
    )
    return {
        (UUID(str(r.tenant_id)), str(r.memory_name)): (
            UUID(str(r.memory_id)),
            int(r.version),
        )
        for r in rows
    }


async def merge_record_source(
    session: AsyncSession,
    tenant_id: UUID,
    memory_id: UUID,
    patch: dict[str, Any],
    *,
    now: datetime,
) -> None:
    """Shallow-merge ``patch`` into a record's ``source`` JSONB."""
    await session.execute(
        text(
            """
            UPDATE coord.memory_records
            SET source = source || CAST(:patch AS jsonb),
                updated_at = :now
            WHERE tenant_id = :tenant_id AND memory_id = :memory_id
            """
        ),
        {
            "tenant_id": tenant_id,
            "memory_id": memory_id,
            "patch": json.dumps(patch),
            "now": now,
        },
    )
