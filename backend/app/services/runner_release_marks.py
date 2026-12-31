"""The high-water mark of verified runner releases, kept in Postgres.

One row per signing key in ``web.runner_release_high_water``: the newest version
that key signed, as far as this backend verified. ``runner_releases`` uses it to
tell "the newest release was withdrawn" from "this is the newest release".
"""

from __future__ import annotations

from collections.abc import Collection
from typing import NamedTuple

from sqlalchemy import func, select, tuple_
from sqlalchemy.dialects.postgresql import insert as pg_insert

from app.db.session import AsyncSessionLocal
from app.models.runner_release import RunnerReleaseHighWater as Row
from app.services.updater_signature import Version


class HighWater(NamedTuple):
    version: Version
    key_id: str
    release_id: int


class MarkUnavailable(Exception):
    """The mark could not be read or written. That is not "there is no mark"."""


async def read_mark(key_ids: Collection[str]) -> HighWater | None:
    """The newest version any of these keys signed; ``None`` when none has one.

    Only trusted keys are asked about, so a leaked key that was since dropped
    cannot block every later release by having signed a very high version.
    """
    newest_first = (Row.major.desc(), Row.minor.desc(), Row.patch.desc())
    try:
        async with AsyncSessionLocal() as db:
            row = await db.scalar(
                select(Row)
                .where(Row.key_id.in_(key_ids))
                .order_by(*newest_first)
                .limit(1)
            )
    except Exception as e:  # whatever went wrong, the mark is unknown
        raise MarkUnavailable(type(e).__name__) from e
    if row is None:
        return None
    return HighWater((row.major, row.minor, row.patch), row.key_id, row.release_id)


async def raise_marks(marks: Collection[HighWater]) -> None:
    """Record these versions, at most one per key. A stored mark never goes down.

    The comparison is part of the write, so it holds whatever another process
    wrote since the mark was read.
    """
    if not marks:
        return
    insert = pg_insert(Row).values(
        [
            {
                "key_id": mark.key_id,
                "major": mark.version[0],
                "minor": mark.version[1],
                "patch": mark.version[2],
                "release_id": mark.release_id,
            }
            for mark in marks
        ]
    )
    new = insert.excluded
    # Equal counts: the same version may have been published again.
    not_lower = tuple_(new.major, new.minor, new.patch) >= tuple_(
        Row.major, Row.minor, Row.patch
    )
    try:
        async with AsyncSessionLocal() as db:
            await db.execute(
                insert.on_conflict_do_update(
                    index_elements=[Row.key_id],
                    set_={
                        "major": new.major,
                        "minor": new.minor,
                        "patch": new.patch,
                        "release_id": new.release_id,
                        "recorded_at": func.now(),
                    },
                    where=not_lower,
                )
            )
            await db.commit()
    except Exception as e:  # whatever went wrong, the mark is not known to hold
        raise MarkUnavailable(type(e).__name__) from e
