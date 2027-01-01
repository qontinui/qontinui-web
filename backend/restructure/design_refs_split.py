#!/usr/bin/env python3
"""Split ``app/services/design_refs.py`` into the ``design_refs/`` package.

Usage (from anywhere)::

    python backend/restructure/design_refs_split.py

``Coord-Restructure: design_refs_split`` -- Phase 2 of plan
``2026-12-30-web-design-refs-routes-hold-rules-and-sql``. Moves statements only
(engine and refusals: ``module_split``); a second run is a no-op. The package
re-exports nothing, so the callers' imports are edited by hand in the same
change.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

if __package__ in (None, ""):  # run as a script
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from restructure.module_split import SplitSpec, Target, module_path, run

PACKAGE = "app.services.design_refs"


def _prepare() -> tuple[tuple[str, str], ...]:
    """Delete what has no destination: ``__all__``, the unused ``_now`` and the
    section banners (each module is one section). Empty once the source is gone."""
    path = module_path(PACKAGE)
    if not path.exists():
        return ()
    source = path.read_bytes().decode("utf-8")
    exports = source[source.index("\n\n__all__ = [") :]
    clock = "def _now() -> datetime:\n    return datetime.now(UTC)\n\n\n"
    banners = re.findall(r"^# ═.*\n+", source, flags=re.MULTILINE)
    return tuple((cut, "") for cut in [exports.rstrip("\n"), clock, *banners])


SPEC = SplitSpec(
    source=PACKAGE,
    whole=True,
    reexport=False,
    init_docstring="""\
Domain logic of the design reference library (``design_refs`` schema).

Plan ``2026-11-13-design-reference-library-stores-described-web-examples-for-any-project-to-query``,
Phase 1. The routes live in ``app/api/v1/endpoints/design_refs``. Each module
holds one responsibility; import from the module, this package re-exports
nothing. No module here commits: the route that owns the request does.

* ``sites`` — domains, the holdout split and who may see a site.
* ``blobs`` — blob keys, and deleting the objects behind them.
* ``capture_jobs`` — what may be captured, and the state of a capture job.
* ``search`` — the candidates an agent read may serve, and their ranking.
* ``examples`` — measured facts and the distance between token sets.
* ``judgements`` — correlations between the judged dimensions.
* ``takedown`` — the takedown, whole: it is one transaction.
""",
    prepare=_prepare(),
    targets=(
        Target(
            module=f"{PACKAGE}.sites",
            docstring="""\
Sites of the design reference library: domains, the holdout split, visibility.

* **The holdout split** — :func:`intake_split`: the domain hash alone,
  assigned when the site is created.
* **Read filters** — :func:`public_tier_select` (the public-tier filter: zero
  private rows), :func:`agent_visible` / :func:`is_agent_reference` (confirmed
  reference sites only), :func:`is_hidden_holdout` (confirmed holdouts, hidden
  from CRUD) and :func:`facts_visible` (reference sites, any confirmation).
* **Principle support** — :func:`reference_support`.
""",
            names=(
                "HOLDOUT_BUCKETS",
                "LEVEL_MODELS",
                "normalise_domain",
                "url_domain_and_path",
                "domain_bucket",
                "intake_split",
                "public_tier_select",
                "apply_public_tier",
                "agent_visible",
                "facts_visible",
                "is_agent_reference",
                "is_agent_reference_state",
                "is_hidden_holdout",
                "site_labels",
                "target_sites",
                "evidence_site_ids",
                "site_splits",
                "reference_support",
            ),
        ),
        Target(
            module=f"{PACKAGE}.blobs",
            docstring="""\
Blobs of the design reference library: their keys, and deleting the objects.

