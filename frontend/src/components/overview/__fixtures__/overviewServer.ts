/**
 * The backend, for tests that watch the requests an overview page really
 * sends: `window.fetch` answered per route, with every request recorded. It
 * sits below `httpClient`, so what a test reads is the header that would go
 * out, whoever set it.
 */

import { vi } from "vitest";
import type {
  CostCategory,
  CostEntry,
  CostSummary,
  RecurringCost,
} from "@/app/(app)/overview/_lib/costs-api";
import type {
  EffortEntry,
  EstimateComparison,
  LedgerPage,
} from "@/app/(app)/overview/_lib/effort-api";
import type { IntentDocument } from "@/app/(app)/overview/_lib/intent";
import type { PageRecord } from "@/app/(app)/overview/_lib/pages";
import { summary } from "@/app/(app)/overview/_lib/spend-fixtures";
import { envelope } from "@/app/(app)/overview/_lib/schedule-fixtures";
import {
  ACTIVE_TENANT_HEADER,
  ACTIVE_TENANT_STORAGE_KEY,
} from "@/services/http-client";
import { metric, objectives } from "../blocks/__fixtures__/objectives";
import {
  REPORT_ID,
  SLUG,
  reportRead,
  reportView,
} from "../blocks/__fixtures__/reportView";

export interface SentRequest {
  method: string;
  /** Below the host, with its query. */
  path: string;
  /** The project the request names, or null. */
  tenant: string | null;
}

export const DOCUMENT_ID = "doc-1";
/** A document no estimate names as its source yet. */
export const SECOND_DOCUMENT_ID = "doc-2";
export const WIKI_ID = "wiki-1";
export const WIKI_SLUG = "glossary";

const RESOURCES = [
  "pages",
  "files",
  "settings",
  "intent_documents",
  "estimates",
  "cost_entries",
  "recurring_costs",
  "cost_categories",
  "effort_entries",
  "success_metrics",
  "metric_text",
];

const page = (
  over: Partial<PageRecord> & Pick<PageRecord, "id" | "kind" | "slug" | "title">
): PageRecord => ({
  excerpt: "",
  doc_number: null,
  doc_status: null,
  owner: null,
  related: [],
  version: 2,
  created_at: "2026-11-01T00:00:00Z",
  updated_at: "2026-11-01T00:00:00Z",
  created_by: null,
  updated_by: null,
  source_repo: null,
  source_path: null,
  source_sha: null,
  body_md: null,
  ...over,
});

const BODY = [
  "See [[Glossary]] and [the wiki](/overview/wiki/glossary).",
  "```report-items\nreport: " + SLUG + "\n```",
  "```objective-checkpoints\nmetric: review-scorecard\n```",
  "```overview-kpi work-done\n```",
  "```overview-timeline\n```",
].join("\n\n");

const DOCUMENT = page({
  id: DOCUMENT_ID,
  kind: "document",
  slug: "delivery-plan",
  title: "Delivery plan",
  body_md: BODY,
});
const WIKI = page({
  id: WIKI_ID,
  kind: "wiki",
  slug: WIKI_SLUG,
  title: "Glossary",
  body_md: BODY,
});

const SECOND_DOCUMENT = page({
  id: SECOND_DOCUMENT_ID,
  kind: "document",
  slug: "revised-plan",
  title: "Revised plan",
  body_md: "The revised plan.",
});

