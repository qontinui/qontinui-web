"""Schemas for projection provenance (``/plan-library/projections``).

Phase 5 (design decision D3) of
``2026-12-08-the-factory-rebuilds-a-component-from-intent-and-recorded-behaviour``.
"""

import hashlib
import json
from collections.abc import Sequence
from typing import Any, Literal, Self
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.core.bounded_read import BoundedReadMeta
from app.schemas.base import BaseORMSchema, IsoDatetime

#: Producers one push may carry. Two today (the serving parser and a shadow
#: one); the bound only keeps one request from being a bulk-insert door.
PROJECTIONS_MAX = 16

#: Containers inside containers one projection may hold. Both ``json`` and
#: Postgres store far deeper values than the response serializer can render
#: (it fails near 255), so a deep one would be stored and then break every
#: page that contains it.
PROJECTION_DEPTH_MAX = 64

#: Canonical bytes one projection may hold. The store is never pruned and every
#: page serves projections whole, so a producer bug must not fill it; a real
#: projection is a summary of its body and far smaller.
PROJECTION_BYTES_MAX = 1024 * 1024

GitDirty = Literal["true", "false", "unknown"]


def canonical_projection_json(projection: dict[str, Any]) -> str:
    """The one spelling of a projection that ``projection_sha256`` hashes.

    Keys sorted at every depth, no insignificant whitespace, non-ASCII left as
    itself, UTF-8. A reader that recomputes the digest must use this form.
    ``NaN`` and the infinities are not JSON and raise ``ValueError``.

    The digest covers the numbers as they were PUSHED. JSONB rewrites some of
    them (``1e+22`` comes back as an integer, ``-0.0`` as ``0.0``), so for those
    it cannot be recomputed from a served row; re-run the producer instead.
    """
    return json.dumps(
        projection,
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
        allow_nan=False,
    )


def compute_projection_sha256(projection: dict[str, Any]) -> str:
    """sha256 hex of :func:`canonical_projection_json`."""
    return hashlib.sha256(
        canonical_projection_json(projection).encode("utf-8")
    ).hexdigest()


def _check_depth(projection: dict[str, Any]) -> None:
    """Raise ``ValueError`` on nesting deeper than ``PROJECTION_DEPTH_MAX``.

    Iterative, so the depth it refuses cannot exhaust its own stack.
    """
    pending: list[tuple[Any, int]] = [(projection, 1)]
    while pending:
        item, depth = pending.pop()
        if not isinstance(item, dict | list):
            continue
        if depth > PROJECTION_DEPTH_MAX:
            raise ValueError(
                f"projection nests deeper than {PROJECTION_DEPTH_MAX} levels"
            )
        children = item.values() if isinstance(item, dict) else item
        pending.extend((child, depth + 1) for child in children)


def _holds_nul(value: Any) -> bool:
    """Whether any string in ``value`` (keys included) holds U+0000, which
    Postgres can store in neither TEXT nor JSONB."""
    pending = [value]
    while pending:
        item = pending.pop()
        if isinstance(item, str):
            if "\x00" in item:
                return True
        elif isinstance(item, dict):
            pending.extend(item.keys())
            pending.extend(item.values())
        elif isinstance(item, list):
            pending.extend(item)
    return False


class WorkArtifactProjectionIn(BaseModel):
    """What one producer derived from the pushed body, and which build it was.

    There is no writer field: the device is the verified token's, and an extra
    key here is a 422 like everywhere else on this surface.
    """

    model_config = ConfigDict(extra="forbid")

    #: The producer's name, e.g. ``plan-projection``.
    producer: str = Field(..., min_length=1, max_length=255)
    #: Content hash of that producer's own sources.
    producer_src_hash: str = Field(..., min_length=1, max_length=128)
    #: The build stamps of the binary it ran in; ``unknown`` when the build
    #: could not name its commit.
    git_sha: str = Field(..., min_length=1, max_length=64)
    #: The stamp's string. Only exactly ``false`` is a clean build.
    git_dirty: GitDirty
    rust_src_hash: str = Field(..., min_length=1, max_length=128)
    #: The derived output, whole. Hashed by the server over its canonical JSON.
    projection: dict[str, Any]

    @model_validator(mode="after")
    def _storable(self) -> Self:
        """A value that cannot be stored and served back is a 422, not a 500."""
        _check_depth(self.projection)
        try:
            size = len(canonical_projection_json(self.projection).encode("utf-8"))
        except ValueError as exc:
            raise ValueError(f"projection is not storable JSON: {exc}") from exc
        if size > PROJECTION_BYTES_MAX:
            raise ValueError(
                f"projection is {size} bytes of canonical JSON; "
                f"the limit is {PROJECTION_BYTES_MAX}"
            )
        if _holds_nul([self.model_dump()]):
            raise ValueError("a projection entry may not contain U+0000")
        return self


def check_projection_set(
    entries: Sequence[WorkArtifactProjectionIn],
) -> None:
    """One entry per producer: two outputs from one producer for one body in
    one push contradict each other, and neither could be called its answer."""
    names = [entry.producer for entry in entries]
    repeated = sorted({name for name in names if names.count(name) > 1})
    if repeated:
        raise ValueError(
            f"projections names a producer more than once: {', '.join(repeated)}"
        )


class WorkArtifactProjectionRow(BaseORMSchema):
    """One (projection, producer build, writer) — the unit of provenance."""

    #: The build row's id, the walk's tiebreak.
    id: UUID
    projection_id: UUID
    artifact_id: UUID
    kind: str
    slug: str
    source_repo: str | None
    #: The body this was derived from; a version of the artifact, not
    #: necessarily its current one.
    content_sha256: str
    projection_sha256: str
    projection: dict[str, Any]
    #: When this output for this body was first and last pushed, by any build.
    projection_first_seen_at: IsoDatetime
    projection_last_seen_at: IsoDatetime
    producer: str
    producer_src_hash: str
    git_sha: str
    git_dirty: GitDirty
    rust_src_hash: str
    #: The verified device that pushed it; ``null`` = not a device.
    writer_device_id: UUID | None
    #: Whether that device has a non-stale scan-root reading for this
    #: artifact's ``source_repo`` NOW. It changes as devices stop reporting.
    writer_is_scan_root: bool
    #: When this build first and last pushed this output, and how many times.
    first_seen_at: IsoDatetime
    last_seen_at: IsoDatetime
    push_count: int


class WorkArtifactProjectionListResponse(BoundedReadMeta):
    """A page of provenance rows, oldest first.

    ``total`` is null while rows remain: the walk probes for a next page rather
    than counting a store that is never pruned.
    """

    model_config = ConfigDict(json_schema_serialization_defaults_required=True)

    items: list[WorkArtifactProjectionRow]
    ordering: Literal["first_seen_first"] = "first_seen_first"
    #: Devices in this organization with a non-stale scan-root reading, for any
    #: source repo. Zero means ``clean_only`` can match nothing right now, so
    #: an empty page then says nothing about what was recorded.
    fresh_scan_root_devices: int