A key is tier-prefixed and content-addressed
(``design-refs/<tier>/<tenant>/sha256/<h[:2]>/<h><ext>``), through
:func:`app.services.storage.content_addressed_key`.
""",
            names=(
                "KEY_ROOT",
                "_KEY_RE",
                "blob_prefix",
                "blob_key",
                "ParsedKey",
                "parse_blob_key",
                "referenced_keys",
                "delete_objects",
            ),
        ),
        Target(
            module=f"{PACKAGE}.capture_jobs",
            docstring="Capture jobs: what may be captured, and the do-not-capture list.",
            names=(
                "is_capturable_url",
                "_canonical_host",
                "_canonical_path",
                "_resolve_dot_segments",
                "covering_entry",
                "blocked_by_do_not_capture",
                "path_covered",
                "INVALID_URL_JOB_ERROR",
                "DO_NOT_CAPTURE_JOB_ERROR",
                "_cancel_covered_jobs",
            ),
        ),
        Target(
            module=f"{PACKAGE}.search",
            docstring="Hybrid search: the candidates an agent read may serve, and their rank.",
            names=(
                "SEARCH_CANDIDATE_CAP",
                "_DNS_LABEL",
                "_DOMAIN_RE",
                "measured_domain",
                "SearchQuery",
                "SearchOutcome",
                "Hit",
                "_entity_select",
                "_proposed_group",
                "_median_facets",
                "Candidates",
                "candidate_entities",
                "candidates",
                "page_medians",
                "latest_personality",
                "personality_distance",
                "search",
            ),
        ),
        Target(
            module=f"{PACKAGE}.examples",
            docstring="""\
Measured facts of a captured page, and the distance between two token sets.

Known residual of the measured-facts reads (plan Phase 2): a device writes the
KEYS of ``tokens``, ``layout_bands`` and ``motion_summary`` and the viewport
words of a capture, and without a token vocabulary a grammar can bound their
shape but not their meaning. What reaches an agent is therefore
device-controlled snake_case identifiers: at most 32 characters each, at most
:data:`MEASURED_MAX_KEYS` keys per object, :data:`MEASURED_MAX_LIST_ITEMS` items
per list, :data:`MEASURED_NODE_BUDGET` nodes per field, 24-character viewport
tokens and :data:`MEASURED_MAX_VIEWPORTS` of them. Never a string value, a
blob key, a sentence-shaped key or a free-text URL part. Operator curation or
confirmation removes a site's measured facts from this arm (the page leaves
``similar-by-style`` and ``/examples``, or turns into the full confirmed
record). ``tests/test_design_refs_api.py`` asserts each cap.
""",
            names=(
                "_flatten",
                "is_stated_unknown_token_set",
                "is_measured_token_set",
                "token_distance",
                "WITHHELD",
                "token_differences",
                "_MEASURED_KEY_RE",
                "_VIEWPORT_RE",
                "_MAX_MEASURED_INT",
                "_URL_MAX_CHARS",
                "_FACETS_METHOD_RE",
                "_PATH_SEGMENT_RE",
                "_URL_MAX_SEGMENTS",
                "MEASURED_MAX_KEYS",
                "MEASURED_MAX_LIST_ITEMS",
                "MEASURED_NODE_BUDGET",
                "MEASURED_MAX_VIEWPORTS",
                "MEASURED_MAX_CAPTURES",
                "_MEASURED_MAX_DEPTH",
                "_is_number",
                "measured_viewport",
                "measured_viewports",
                "measured_url",
                "numeric_only",
                "_numeric_walk",
                "_DROPPED",
                "measured_capture",
            ),
        ),
        Target(
            module=f"{PACKAGE}.judgements",
            docstring="Judgements: the correlation report (Human judgement item 5).",
            names=(
                "FLAG_MIN_N",
                "FLAG_MIN_ABS_R",
                "Correlation",
                "pearson",
                "correlation_report",
                "flagged_keys",
            ),
        ),
        Target(
            module=f"{PACKAGE}.takedown",
            docstring="""\
The takedown: rows, judgement rows and reference-counted blobs.

One transaction, so one module. The caller commits, then deletes the objects.
""",
            names=(
                "TakedownOutcome",
                "_rowcount",
                "_ids",
                "_record_keys",
                "takedown",
            ),
        ),
    ),
)


if __name__ == "__main__":
    raise SystemExit(run(SPEC))
