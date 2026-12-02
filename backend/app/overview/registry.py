"""Every editable overview resource, declared once.

Plan ``2026-09-20-overview-authoring-layer`` §2. The generic router
(:mod:`app.overview.router`) builds the CRUD routes for every entry that
names a store; the catalog route serves every entry's permission and JSON
Schemas to the frontend editing kit, so the form validates against exactly
what the API enforces. A new resource is an entry here plus its store (and a
migration if it owns tables) — not a new endpoint file.

``tests/test_overview_authoring.py`` asserts the registry is EXHAUSTIVE: every
table in the ``overview`` schema is owned by an entry or listed in
:data:`EXCLUDED_TABLES` with a reason. That is what stops a resource shipping
without audit or permissions.
"""

from __future__ import annotations

from app.overview.costs import (
    cost_category_store,
    cost_entry_store,
    recurring_cost_store,
)
from app.overview.estimates import estimate_store
from app.overview.files import FileRead, file_store
from app.overview.intent_documents import (
    IntentDocumentCreate,
    IntentDocumentRead,
    IntentDocumentUpdate,
    intent_document_store,
)
from app.overview.milestones import milestone_store
from app.overview.pages import PageCreate, PageRead, PageUpdate, page_store
from app.overview.phase_progress import phase_progress_store
from app.overview.reports import (
    REPORT_SERVED_TEXT,
    SNAPSHOT_SERVED_TEXT,
    ReportCreate,
    ReportSnapshotCreate,
    ReportSnapshotRead,
    ReportSnapshotUpdate,
    ReportUpdate,
    StakeholderReportRead,
    report_snapshot_store,
    report_store,
)
from app.overview.resource import ResourceSpec
from app.schemas.overview import (
    EstimateCreate,
    EstimateRead,
    EstimateUpdate,
    MilestoneCreate,
    MilestoneRead,
    MilestoneUpdate,
    OverviewSettingsRead,
    OverviewSettingsWrite,
    PhaseProgressRead,
    PhaseProgressUpdate,
)
from app.schemas.overview_costs import (
    CostCategoryCreate,
    CostCategoryRead,
    CostCategoryUpdate,
    CostEntryCreate,
    CostEntryRead,
    CostEntryUpdate,
    RecurringCostCreate,
    RecurringCostRead,
    RecurringCostUpdate,
)
from app.spend.resources import (
    SpendRuleCreate,
    SpendRuleRead,
    SpendRuleUpdate,
    VendorCreate,
    VendorRead,
    VendorUpdate,
    spend_rule_store,
    vendor_store,
)

