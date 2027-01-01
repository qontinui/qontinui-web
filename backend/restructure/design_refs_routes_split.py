#!/usr/bin/env python3
"""Split ``app/api/v1/endpoints/design_refs.py`` into a package of route modules.

Usage (from anywhere, on a clean checkout)::

    python backend/restructure/design_refs_routes_split.py
    ruff check --fix --select I backend/app/api/v1/endpoints/design_refs

``Coord-Restructure: design_refs_routes_split`` -- Phase 5 of plan
``2026-12-30-web-design-refs-routes-hold-rules-and-sql``. Three steps, moving
statements only:

1. the file becomes ``design_refs/__init__.py``, without its section banners;
2. ``_deps.py`` is cut out with ``module_split``: what several route modules
   use, and the dependencies other files override or list;
3. each route module is cut out with ``ops_split``, on a strict router of its
   own, and ``__init__`` includes them in the order of their first route.

Each step writes only if its engine accepts it, so a refusal in a later step
leaves the earlier ones applied: restore the checkout and fix the table. A
second run is a no-op.

Edit the callers by hand BEFORE the run: what ``app/core/evidence_posture.py``
and the tests take from the old file by name (``get_source_reader``,
``get_design_refs_storage``, ``get_principle_approver``, ``PrincipleApprover``)
comes from ``_deps``. A name still reached through the package is re-exported
by its ``__init__``.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

if __package__ in (None, ""):  # run as a script
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from restructure import module_split, ops_split
from restructure.module_split import BACKEND_DIR, SplitSpec, Target
from restructure.ops_split import DomainSpec, SplitRefused, first_route_line

PACKAGE = "app.api.v1.endpoints.design_refs"
ROUTER = "APIRouter(route_class=StrictQueryRoute)"

INIT_DOCSTRING = """\
The design reference library API — ``/api/v1/design-refs``.

Phase 1 of plan
``2026-11-13-design-reference-library-stores-described-web-examples-for-any-project-to-query``
(with the Phase 1b store routes folded in). The tables are in
``app/models/design_refs.py``; the shared logic is in the package
``app/services/design_refs``. Each route module registers on its own strict
router (an unknown query key is a 422) and this package includes them all;
``_deps`` holds who may call and what they share. Nothing is re-exported.
"""

DEPS = SplitSpec(
    # The plain name would resolve to the file step 1 has removed.
    source=f"{PACKAGE}.__init__",
    targets=(
        Target(
            module=f"{PACKAGE}._deps",
            docstring="""\
Who may call the design reference routes, and the lookups they share.

Every route resolves its caller with
:func:`app.api.v1.endpoints.memory.get_memory_tenant`: a coord device JWT, the
coord service token, or an operator's session, the tenant taken only from the
principal and every row filtered on it (no FK, no RLS — the image store's
posture). On top of that:

* **The operator gate** (``services.design_refs.access``). "Operator" is a human
  session of the owning tenant (``principal.actor == "operator"``); a device or
  service credential gets 403. It guards confirming a site context or a
  personality row, curation (review state, quality), takedown,
  approving/rejecting/cancelling capture jobs, and ``include_holdout=true``.
* **Approving or retiring a principle** additionally follows the taste
  ``get_labeller`` pattern: :func:`get_principle_approver` requires coord-tenant
  admin in the effective tenant (``require_coord_tenant_admin_target``) plus an
  authenticated user.
* **The rater is derived, never read**: operator → ``operator``, any other
  principal → ``ai``.
* **Source copies and replay bundles** go to an operator session or a device
  credential minted by pairing (``mint_provenance == "paired"``, the
  ``get_paired_device`` allowlist); a bootstrap-minted credential gets 403.
