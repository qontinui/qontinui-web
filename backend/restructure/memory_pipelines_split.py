#!/usr/bin/env python3
"""Move ``memory.py``'s write and query pipelines into ``app/services``.

Usage (from anywhere)::

    python backend/restructure/memory_pipelines_split.py

``Coord-Restructure: memory_pipelines_split`` -- Phase 5 of plan
``2026-10-04-web-plan-library-and-memory-endpoints-hold-their-service-logic``.
The ``prepare`` edits cut the two route bodies at the line between request
handling (who may name which scope, the 429 and 409 shapes) and the pipeline;
everything else is a move (engine and refusals: ``module_split``). A second run
is a no-op. Test imports are retargeted by hand in the same PR.
"""

from __future__ import annotations

import sys
from pathlib import Path

if __package__ in (None, ""):  # run as a script
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from restructure.module_split import SplitSpec, Target, run

PREPARE = (
    # The principal leaves the router, which still derives it.
    (
        """    (§4.1). Both are derived HERE, from verified credentials, exactly as
    ``tenant_id`` already is — and for the same reason: a self-declared
""",
        """    (§4.1). Both are derived by the router's ``get_memory_tenant``, from
    verified credentials, exactly as ``tenant_id`` already is — and for the
    same reason: a self-declared
""",
    ),
    # One content-hash rule: the store's.
    (
        """def _content_hash(content: str) -> str:
    return hashlib.sha256(content.encode("utf-8")).hexdigest()


""",
        "",
    ),
    (
        "    content_hash = _content_hash(rc.text)\n",
        "    content_hash = store._content_hash(rc.text)\n",
    ),
    (
        "    hashes = [_content_hash(c) for c in contents]\n",
        "    hashes = [store._content_hash(c) for c in contents]\n",
    ),
    # The write pipeline reports a full quota; the route owns the 429.
    (
        '''        return await _write_records(resolved, principal, visibility, db)
    except store.DedupAgainstWithheldScope as exc:
        raise _withheld_duplicate_conflict() from exc


async def _write_records(
    payload: WriteRecordsRequest,
    principal: MemoryPrincipal,
    visibility: store.ScopeVisibility,
    db: AsyncSession,
) -> Any:
    """The body of :func:`write_records`, after its scope refusal.
''',
        '''        result = await write_batch(db, principal, resolved, visibility)
    except store.DedupAgainstWithheldScope as exc:
        raise _withheld_duplicate_conflict() from exc
    if isinstance(result, QuotaExceeded):
        # Mirror coord's warm-quota 429 shape (sessions.rs).
        return JSONResponse(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            content={
                "error": "memory_quota_exceeded",
                "used_bytes": result.used_bytes,
                "quota_bytes": result.quota_bytes,
                "used_rows": result.used_rows,
                "quota_rows": result.quota_rows,
            },
            # The tenant's storage quota: no window resets it, so no
            # Retry-After — only deleting rows or a larger quota frees it.
            headers=refusal_headers("memory-quota:tenant", "tenant"),
        )
    return result


@dataclass(frozen=True)
class QuotaExceeded:
    """The batch would exceed the tenant's quota; nothing was written."""

    used_bytes: int
    quota_bytes: int
    used_rows: int
    quota_rows: int


async def write_batch(
    db: AsyncSession,
    principal: MemoryPrincipal,
    payload: WriteRecordsRequest,
    visibility: store.ScopeVisibility,
) -> WriteRecordsResponse | QuotaExceeded:
    """Write one batch: redact, hash, check the quota, insert, link.
''',
    ),
    (
        """        # Mirror coord's warm-quota 429 shape (sessions.rs).
        return JSONResponse(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            content={
                "error": "memory_quota_exceeded",
                "used_bytes": usage.bytes,
                "quota_bytes": usage.quota_bytes,
                "used_rows": usage.row_count,
                "quota_rows": usage.quota_rows,
            },
            # The tenant's storage quota: no window resets it, so no
            # Retry-After — only deleting rows or a larger quota frees it.
            headers=refusal_headers("memory-quota:tenant", "tenant"),
        )
""",
        """        return QuotaExceeded(
            used_bytes=usage.bytes,
            quota_bytes=usage.quota_bytes,
            used_rows=usage.row_count,
            quota_rows=usage.quota_rows,
        )
""",
    ),
    # The query route resolves the agent ``scope_ref`` (it can refuse with a
    # 403), then hands the resolved payload over.
    (
        """    _refuse_withheld_scopes(principal, payload.scopes or [])
    visibility = scope_visibility(principal)

    # Left as ``None`` when""",
        '''    _refuse_withheld_scopes(principal, payload.scopes or [])
    visibility = scope_visibility(principal)
    # Resolved BEFORE the arms run: they are what reads it. The default scopes
    # never include ``agent``, so only a request naming it is resolved.
    if store.AGENT_SCOPE in (payload.scopes or ()):
        scope_ref = _resolve_agent_scope_ref(
            principal, visibility, store.AGENT_SCOPE, payload.scope_ref
        )
        payload = payload.model_copy(update={"scope_ref": scope_ref})
    return await run_query(db, principal, payload, visibility)


async def run_query(
    db: AsyncSession,
    principal: MemoryPrincipal,
    payload: MemoryQueryRequest,
    visibility: store.ScopeVisibility,
) -> MemoryQueryResponse:
    """Run every retrieval arm ``payload`` asks for, fuse, and shape the answer.

    ``payload`` carries the RESOLVED agent ``scope_ref``; the route documents
    the wire contract.
    """
    # Left as ``None`` when''',
    ),
    (
        """    # Resolved BEFORE the arms run: they are what reads it.
    scope_ref = (
        _resolve_agent_scope_ref(
            principal, visibility, store.AGENT_SCOPE, payload.scope_ref
        )
        if store.AGENT_SCOPE in scopes
        else payload.scope_ref
    )
""",
        "    scope_ref = payload.scope_ref\n",
    ),
)

SPEC = SplitSpec(
    source="app.api.v1.endpoints.memory",
    prepare=PREPARE,
    targets=(
        Target(
            module="app.services.memory_principal",
            docstring="The verified identity every memory operation is bound to.",
            names=("MemoryPrincipal",),
        ),
        Target(
            module="app.services.memory_write",
            docstring="""\
The memory write pipeline.

Calls the store as ``store.X``, so a test that patches the store intercepts it.
""",
            names=(
                "_USER_FK_CONSTRAINT",
                "_DEVICE_FK_CONSTRAINT",
                "_PROVENANCE_FK_CONSTRAINTS",
                "_is_provenance_fk_violation",
                "_violated_provenance_fk",
                "_write_degrading_dangling_provenance",
                "_log_provenance_degraded",
                "QuotaExceeded",
                "write_batch",
            ),
        ),
        Target(
            module="app.services.memory_query",
            docstring="""\
The memory query pipeline: retrieval arms, rank fusion, response shaping.

``memory_retrieval`` stays pure (no SQL, no I/O); this module does the I/O around
it. Calls the store as ``store.X``, so a test that patches the store intercepts it.
""",
            names=(
                "_DEFAULT_QUERY_SCOPES",
                "LINK_SEED_COUNT",
                "ARM_WEIGHTS",
                "run_query",
            ),
        ),
    ),
)


if __name__ == "__main__":
    raise SystemExit(run(SPEC))