REGISTRY: dict[str, ResourceSpec] = {
    spec.name: spec
    for spec in (
        ResourceSpec(
            name="intent_documents",
            path="intent-documents",
            title="The project's description",
            description=(
                "What the project is, what it is working towards, how success "
                "is measured and who it is for. Stored in coord as the tenant's "
                "intent documents; addressed '<kind>:<name>'. 'visibility' "
                "(internal / shared, from the document's frontmatter; absent or "
                "unknown reads internal) says who outside the team may read it."
            ),
            permission="coord_admin",
            # A caller without a team role reads only documents marked
            # `visibility: shared` (the store filters). Coord filters the same
            # way at its own doors (that plan's Phase 10); this is the second
            # line.
            outside_read="marked",
            read_model=IntentDocumentRead,
            create_model=IntentDocumentCreate,
            update_model=IntentDocumentUpdate,
            operations=frozenset({"list", "get", "create", "update"}),
            list_filters=("kind",),
            store=intent_document_store,
        ),
        ResourceSpec(
            name="estimates",
            path="estimates",
            title="Estimates",
            description=(
                "The estimate a project is approved against: a head row and its "
                "content graph (roles, phases with tasks and per-role efforts, "
                "the phase x role FTE matrix, price tiers, cost lines, calendar "
                "breaks). 'content' on a create or update replaces the whole "
                "graph in the same version as the head fields beside it; a list "
                "read carries no graph (content is null). A phase whose code a "
                "content write keeps keeps its id and its progress; progress "
                "(actual dates, gate outcomes) is written through phase_progress, "
                "never through content. Derived figures: GET "
                "/estimates/{id}/rollup and /estimates/{id}/forecast. Money is "
                "integer micros."
            ),
            permission="editing_roles",
            read_model=EstimateRead,
            create_model=EstimateCreate,
            update_model=EstimateUpdate,
            operations=frozenset({"list", "get", "create", "update", "delete"}),
            store=estimate_store,
            tables=(
                "estimates",
                "phases",
                "phase_tasks",
                "roles",
                "task_efforts",
                "phase_allocations",
                "price_tiers",
                "cost_lines",
                "calendar_breaks",
            ),
        ),
        ResourceSpec(
            name="phase_progress",
            path="phase-progress",
            title="Phase progress",
            description=(
                "What actually happened in each phase of an estimate: actual "
                "start and end, and the gate's outcome (pending / passed / "
                "failed / waived, with the date it was decided and a note). "
                "The id is the phase's id; the plan fields beside them are the "
                "estimate's and read-only here. Versioned apart from the "
                "estimate, so recording progress never conflicts with an "
                "estimate save. A list reads one estimate's phases: "
                "?estimate_id=, else the baseline. No create or delete — "
                "phases come from the estimate's plan. The phases table itself "
                "is owned by estimates."
            ),
            permission="editing_roles",
            read_model=PhaseProgressRead,
            update_model=PhaseProgressUpdate,
            operations=frozenset({"list", "get", "update"}),
            list_filters=("estimate_id",),
            store=phase_progress_store,
        ),
        ResourceSpec(
            name="milestones",
            path="milestones",
            title="Milestones",
            description=(
                "Dated markers on the Timeline — pilots, first value, any other "
                "milestone — each optionally tied to a phase of this project's "
                "estimate (a phase that goes detaches it, as a logged write). "
                "A milestone is done exactly when it has a completed_date. "
                "Filters: phase_id (repeatable; 'none' for unphased), status."
            ),
            permission="editing_roles",
            read_model=MilestoneRead,
            create_model=MilestoneCreate,
            update_model=MilestoneUpdate,
            operations=frozenset({"list", "get", "create", "update", "delete"}),
            list_filters=("phase_id", "status"),
            store=milestone_store,
            tables=("milestones",),
        ),
        ResourceSpec(
            name="cost_categories",
            path="cost-categories",
            title="Cost categories",
            description=(
                "The headings costs are grouped under on the Costs page. Names "
                "are unique per project, ignoring case (409 name_taken). A "
                "category still used by a cost or a recurring cost cannot be "
                "deleted (409 category_in_use)."
            ),
            permission="editing_roles",
            read_model=CostCategoryRead,
            create_model=CostCategoryCreate,
            update_model=CostCategoryUpdate,
            operations=frozenset({"list", "get", "create", "update", "delete"}),
            store=cost_category_store,
            tables=("cost_categories",),
        ),
        ResourceSpec(
            name="recurring_costs",
            path="recurring-costs",
            title="Recurring costs",
            description=(
                "Costs that fall due on a cadence (monthly / quarterly / "
                "annual) from start_date, on the same day of the month. A fixed "
                "one charges amount_micros every period; a variable one (a "
                "usage bill) needs each period recorded as a cost entry. Its "
                "periods are derived by GET /costs/summary. One with recorded "
                "periods cannot be deleted, nor rescheduled so a recorded "
                "period no longer falls due (409 periods_recorded) — give it "
                "an end_date instead. Money is integer micros."
            ),
            permission="editing_roles",
            read_model=RecurringCostRead,
            create_model=RecurringCostCreate,
            update_model=RecurringCostUpdate,
            operations=frozenset({"list", "get", "create", "update", "delete"}),
            store=recurring_cost_store,
            tables=("recurring_costs",),
        ),
        ResourceSpec(
            name="cost_entries",
            path="cost-entries",
            title="Costs",
            description=(
                "Money actually spent: a one-time purchase, or one period of a "
                "recurring cost (recurring_cost_id + period_start, one of its "
                "due dates; at most one entry per period, else 409 "
                "period_already_recorded). expects_delivery marks a physical "
                "item and received_on the day it arrived. A negative amount is "
                "a refund. Newest first. Filters: category_id (repeatable; "
                "'none' for uncategorised), awaiting_delivery=true, "
                "recurring_cost_id. Money is integer micros."
            ),
            permission="editing_roles",
            read_model=CostEntryRead,
            create_model=CostEntryCreate,
            update_model=CostEntryUpdate,
            operations=frozenset({"list", "get", "create", "update", "delete"}),
            list_filters=("category_id", "awaiting_delivery", "recurring_cost_id"),
            store=cost_entry_store,
            tables=("cost_entries",),
        ),
        ResourceSpec(
            name="pages",
            path="pages",
            title="Documents and wiki pages",
            description=(
                "Markdown documents and wiki pages, with full version history "
                "(GET /pages/{id}/versions, POST …/versions/{n}/revert) and "
                "backlinks (GET /pages/{id}/backlinks). Filters: kind, slug, q "
                "(full-text), source_repo + source_path (exact: the repository "
                "file a published page mirrors). A list read carries no bodies "
                "(body_md is null). A page published from a repository carries "
                "source_repo/source_path/source_sha; a PATCH naming a source "
                "refuses a page with none or another (409 source_mismatch), a "
                "PATCH carrying source_sha must name the source, and a keyed "
                "create colliding on a source converges on that page only when "
                "it already holds the same content (else 409 name_taken: "
                "update it instead). "
                "via_device/via_session say which device and reported session "
                "wrote the current version."
            ),
            permission="editing_roles",
            read_model=PageRead,
            create_model=PageCreate,
            update_model=PageUpdate,
            operations=frozenset({"list", "get", "create", "update", "delete"}),
            list_filters=("kind", "slug", "q", "source_repo", "source_path"),
            store=page_store,
            tables=("pages", "page_versions", "page_links"),
            audit_exclude=frozenset({"body_md"}),
        ),
        ResourceSpec(
            name="reports",
            path="reports",
            title="Reports",
            description=(
                "Progress reports for stakeholders: a slug, a title, a "
                "plain-language summary and a markdown body, with full version "
                "history (GET /reports/{id}/versions, POST "
                "…/versions/{n}/revert). GET /reports/{id}/view serves the "
                "report with its stops in time order and what changed between "
                "them. Filters: slug, source_repo + source_path (exact: the "
                "repository file a published report mirrors, with the same "
                "source rules as pages — 409 source_mismatch, keyed creates "
                "converge only on identical content). A list read carries no "
                "bodies. The narrative, and at create the slug and the source, "
                "are refused (422 report_rejected) when they name one of the "
                "project's confidential terms, an email address, an IP address "
                "or an AWS account id; a narrative or source field naming a "
                "term added after the write reads [withheld] in every read and "
                "in the change log (withheld names the field). The slug is "
                "fixed and always served."
            ),
            permission="editing_roles",
            read_model=StakeholderReportRead,
            create_model=ReportCreate,
            update_model=ReportUpdate,
            operations=frozenset({"list", "get", "create", "update", "delete"}),
            list_filters=("slug", "source_repo", "source_path"),
            store=report_store,
            tables=("reports", "report_versions"),
            audit_exclude=frozenset({"body_md"}),
            served_text=REPORT_SERVED_TEXT,
        ),
        ResourceSpec(
            name="report_snapshots",
            path="report-snapshots",
            title="Report snapshots",
            description=(
                "The dated stops on a report's timeline. Each carries a "
                "report-snapshot/v1 document checked against the report "
                "contract; a refusal is 422 snapshot_rejected listing each "
                "failing slot and rule, never a value, and a document with a "
                "GitHub link is 503 presentation_scope_unknown while the "
                "project's first-party owners cannot be read. A source_path "
                "or a withdrawn_reason naming a confidential term, an email "
                "address, an IP address or an account id is refused the same "
                "way, naming that field, and one naming a term added later "
                "reads [withheld] in every read and in the change log. "
                "Snapshots are "
                "never changed or deleted: PATCH withdraws one (withdrawn: true "
                "with a withdrawn_reason) or restores it. Re-posting the same "
                "source_path with the same content answers the stored snapshot; "
                "other content there is 409 snapshot_changed_at_source. A list "
                "read carries no documents (data is null); a single read serves "
                "the document under today's checks, except a withdrawn "
                "snapshot's, which no read serves (data is null and withheld "
                "names data, withdrawn). Filters: report_id, source_path, "
                "withdrawn (true / false)."
            ),
            permission="editing_roles",
            read_model=ReportSnapshotRead,
            create_model=ReportSnapshotCreate,
            update_model=ReportSnapshotUpdate,
            operations=frozenset({"list", "get", "create", "update"}),
            list_filters=("report_id", "source_path", "withdrawn"),
            store=report_snapshot_store,
            tables=("report_snapshots",),
            audit_exclude=frozenset({"data"}),
            served_text=SNAPSHOT_SERVED_TEXT,
        ),
        ResourceSpec(
            name="files",
            path="files",
            title="Uploaded files",
            description=(
                "Uploaded files. Upload is multipart POST /files (fields: file, "
                "optional page_id); download is GET /files/{id}/content. Types: "
                "pdf, docx, xlsx, pptx, png, jpg, md, csv; 25 MB each, 1 GB per "
                "project. Filters: page_id, q (filename)."
            ),
            permission="editing_roles",
            read_model=FileRead,
            # "create" is served by the multipart upload route, not the
            # generic JSON one (no create_model, so none is mounted).
            operations=frozenset({"list", "get", "create", "delete"}),
            list_filters=("page_id", "q"),
            store=file_store,
            tables=("files",),
        ),
        ResourceSpec(
            name="vendors",
            path="spend/vendors",
            title="Vendors",
            description=(
                "Who the project pays, for provider-reported spend. A vendor "
                "carries no money: its figures come from its connector "
                "(connector + non-secret connector_config, e.g. "
                '{"org": "qontinui"}) and from the Costs ledger rows whose '
                "vendor text names it exactly (ignoring case). Credentials "
                "never go here."
            ),
            permission="spend_admin",
            read_model=VendorRead,
            create_model=VendorCreate,
            update_model=VendorUpdate,
            operations=frozenset({"list", "get", "create", "update", "delete"}),
            store=vendor_store,
            tables=("vendors",),
        ),
        ResourceSpec(
            name="spend_rules",
            path="spend/rules",
            title="Spend alert rules",
            description=(
                "Alert thresholds for one vendor (vendor_id) or org-wide "
                "(vendor_id null): monthly_ceiling_micros with "
                "mtd_thresholds_pct, daily_abs_micros, spike_multiplier over "
                "median_window_days, and product_filter (which provider "
                "products the rule counts; a filtered rule counts no Costs-ledger "
                "money, which has no product). Money is integer micros. Filter: "
                "vendor_id."
            ),
            permission="spend_admin",
            read_model=SpendRuleRead,
            create_model=SpendRuleCreate,
            update_model=SpendRuleUpdate,
            operations=frozenset({"list", "get", "create", "update", "delete"}),
            list_filters=("vendor_id",),
            store=spend_rule_store,
            tables=("spend_rules",),
        ),
        ResourceSpec(
            name="settings",
            path="settings",
            title="Project settings",
            description=(
                "Currency, working-day assumptions, and editing_roles — which "
                "roles may edit the overview. Only an administrator may change "
                "them, since they decide who else may."
            ),
            permission="project_admin",
            read_model=OverviewSettingsRead,
            update_model=OverviewSettingsWrite,
            operations=frozenset({"get", "update"}),
            tables=("settings",),
        ),
    )
}