const AUDIT = {
  version: 3,
  created_at: "2026-11-01T00:00:00Z",
  updated_at: "2026-11-01T00:00:00Z",
  created_by: null,
  updated_by: null,
};
const CATEGORY: CostCategory = {
  ...AUDIT,
  id: "category-1",
  name: "Hardware",
  parent_id: null,
  description: "",
  sort_order: 0,
};
/** Its November bill is waiting for an amount. */
const RECURRING: RecurringCost = {
  ...AUDIT,
  id: "recurring-1",
  name: "Hosting",
  vendor: "",
  category_id: CATEGORY.id,
  cadence: "monthly",
  amount_kind: "variable",
  amount_micros: null,
  currency: "EUR",
  start_date: "2026-11-01",
  end_date: null,
  notes: "",
};
/** Paid for and not here yet. */
const ENTRY: CostEntry = {
  ...AUDIT,
  id: "entry-1",
  incurred_on: "2026-11-01",
  description: "Server",
  vendor: "",
  category_id: CATEGORY.id,
  amount_micros: 900_000_000,
  currency: "EUR",
  quantity: 1,
  expects_delivery: true,
  received_on: null,
  order_ref: "",
  notes: "",
  recurring_cost_id: null,
  period_start: null,
};
const COSTS: CostSummary = {
  base_currency: "EUR",
  today: "2026-11-02",
  periods: [
    {
      recurring_cost_id: RECURRING.id,
      period_start: "2026-11-01",
      state: "awaiting_amount",
      entry_id: null,
      amount_micros: null,
      currency: "EUR",
    },
  ],
  currencies: [],
  categories: [],
  months: [],
  awaiting_delivery_count: 1,
  awaiting_amount_count: 1,
  labour: {
    billing: "day_rates",
    hours: "6",
    person_days: "0.75",
    costs: [],
    unpriced_entries: 1,
  },
  base: null,
  missing_rates: [],
};
const TIME: EffortEntry = {
  ...AUDIT,
  id: "time-1",
  work_date: "2026-11-01",
  person: "Ana Horvat",
  person_user_id: null,
  hours: "6",
  role_code: null,
  phase_id: null,
  task_number: null,
  note: "Kick-off",
  rate_micros_used: null,
  rate_currency: null,
  hours_per_day_used: null,
  cost_micros: null,
  editable: true,
};
const LEDGER: LedgerPage = {
  base_currency: "EUR",
  labour_billing: "day_rates",
  rows: [],
  total_rows: 0,
  offset: 0,
  limit: 50,
  rates: [],
  missing_rates: [],
};
const NO_BASELINE_TIME = {
  logged_cost_micros: null,
  logged_hours: "0",
  logged_person_days: "0",
};
const COMPARISON: EstimateComparison = {
  estimate_id: null,
  estimate_name: null,
  labour_billing: "day_rates",
  currency: null,
  phases: [],
  no_phase: NO_BASELINE_TIME,
  other_estimates: NO_BASELINE_TIME,
  client_side_hours: "0",
  total: null,
};

const intent = (kind: string, name: string, body: string): IntentDocument => ({
  id: `${kind}:${name}`,
  kind,
  name,
  description: null,
  body,
  frontmatter: null,
  visibility: "internal",
  overview_order: null,
  state: "authored",
  error: null,
  status: null,
  withdrawn: false,
  version: 2,
  updated_at: "2026-11-01T00:00:00Z",
  updated_by: null,
});
const VISION = intent(
  "product_intent",
  "vision",
  "# Vision\n\nWhat it is for."
);
const MEASURE = metric();
const MEASURE_TEXT = intent(
  "success_metric",
  MEASURE.name,
  "# Review scorecard\n\nHow reviews go."
);

const FILE = {
  id: "file-1",
  filename: "brief.pdf",
  content_type: "application/pdf",
  size_bytes: 10,
  sha256: "0",
  page_id: DOCUMENT_ID,
  uploaded_by: null,
  created_at: "2026-11-01T00:00:00Z",
  version: 1,
  download_path: "/x",
};

const ESTIMATE = {
  id: "e1",
  name: "Estimate v0.1",
  purpose: "budget",
  status: "draft",
  is_baseline: true,
  source_page_id: DOCUMENT_ID,
  accuracy_note: null,
  contingency_pct: null,
  notes: "",
  version: 7,
  created_at: "2026-10-01T00:00:00Z",
  updated_at: "2026-10-01T00:00:00Z",
  created_by: null,
  updated_by: null,
  content: {
    roles: [],
    phases: [],
    allocations: [],
    price_tiers: [],
    cost_lines: [],
    calendar_breaks: [],
  },
};