""",
            names=(
                "Principal",
                "Db",
                "get_design_refs_storage",
                "Storage",
                "gate_include_holdout",
                "derive_rater",
                "PrincipleApprover",
                "get_principle_approver",
                "get_source_reader",
                "SourceReader",
                "_owned",
                "_site_or_404",
                "_page_and_site",
                "_require_blobs",
            ),
        ),
    ),
)

#: ``module -> (names, copied names, docstring)``.
MODULES: dict[str, tuple[tuple[str, ...], tuple[str, ...], str]] = {
    "captures": (
        (
            "API_ROOT",
            "MAX_BLOB_BYTES",
            "_CHUNK",
            "PRESIGNED_PUT_SECONDS",
            "Tier",
            "_stream_path",
            "_blob_tier",
            "create_upload",
            "_hash_stream",
            "_record_blob",
            "put_blob",
            "verify_upload",
            "create_capture",
            "list_captures",
            "get_capture",
            "create_capture_source",
            "create_replay_bundle",
            "_RANGE_RE",
            "_parse_range",
            "_open_range",
            "_CAPTURED_BYTES_CSP",
            "_stream_blob",
            "_safe_filename",
            "_safe_header",
            "_capture_for_reader",
            "get_capture_source",
            "get_capture_bundle",
        ),
        ("logger",),
        """\
Uploads, captures, and the stored source copies and replay bundles.

Source copies and replay bundles stream through
``GET /captures/{id}/source/{part}`` and ``GET /captures/{id}/bundle`` to an
operator session or a device credential minted by pairing
(``_deps.get_source_reader``). No storage URL is ever returned for these blobs,
and the bytes are never rendered on this origin: they are served as an
``application/octet-stream`` attachment under
``Content-Security-Policy: sandbox; default-src 'none'``. A confirmed holdout's
copies and bundle are hidden from a paired device, as its page is.
""",
    ),
    "records": (
        (
            "_apply_edits",
            "create_site",
            "list_sites",
            "get_site",
            "update_site",
            "confirm_context",
            "create_page",
            "list_pages",
            "get_page",
            "update_page",
            "_check_steps",
            "create_flow",
            "list_flows",
            "get_flow",
            "update_flow",
            "create_component",
            "list_components",
            "get_component",
            "update_component",
            "create_fingerprints",
            "_level_target",
            "create_description",
            "list_descriptions",
            "update_description",
            "_REVIEWABLE",
            "review_record",
            "list_corrections",
        ),
        (),
        """\
The described records and their review: sites, pages, flows, components,
asset fingerprints, descriptions, curation and the correction log.

The holdout split is assigned when the site is created (``POST /sites``), by the
domain hash alone (``services.design_refs.sites.intake_split``), and never
changes. These reads are the worker's plumbing: they hide a CONFIRMED holdout
from a non-operator but keep every unconfirmed site visible, whatever its split,
so a worker can attach pages to a site it just created. Confirming a site's
context, and curation (review state, quality), are the operator's. The
correction log carries the operator's edits, so it is operator-only: an AI judge
never sees the operator's judgements of a holdout.
""",
    ),
    "capture_jobs": (
        (
            "create_capture_job",
            "create_capture_jobs_batch",
            "list_capture_jobs",
            "get_capture_job",
            "claim_capture_job",
            "update_capture_job",
            "retry_capture_job",
            "complete_capture_job",
        ),
        (),
        """\
The capture queue's routes. Every rule and every write is in
``services.design_refs.capture_jobs``; a route here commits and answers.
""",
    ),
    "agent_reads": (
        (
            "search_examples",
            "get_example",
            "similar_by_style",
            "compare_to_references",
        ),
        (),
        """\
The agent-facing reads: search, one example, and the two rankings.

They never return a holdout site. A CONFIRMED REFERENCE site is served in full;
a page of a reference site whose context is not yet confirmed is served as
measured facts only. Only an operator principal may pass ``include_holdout=true``
(the review UI); any other caller sending it gets 403
(``_deps.gate_include_holdout``). The queries are in
``services.design_refs.search`` and ``services.design_refs.examples``.
""",
    ),
    "judgements": (
        (
            "MIN_BENCH_PAIRS",
            "_dimension",
            "_require_target",
            "create_rating",
            "_distributions",
            "list_ratings",
            "create_comparison",
            "list_comparisons",
            "_trait",
            "create_personality",
            "confirm_personality",
            "list_personality",
            "corpus_balance",
            "create_judge_bench_run",
            "list_judge_bench_runs",
        ),
        (),
        """\