#: ``overview.*`` tables no resource owns, each with the reason. Adding a table
#: to the schema without adding it to an entry or here fails the
#: exhaustiveness test.
EXCLUDED_TABLES: dict[str, str] = {
    "change_log": "the audit trail itself — every resource writes it, none edits it",
    "schedule_last_known": (
        "the schedule's last-known stamp (GET /schedule, plan "
        "2026-11-25-overview-timeline-and-milestones-derive-from-coord D8): a "
        "figure name and an instant, written only by that read path, never by a "
        "person, so it has no edit permission to catalogue (the route itself is "
        "readable by any member and has no write verb)"
    ),
    "spend_line_items": (
        "provider-reported line items, written only by a connector's ingest "
        "(POST /spend/ingest/{connector}); money a person enters is authored "
        "as cost_entries"
    ),
    "cost_import_runs": "system-written: one row per spend ingest attempt",
    "spend_alerts": "system-written by the spend_evaluate scheduler task",
    "spend_push_deliveries": "system-written: the alert pushes and their receipts",
    "import_tokens": (
        "a credential table: minted, listed and revoked only through "
        "/spend/import-tokens, never generic CRUD"
    ),
    "spend_alert_preferences": (
        "each user's own switch, written through /spend/alert-preferences"
    ),
}