const ROLLUP = {
  estimate_id: "e1",
  name: ESTIMATE.name,
  purpose: "budget",
  status: "draft",
  is_baseline: true,
  accuracy_note: null,
  version: 7,
  generated_at: "2026-11-01T00:00:00Z",
  settings: {
    base_currency: "EUR",
    labour_billing: "day_rates",
    hours_per_day: "8",
    working_day_factor: "0.85",
  },
  schedule: {
    planned_start: null,
    planned_end: null,
    calendar_weeks: null,
    working_days: null,
    working_weeks: null,
  },
  effort: {
    total_person_days: "10",
    delivery_person_days: "10",
    client_side_person_days: "0",
  },
  team: { average_fte: null, peak_fte: null, peak_phase_code: null },
  money: {
    currency: null,
    totals_currency: null,
    contingency_pct: null,
    contingency_basis: "",
    primary_tier_id: null,
    tiers: [],
    build_non_labour: {
      low_micros: null,
      high_micros: null,
      currency: null,
      lines: [],
    },
    run_annual: { lines: [] },
  },
  phases: [],
  roles: [],
  allocations: [],
  calendar_breaks: [],
  unavailable: [],
};

const list = (items: object[]) => ({
  items,
  total: items.length,
  can_edit: true,
  degraded: null,
});

/** What the server answers, or undefined for a route no page should ask. */
function answer(
  method: string,
  url: URL,
  tenant: string | null
): object | undefined {
  const path = decodeURIComponent(url.pathname.replace("/api/v1/", ""));
  const kind = url.searchParams.get("kind");
  switch (`${method} ${path}`) {
    case "GET overview/resources":
      return {
        // The project that answered: whichever the request named.
        tenant_id: tenant,
        resources: RESOURCES.map((name) => ({
          name,
          path: name.replaceAll("_", "-"),
          title: name,
          description: "",
          operations: ["list", "get", "create", "update", "delete"],
          can_edit: true,
          can_read: true,
          schemas: {},
        })),
      };
    case "GET overview/pages":
      return list(
        [DOCUMENT, WIKI]
          .filter((p) => !kind || p.kind === kind)
          .map((p) => ({ ...p, body_md: null }))
      );
    case "POST overview/pages":
      return { item: WIKI, can_edit: true };
    case `GET overview/pages/${DOCUMENT_ID}`:
      return { item: DOCUMENT, can_edit: true };
    case `PATCH overview/pages/${DOCUMENT_ID}`:
      return { item: { ...DOCUMENT, version: 3 }, can_edit: true };
    case `GET overview/pages/${SECOND_DOCUMENT_ID}`:
      return { item: SECOND_DOCUMENT, can_edit: true };
    case `GET overview/pages/${WIKI_ID}`:
      return { item: WIKI, can_edit: true };
    case `GET overview/pages/${DOCUMENT_ID}/versions`:
    case `GET overview/pages/${WIKI_ID}/versions`:
      return {
        current_version: 2,
        versions: [2, 1].map((version) => ({
          version,
          title: "Earlier title",
          created_at: "2026-11-01T00:00:00Z",
          created_by: null,
        })),
      };
    case `GET overview/pages/${DOCUMENT_ID}/versions/1`:
    case `GET overview/pages/${WIKI_ID}/versions/1`:
      return {
        version: 1,
        title: "Earlier title",
        body_md: "Earlier text.",
        created_at: "2026-11-01T00:00:00Z",
        created_by: null,
      };
    case `POST overview/pages/${DOCUMENT_ID}/versions/1/revert`:
      return { item: { ...DOCUMENT, version: 3 }, can_edit: true };
    case `GET overview/pages/${DOCUMENT_ID}/backlinks`:
    case `GET overview/pages/${WIKI_ID}/backlinks`:
      return [
        { id: WIKI_ID, kind: "wiki", slug: WIKI_SLUG, title: "Glossary" },
      ];
    case "GET overview/files":
      return list([FILE]);
    case `DELETE overview/files/${FILE.id}`:
      return {};
    case "GET overview/reports":
      return list([reportRead()]);
    case `GET overview/reports/${REPORT_ID}/view`:
      return reportView();
    case "GET overview/estimates":
      return list([ESTIMATE]);
    case "GET overview/estimates/e1":
      return { item: ESTIMATE, can_edit: true };
    case "PATCH overview/estimates/e1":
      return {
        item: { ...ESTIMATE, version: 8, source_page_id: SECOND_DOCUMENT_ID },
        can_edit: true,
      };
    case "GET overview/estimates/e1/rollup":
      return ROLLUP;
    case "GET overview/settings":
      return {
        base_currency: "EUR",
        fx_rates: {},
        labour_billing: "day_rates",
        hours_per_day: "8",
        working_day_factor: "0.85",
        first_value_date: null,
        version: 1,
        is_default: false,
        updated_at: null,
        updated_by: null,
      };
    case "PUT overview/settings":
      return {
        base_currency: "GBP",
        fx_rates: {},
        labour_billing: "day_rates",
        hours_per_day: "8",
        working_day_factor: "0.85",
        first_value_date: null,
        version: 2,
        is_default: false,
        updated_at: null,
        updated_by: null,
      };
    case "GET overview/costs/summary":
      return COSTS;
    case "GET overview/costs/ledger":
      return LEDGER;
    case "GET overview/costs/estimate-comparison":
      return COMPARISON;
    case "GET overview/costs/effort-entries":
      return list([TIME]);
    case `DELETE overview/costs/effort-entries/${TIME.id}`:
      return {};
    case "GET overview/spend/summary":
      return summary();
    case "GET overview/spend/renewals":
      return { renewals: [] };
    case "GET overview/schedule":
      return envelope();
    case "GET overview/objectives":
      return objectives({ metrics: [MEASURE] });
    case "GET overview/change-log":
      return { entries: [], truncated: false };
    case "GET overview/intent-documents":
      return list([VISION]);
    case `PATCH overview/intent-documents/${VISION.id}`:
      return { item: { ...VISION, version: 3 } };
    case `PATCH overview/intent-documents/${MEASURE_TEXT.id}`:
      return { item: MEASURE_TEXT };
    case "GET overview/cost-entries":
      return list([ENTRY]);
    case "POST overview/cost-entries":
      return { item: { ...ENTRY, id: "entry-2", expects_delivery: false } };
    case `PATCH overview/cost-entries/${ENTRY.id}`:
      return { item: { ...ENTRY, version: 4, received_on: COSTS.today } };
    case "GET overview/recurring-costs":
      return list([RECURRING]);
    case "GET overview/cost-categories":
      return list([CATEGORY]);
    case `DELETE overview/cost-entries/${ENTRY.id}`:
    case `DELETE overview/recurring-costs/${RECURRING.id}`:
    case `DELETE overview/cost-categories/${CATEGORY.id}`:
      return {};
    default:
      return undefined;
  }
}

