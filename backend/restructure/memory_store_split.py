#!/usr/bin/env python3
"""Split ``app/services/memory_store.py`` into the ``memory_store/`` package.

Usage (from anywhere)::

    python backend/restructure/memory_store_split.py

``Coord-Restructure: memory_store_split`` -- Phase 4 of plan
``2026-10-04-web-plan-library-and-memory-endpoints-hold-their-service-logic``.
Moves statements only (engine and refusals: ``module_split``); a second run is a
no-op. The guard entries and tests that name the old path are edited by hand in
the same PR.
"""

from __future__ import annotations

import sys
from pathlib import Path

if __package__ in (None, ""):  # run as a script
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from restructure.module_split import SplitSpec, Target, run

PACKAGE = "app.services.memory_store"

SPEC = SplitSpec(
    source=PACKAGE,
    whole=True,
    init_docstring="""\
Data access for ``coord.memory_records`` — the tenant agentic memory.

Phases 1 + 4 + 5 of plan ``2026-07-10-tenant-agentic-memory-web-backend``.

ALL SQL touching the memory substrate (``coord.memory_records``, its links and
jobs, the ``coord.tenant_policies`` quota knobs and the ``coord.memories_latest``
bridge reads) lives in this package. Each submodule holding ``coord.*`` SQL is
vetted into ``WRITE_PATH_FOLLOWUP`` in
``tests/test_coord_schema_boundary_guard.py``: web owns this substrate (its schema
ships in web's own alembic migration ``coord_memory_records``), so the memory API
reads and writes it directly over web's shared-Postgres session, the same posture
as the ``Device`` / ``TestTarget`` write paths.

Callers use ``from app.services import memory_store as store`` and ``store.X``;
every public and private name of the package is re-exported here. A submodule that
calls a sibling function tests patch on ``store`` calls it as ``store.X`` too, so
the patch intercepts.

Schema reference: ``backend/alembic/versions/coord_memory_records.py`` (and
``coord_memories.py`` / ``coord_tenant_scope_columns.py`` for the
``coord.memories_latest`` view the MEMORY.md bridge mirrors).

Lifecycle SQL discipline: the decay sweep's retention-score expression mirrors the
pure-Python :func:`app.services.memory_lifecycle.retention_score` formula exactly;
``tests/test_memory_lifecycle_db.py`` asserts the two agree on seeded rows.
""",
    # The comment moves into a package of modules; "this module" would be wrong.
    prepare=(
        (
            "dedup lookup and every ON CONFLICT target in this module MUST use exactly",
            "dedup lookup and every ON CONFLICT target in this package MUST use exactly",
        ),
    ),
    # Tests patch ``insert_record`` on the package, so the one cross-module call
    # to it goes through the package attribute at call time (plan D4).
    rewrites={
        "record_synthesis_result": (
            ("await insert_record(", "await store.insert_record("),
        ),
    },
    extra_imports={"store": "from app.services import memory_store as store"},
    targets=(
        Target(
            module=f"{PACKAGE}._sql",
            docstring="""\
Shared SQL fragments of the memory store.

Predicates and expressions more than one store module splices into its SQL. This
module imports none of the others, which is what keeps the package acyclic. It
holds no ``coord.*`` literal, so it has no entry in the boundary guard's
``WRITE_PATH_FOLLOWUP``.
""",
            names=(
                "_live_dedup_predicate",
                "_LIVE_DEDUP_PREDICATE",
                "_live_predicate_for",
                "_LIVE_JOB_INPUT_DEDUP_PREDICATE",
                "_EFFECTIVE_NOW_ROW_SQL",
                "_EFFECTIVE_NOW_SQL",
                "_RETRIEVAL_LIVE_PREDICATE",
                "_retention_score_sql",
                "_RETENTION_SCORE_SQL",
                "_not_lifecycle_held",
            ),
        ),
        Target(
            module=f"{PACKAGE}.records",
            docstring="``coord.memory_records`` CRUD, quota, facets and the retrieval arms.",
            names=(
                "DEFAULT_MEMORY_QUOTA_BYTES",
                "DEFAULT_MEMORY_ROW_QUOTA",
                "ARM_LIMIT",
                "NARROW_SCOPES",
                "SupersedeRefused",
                "_supersede_target_is_safe",
                "_ANCHOR_UNION_EXPR",
                "_ANCHOR_MERGE_CONFLICT_ACTION",
                "AGENT_SCOPE",
                "ScopeVisibility",
                "UNRESTRICTED",
                "_scope_params",
                "_visible_conditions",
                "_scope_exclusion",
                "_target_scope_exclusion",
                "_expanding_scope_binds",
                "DedupAgainstWithheldScope",
                "_anchor_merge_conflict_action",
                "_anchors_json",
                "format_pgvector",
                "_format_pgvector_opt",
                "_content_hash",
                "TenantMemoryUsage",
                "get_usage",
                "embedding_coverage",
                "MemoryFacetAge",
                "MemoryFacetImportance",
                "MemoryContentFacets",
                "_BUCKET_FACET_COLUMNS",
                "facets",
                "insert_record",
                "MemoryRecordInsert",
                "insert_records_batch",
                "existing_hashes",
                "find_by_hash",
                "_FACET_AGE_DAYS_SQL",
                "live_row_count",
                "_validity_filters",
                "_LIKE_ESCAPE",
                "_like_prefix",
                "_UNMIGRATED_PROBE",
                "has_unmigrated_vectors",
                "vector_search",
                "fts_search",
                "_POSIX_CLASS_NAMES",
                "_scan_bracket_group",
                "_translate_bracket_group",
                "glob_to_posix_regex",
                "anchored_search",
                "fetch_records",
                "bump_access",
                "get_record",
                "get_record_by_id",
                "mark_superseded",
                "tombstone_record",
                "list_records_page",
            ),
        ),
        Target(
            module=f"{PACKAGE}.links",
            docstring="The ``coord.memory_links`` graph layer.",
            banners=("Librarian Phase 4 — coord.memory_links graph layer",),
            names=(
                "LINK_RELATION_WEIGHTS",
                "MemoryLinkInsert",
                "resolve_link_targets",
                "insert_links_batch",
                "fetch_outbound_links",
                "link_expansion",
                "graph_edges",
            ),
        ),
        Target(
            module=f"{PACKAGE}.lifecycle",
            docstring="Lifecycle sweeps over ``coord.memory_records``.",
            banners=("Phase 4 — lifecycle sweeps (decay / consolidation / reindex)",),
            names=(
                "parse_pgvector",
                "compute_retention_scores",
                "_anchor_restorable",
                "decay_invalidate",
                "anchor_gone_sweep",
                "decay_prune",
                "list_tenants_with_live_records",
                "_UUID_TEXT_RE",
                "expire_closed_session_records",
                "set_lifecycle_hold",
                "count_lifecycle_held",
                "find_near_duplicate_pairs",
                "apply_merge",
                "fetch_cluster_candidates",
                "supersede_many",
            ),
        ),
        Target(
            module=f"{PACKAGE}.corruption",
            docstring="Supersede-corruption detection and embedding reindex.",
            banners=("Corruption detection (Change 4)",),
            names=(
                "_PART_SUFFIX_RE",
                "find_supersede_cycles",
                "find_supersede_edges_into_non_live",
                "find_orphaned_document_parts",
                "cluster_items_from_rows",
                "ReindexRow",
                "fetch_reindex_batch",
                "degrade_stale_session_vectors",
                "update_embeddings",
            ),
        ),
        Target(
            module=f"{PACKAGE}.bridge",
            docstring="The MEMORY.md bridge (``coord.memories_latest`` to ``memory_records``).",
            banners=(
                "Phase 5 — MEMORY.md bridge (coord.memories_latest → memory_records)",
            ),
            names=(
                "BRIDGE_SOURCE_NAME",
                "list_bridge_source_keys",
                "fetch_bridge_source_contents",
                "list_bridged_records",
                "merge_record_source",
            ),
        ),
        Target(
            module=f"{PACKAGE}.jobs",
            docstring="The generic, kind-dispatched job queue (``coord.memory_jobs``).",
            banners=(
                "Phase 2 — the generic, kind-dispatched job queue (coord.memory_jobs)",
            ),
            names=(
                "JOB_CLAIM_STALE_MINUTES",
                "JOB_MAX_ATTEMPTS",
                "JOB_KINDS",
                "JobNotClaimedError",
                "JobKindMismatchError",
                "JobResultShapeError",
                "MemoryJobInput",
                "ClaimedMemoryJob",
                "_parse_input_texts",
                "synthesis_job_input",
                "embedding_job_input",
                "enqueue_jobs",
                "claim_jobs",
                "get_job_kind",
                "_lock_claimed_job",
                "record_synthesis_result",
                "record_embedding_result",
                "record_job_failure",
                "_finish_job",
                "reap_stale_claims",
                "job_counts",
            ),
        ),
    ),
)


if __name__ == "__main__":
    raise SystemExit(run(SPEC))
