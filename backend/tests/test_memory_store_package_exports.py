"""The ``memory_store`` package exports every name its single module defined.

``PRE_SPLIT_NAMES`` was generated once, by AST, from
``app/services/memory_store.py`` at ``36497a196``, the last commit before
``restructure/memory_store_split.py`` turned it into a package. Callers use
``store.X`` and tests patch ``setattr(store, "X", ...)``, so a name missing here
is a broken caller. ``logger`` is absent on purpose: each submodule has its own.

Add a name when a submodule gains one callers need; removing one is a decision
about its callers, not a cleanup.
"""

from app.services import memory_store as store

PRE_SPLIT_NAMES = [
    "AGENT_SCOPE",
    "ARM_LIMIT",
    "BRIDGE_SOURCE_NAME",
    "ClaimedMemoryJob",
    "DEFAULT_MEMORY_QUOTA_BYTES",
    "DEFAULT_MEMORY_ROW_QUOTA",
    "DedupAgainstWithheldScope",
    "JOB_CLAIM_STALE_MINUTES",
    "JOB_KINDS",
    "JOB_MAX_ATTEMPTS",
    "JobKindMismatchError",
    "JobNotClaimedError",
    "JobResultShapeError",
    "LINK_RELATION_WEIGHTS",
    "MemoryContentFacets",
    "MemoryFacetAge",
    "MemoryFacetImportance",
    "MemoryJobInput",
    "MemoryLinkInsert",
    "MemoryRecordInsert",
    "NARROW_SCOPES",
    "ReindexRow",
    "ScopeVisibility",
    "SupersedeRefused",
    "TenantMemoryUsage",
    "UNRESTRICTED",
    "_ANCHOR_MERGE_CONFLICT_ACTION",
    "_ANCHOR_UNION_EXPR",
    "_BUCKET_FACET_COLUMNS",
    "_EFFECTIVE_NOW_ROW_SQL",
    "_EFFECTIVE_NOW_SQL",
    "_FACET_AGE_DAYS_SQL",
    "_LIKE_ESCAPE",
    "_LIVE_DEDUP_PREDICATE",
    "_LIVE_JOB_INPUT_DEDUP_PREDICATE",
    "_PART_SUFFIX_RE",
    "_POSIX_CLASS_NAMES",
    "_RETENTION_SCORE_SQL",
    "_RETRIEVAL_LIVE_PREDICATE",
    "_UNMIGRATED_PROBE",
    "_UUID_TEXT_RE",
    "_anchor_merge_conflict_action",
    "_anchor_restorable",
    "_anchors_json",
    "_content_hash",
    "_expanding_scope_binds",
    "_finish_job",
    "_format_pgvector_opt",
    "_like_prefix",
    "_live_dedup_predicate",
    "_live_predicate_for",
    "_lock_claimed_job",
    "_not_lifecycle_held",
    "_parse_input_texts",
    "_retention_score_sql",
    "_scan_bracket_group",
    "_scope_exclusion",
    "_scope_params",
    "_supersede_target_is_safe",
    "_target_scope_exclusion",
    "_translate_bracket_group",
    "_validity_filters",
    "_visible_conditions",
    "anchor_gone_sweep",
    "anchored_search",
    "apply_merge",
    "bump_access",
    "claim_jobs",
    "cluster_items_from_rows",
    "compute_retention_scores",
    "count_lifecycle_held",
    "decay_invalidate",
    "decay_prune",
    "degrade_stale_session_vectors",
    "embedding_coverage",
    "embedding_job_input",
    "enqueue_jobs",
    "existing_hashes",
    "expire_closed_session_records",
    "facets",
    "fetch_bridge_source_contents",
    "fetch_cluster_candidates",
    "fetch_outbound_links",
    "fetch_records",
    "fetch_reindex_batch",
    "find_by_hash",
    "find_near_duplicate_pairs",
    "find_orphaned_document_parts",
    "find_supersede_cycles",
    "find_supersede_edges_into_non_live",
    "format_pgvector",
    "fts_search",
    "get_job_kind",
    "get_record",
    "get_record_by_id",
    "get_usage",
    "glob_to_posix_regex",
    "graph_edges",
    "has_unmigrated_vectors",
    "insert_links_batch",
    "insert_record",
    "insert_records_batch",
    "job_counts",
    "link_expansion",
    "list_bridge_source_keys",
    "list_bridged_records",
    "list_records_page",
    "list_tenants_with_live_records",
    "live_row_count",
    "mark_superseded",
    "merge_record_source",
    "parse_pgvector",
    "reap_stale_claims",
    "record_embedding_result",
    "record_job_failure",
    "record_synthesis_result",
    "resolve_link_targets",
    "set_lifecycle_hold",
    "supersede_many",
    "synthesis_job_input",
    "tombstone_record",
    "update_embeddings",
    "vector_search",
]


def test_the_package_exports_exactly_the_pre_split_names() -> None:
    assert sorted(store.__all__) == PRE_SPLIT_NAMES


def test_every_exported_name_is_bound() -> None:
    missing = [name for name in PRE_SPLIT_NAMES if not hasattr(store, name)]
    assert missing == []


def test_a_patch_on_the_package_reaches_the_one_cross_module_call() -> None:
    """``jobs`` must look ``insert_record`` up on the package at call time.

    Bound by name instead, ``setattr(store, "insert_record", ...)`` would leave
    ``record_synthesis_result`` calling the real function.
    """
    from app.services.memory_store import jobs

    assert jobs.store is store
    assert not hasattr(jobs, "insert_record")