/** Answer `window.fetch`, with `stored` as the browser's selected project. */
export function serveOverview(stored: string | null) {
  if (stored === null) localStorage.removeItem(ACTIVE_TENANT_STORAGE_KEY);
  else localStorage.setItem(ACTIVE_TENANT_STORAGE_KEY, stored);
  const sent: SentRequest[] = [];
  const unanswered: string[] = [];
  const fetchStub = vi.fn(
    async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        "http://localhost"
      );
      const method = (init.method ?? "GET").toUpperCase();
      const path = `${url.pathname}${url.search}`;
      const tenant = new Headers(init.headers).get(ACTIVE_TENANT_HEADER);
      sent.push({ method, path, tenant });
      const body = answer(method, url, tenant);
      if (body === undefined && url.pathname.startsWith("/api/v1/overview/"))
        unanswered.push(`${method} ${path}`);
      // 404, not 5xx: a refusal is not retried, so it is one request.
      return new Response(JSON.stringify(body ?? { detail: "not here" }), {
        status: body === undefined ? 404 : 200,
        headers: { "Content-Type": "application/json" },
      });
    }
  );
  vi.stubGlobal("fetch", fetchStub);
  return {
    sent,
    /** Overview routes asked for that this server has no answer to. */
    unanswered,
    overview: () => sent.filter((r) => r.path.startsWith("/api/v1/overview/")),
    to: (tenant: string | null) => sent.filter((r) => r.tenant === tenant),
  };
}