Ratings, comparisons, personality rows, and how judges and corpus measure up.

``rater_kind`` and every confirmed state come from the credential arm
(``_deps.derive_rater``): a ``rater_kind`` in the body is ignored. A non-operator
never sees an OPERATOR judgement that touches a site which is not a confirmed
reference, decided per row over every target it names, so a comparison of a
reference page against a holdout one is hidden through either side.
""",
    ),
    "principles": (
        (
            "_principle_out",
            "create_principle",
            "_in_scope",
            "list_principles",
            "get_principle",
            "attach_evidence",
            "approve_principle",
            "retire_principle",
        ),
        (),
        """\
Design principles and the evidence behind them.

Approving or retiring one needs more than the operator gate: see
``_deps.get_principle_approver``. ``GET /principles`` evidence follows the
agent-facing rule: it names a CONFIRMED REFERENCE site only.
""",
    ),
    "takedown": (
        (
            "takedown",
            "list_do_not_capture",
        ),
        ("logger",),
        """\
Taking a domain out of the library, and the do-not-capture list.

The takedown is one transaction (``services.design_refs.takedown``); the objects
are deleted from the store after it commits.
""",
    ),
    "vocab": (
        (
            "get_vocab",
            "put_style_family",
            "put_dimension",
            "put_trait",
        ),
        (),
        """\
The vocabularies: style families, dimensions and traits.

They are global, not a tenant's, and written only by a qontinui superuser.
""",
    ),
}


def _specs(source: str) -> dict[str, DomainSpec]:
    """The route modules, ordered by their first route in the unsplit file."""
    return {
        name: DomainSpec(
            names=names,
            order=first_route_line(source, names),
            copy=copy,
            router=ROUTER,
            docstring=docstring,
        )
        for name, (names, copy, docstring) in MODULES.items()
    }


def _only(text: str, old: str, new: str) -> str:
    if text.count(old) != 1:
        raise SplitRefused(f"{old[:60]!r} occurs {text.count(old)}x in the source")
    return text.replace(old, new)


def main() -> int:
    source_path = module_split.module_path(PACKAGE)
    init_path = module_split.module_path(PACKAGE, package=True)
    if not source_path.exists():
        targets = [DEPS.targets[0].module, *(f"{PACKAGE}.{n}" for n in MODULES)]
        missing = [t for t in targets if not module_split.module_path(t).exists()]
        if missing or not init_path.exists():
            print(f"REFUSED {PACKAGE}: source and targets gone: {missing}")
            return 1
        print(f"no-op: {PACKAGE} is already split")
        return 0
    source = source_path.read_bytes().decode("utf-8")
    try:
        specs = _specs(source)
        header = source[: source.index('"""\n', 3) + 4]
        text = re.sub(r"^# ═.*\n+", "", source, flags=re.MULTILINE)
        text = _only(text, header, f'"""{INIT_DOCSTRING}"""\n')
        module_split.apply({init_path: text, source_path: None})
        module_split.apply(module_split.plan_split(DEPS))
        for name, spec in specs.items():
            ops_split.apply(
                ops_split.plan_split(
                    name,
                    spec,
                    package_dir=init_path.parent,
                    package_module=PACKAGE,
                    tests_dir=BACKEND_DIR / "tests",
                    scan_dirs=(BACKEND_DIR / "app", BACKEND_DIR / "tests"),
                )
            )
        # Every user of the logger has a copy by now.
        text = init_path.read_bytes().decode("utf-8")
        text = _only(text, "logger = structlog.get_logger(__name__)\n\n", "")
        text = _only(text, "import structlog\n", "")
        module_split.apply({init_path: text})
    except SplitRefused as exc:
        print(f"REFUSED {PACKAGE}: {exc}", file=sys.stderr)
        return 1
    for path in sorted(init_path.parent.glob("*.py")):
        lines = path.read_text(encoding="utf-8").count("\n")
        print(f"{path.relative_to(BACKEND_DIR).as_posix()}: {lines} lines")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
