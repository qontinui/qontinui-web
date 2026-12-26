"""Export filenames, provenance headers and archive names."""

import re

from app.core import bounded_read
from app.core.bounded_read import BoundedReadMeta
from app.models.work_artifact import WorkArtifact

#: Hard ceiling on artifacts in one bulk export (Phase 4 of plan
#: ``2026-08-16-plan-corpus-authority-and-run-provenance``). The zip is built in
#: memory, so the bound exists to keep one request from pinning the process; at
#: the measured corpus size (~1000 plans across two directories) it is generous
#: rather than binding. It is NEVER applied silently — ``list_for_export``
#: reports truncation and the route states it in the shared bounded-read
#: envelope (the ``X-Bounded-Read`` header and ``manifest.json``), because an
#: export that stopped short reads exactly like a corpus that is short.
_EXPORT_MAX_ARTIFACTS = 5000

#: Characters allowed in an exported filename. Slugs are scanner-derived from
#: real filenames and are normally already safe, but they are NOT validated on
#: write (``slug`` is opaque TEXT), so everything else is folded to ``-``. This
#: also drops path separators and ``..`` segments, which is what keeps a hostile
#: slug from writing outside its archive directory on extraction (zip-slip).
_EXPORT_SAFE_CHARS = re.compile(r"[^A-Za-z0-9._-]+")


def _export_filename(slug: str) -> str:
    """A safe ``<slug>.md`` filename for a single-artifact download."""
    cleaned = _EXPORT_SAFE_CHARS.sub("-", slug).strip("-.") or "artifact"
    # Leave room for the extension inside common 255-byte filename limits.
    return f"{cleaned[:200]}.md"


#: The custom response headers ``GET /{artifact_id}/export`` carries.
#:
#: Spelled ONCE for the same reason
#: :data:`app.api.v1.endpoints.session_repository.EXPORT_PROVENANCE_HEADERS` is:
#: :func:`_artifact_export_provenance` builds the response from this tuple and
#: :data:`app.main.CORS_EXPOSE_HEADERS` publishes it in
#: ``Access-Control-Expose-Headers``, and the two must not drift.
#:
#: Until this constant existed the set was published only in PART. ``#1177``
#: added ``X-Content-Sha256`` to the CORS list because the session-repository
#: export happens to send a header of the same name, so this route's digest
#: became browser-readable as a side effect while the three headers that say
#: WHICH artifact and WHICH VERSION the digest is over stayed invisible. A
#: verifiable digest that cannot be attributed to a version is a worse answer
#: than no digest, because it looks complete.
ARTIFACT_EXPORT_HEADERS: tuple[str, ...] = (
    "X-Content-Sha256",
    "X-Artifact-Kind",
    "X-Artifact-Slug",
    "X-Artifact-Version",
    # The tenant axis travels BESIDE the bytes, never inside them — the body
    # is byte-verbatim and re-scannable, which is the property the export
    # exists to guarantee. ``X-Artifact-Tenant`` is the empty string when the
    # row names no tenant; the SOURCE header always carries a value, so an
    # empty tenant reads as "unattributed" rather than as a dropped header.
    "X-Artifact-Tenant",
    "X-Artifact-Tenant-Source",
)

#: The custom response headers the whole-corpus ZIP export carries.
#:
#: ONE header, :data:`~app.core.bounded_read.BOUNDED_READ_HEADER`: the
#: archive's bound in the shared ``BoundedReadMeta`` vocabulary (plan
#: ``2026-09-05-every-bounded-read-is-a-page-that-reads-as-a-corpus``
#: Phase 4), which replaced the bespoke ``X-Export-Truncated`` /
#: ``X-Export-Artifact-Count`` pair. It is the reason this set must be
#: CORS-published rather than merely sent: it is emitted on BOTH branches
#: precisely so a reader cannot mistake its absence for "nothing went wrong",
#: and a cross-origin browser reads ``null`` for an unpublished header — the
#: absence that reasoning rules out. Unpublished, an INCOMPLETE archive reads
#: as complete.
CORPUS_EXPORT_HEADERS: tuple[str, ...] = (bounded_read.BOUNDED_READ_HEADER,)

#: The walk an export that hit its bound points at: the list route takes the
#: same filters and pages the same corpus by keyset, while the archive itself
#: is one sorted slice with no cursor.
_EXPORT_ENUMERATE_VIA = "GET /api/v1/plan-library"


def _artifact_export_provenance(
    row: WorkArtifact, *, digest: str, exported_version: int
) -> dict[str, str]:
    """The single-artifact export's headers, keyed by :data:`ARTIFACT_EXPORT_HEADERS`.

    The route's sole producer of them, so the tuple CORS publishes and the
    names actually sent have one spelling between them.
    """
    return {
        "X-Content-Sha256": digest,
        "X-Artifact-Kind": row.kind,
        "X-Artifact-Slug": row.slug,
        "X-Artifact-Version": str(exported_version),
        "X-Artifact-Tenant": str(row.tenant_id) if row.tenant_id else "",
        "X-Artifact-Tenant-Source": row.tenant_source,
    }


def _corpus_export_meta(
    *, artifact_count: int, truncated: bool, limit: int
) -> BoundedReadMeta:
    """The archive's bound: a ``limit + 1`` probe over a sorted slice that
    has no cursor, so a cut archive is ``truncated: true`` with
    ``enumerate_via`` naming the keyset walk over the same filters."""
    return bounded_read.not_pageable(
        artifact_count + (1 if truncated else 0),
        limit,
        _EXPORT_ENUMERATE_VIA,
    )


def _corpus_export_provenance(meta: BoundedReadMeta) -> dict[str, str]:
    """The ZIP export's headers, keyed by :data:`CORPUS_EXPORT_HEADERS`.

    Explicit on BOTH branches. A header present only when something went wrong
    trains readers to ignore its absence.
    """
    return {bounded_read.BOUNDED_READ_HEADER: bounded_read.header_value(meta)}


def _export_archive_name(row: WorkArtifact, used: set[str]) -> str:
    """A unique ``<kind>/<slug>.md`` path for one entry in a bulk archive.

    Grouped by ``kind`` so an extracted archive lands as ``plan/…``,
    ``prompt/…`` and so on rather than one flat heap of a thousand files.

    Uniqueness matters and is not free: the store's identity is
    ``(org, kind, slug, source_repo)``, so the SAME slug legitimately appears
    more than once — that is design decision D7 (source-qualified identity),
    which keeps both copies of a forked plan instead of destroying one. Six such
    forks exist in this fleet's corpus today. Collapsing them onto one archive
    entry would silently discard exactly the divergence the operator is meant to
    review, so a collision gets the source repo appended, then a numeric suffix.
    """
    kind = _EXPORT_SAFE_CHARS.sub("-", row.kind).strip("-.") or "unknown"
    base = _export_filename(row.slug)
    candidate = f"{kind}/{base}"
    if candidate in used:
        repo = _EXPORT_SAFE_CHARS.sub("-", row.source_repo or "").strip("-.")
        if repo:
            candidate = f"{kind}/{base[:-3]}__{repo}.md"
    suffix = 2
    while candidate in used:
        candidate = f"{kind}/{base[:-3]}__{suffix}.md"
        suffix += 1
    used.add(candidate)
    return candidate
