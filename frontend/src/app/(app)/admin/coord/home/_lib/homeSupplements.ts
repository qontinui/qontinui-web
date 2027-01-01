/**
 * The reads `/admin/coord/home` makes BESIDE coord's project state, and what
 * each one may say (the 2026-10-31 UX pass; plan
 * `2026-10-23-console-presentation-spaces` Phase 2 follow-up). Pure: the
 * polling is `_hooks/useHomeSupplements.ts`.
 *
 * - **Machine health** — coord's `/fleet/health` roster, the source the
 *   `Dev Ops ▾` nav badge counts "unhealthy" from (`useFleetAlarmBadge`).
 *   Coord's project state reads the same roster and already serves a
 *   degradation row per machine it counts as degrading (`machineHealth.ts`
 *   says which states those are). This read is what lets the Degrading
 *   section say what the nav counts that coord does not call a degradation
 *   (abandoned, no verdict, placeholder rows), name machines with no verdict
 *   as UNKNOWN, say when coord withheld machines from the roster, and still
 *   show a degrading machine when the project state's degradation list was
 *   not read — without counting a listed machine twice.
 * - **What needs the operator** — until coord's project state serves its
 *   `needs_me` block, the two counts the Gates and Questions pages read: open
 *   operator-approval gates addressed to the operator (`GET
 *   /admin-dev/overview`, the Gates page's read), and pending agent questions
 *   addressed to the operator (`GET /operations/agent-questions/pending`, the
 *   Questions page's default read). Coord's own `needs_me` source is named
 *   "needs_me (agent_questions operator audience + operator gates)"
 *   (`project_state.rs`); the gate predicate here — open, `operator_approval`,
 *   `clearance_audience: operator` — is this page's reading of "operator
 *   gates", not a string coord serves (the web-side label key for it is in
 *   `coordHomeStatus.ts`).
 *
 * Every reading has a state, and only `read` carries a number: a source that
 * could not be read, or answered with a body this page does not recognise, is
 * UNKNOWN — never a zero.
 */

import type { DevOverview } from "@/services/admin-dev-service";
import type { FleetHealthPayload } from "@/lib/api/operations/coordFleet";
import { audienceWasIgnored } from "@/components/admin/coord/questionInbox";
import {
  emptyRosterSentence,
  isRosterComplete,
  liveMachineCount,
  noLiveMachine,
  noLiveMachineSentence,
  readMachineRoster,
  rosterCutHidesHealth,
  rosterCutSentence,
  rosterIncompleteSentence,
  unstatedRosterCut,
  type MachineHealthCounts,
  type RosterCut,
  type RosterExclusions,
} from "@/components/admin/coord/machineHealth";

/** How one supplementary read went. */
export type SupplementState = "read" | "could_not_read" | "unknown";

export interface MachineHealthView {
  /** `unknown`: not read yet; `could_not_read`: the latest read failed and none ever landed. */
  state: SupplementState;
  /** Present only when `state` is `read`. */
  counts: MachineHealthCounts | null;
  /** Coord's `as_of` for the roster; null when it sent none. */
  asOf: string | null;
  /** A later read failed; these are the last good counts. */
  stale: boolean;
  /** What coord said it withheld from the roster; null unless read. */
  exclusions: RosterExclusions | null;
  /** Whether coord cut the roster off at its row limit; null unless read. */
  cut: RosterCut | null;
}

export const MACHINES_NOT_READ: MachineHealthView = {
  state: "unknown",
  counts: null,
  asOf: null,
  stale: false,
  exclusions: null,
  cut: null,
};

/** The roster's counts, or null for a body that carried no device list. */
export function parseMachineHealth(
  body: FleetHealthPayload | null | undefined
): {
  counts: MachineHealthCounts;
  asOf: string | null;
  exclusions: RosterExclusions;
  cut: RosterCut;
} | null {
  if (!body || !Array.isArray(body.devices)) return null;
  return {
    ...readMachineRoster(body.devices, body),
    asOf: typeof body.as_of === "string" ? body.as_of : null,
  };
}

/**
 * Whether a machine reading lets the page say nothing is degrading there:
 * read, current, at least one live (not abandoned) graded machine listed,
 * coord withheld none from the roster, its cut (if any) withheld no machine
 * that could be degrading, no machine degrading and none without a verdict. An abandoned
 * machine (silent past coord's timer) is not a degradation, and a placeholder
 * row is not a machine, so neither stands in the way — but neither reports either, so a
 * roster of only those is never calm.
 *
 * A `ci_unrefreshed` row deliberately does NOT make this false: coord's
 * project state raises no degradation for it, so "nothing is degrading" still
 * holds. It is not healthy either, so `machineHealthSentence` stops short of
 * "all report healthy" and the reconcile line names it.
 */
export function machinesAllHealthy(m: MachineHealthView): boolean {
  return (
    m.state === "read" &&
    !m.stale &&
    m.counts !== null &&
    // An empty roster is never calm: zero machines say nothing is fine. Nor
    // is one whose graded machines are all abandoned: no live one reports.
    !noLiveMachine(m.counts) &&
    // Nor is an incomplete one: a withheld machine's health is unknown, and
    // so is a row past coord's limit that could be degrading.
    m.exclusions !== null &&
    isRosterComplete(m.exclusions) &&
    m.cut !== null &&
    !rosterCutHidesHealth(m.cut) &&
    m.counts.degrading === 0 &&
    m.counts.noVerdict === 0
  );
}

/** "1 machine" / "3 machines". */
function machines(n: number): string {
  return `${n} machine${n === 1 ? "" : "s"}`;
}

/**
 * The Degrading section's machine line, in coord's project-state terms:
 * how many machines are degrading (and whether coord's list above already
 * shows them), how many have no verdict, out of the machines coord grades
 * (placeholder rows are not machines: the section names them on a line of
 * their own). An unread roster is UNKNOWN, in words, and so is a roster coord
 * withheld machines from, or could not say. `listed` is how many degrading
 * machines the open degradation rows already list (null when no list was
 * served); `withReason` lets coord's own error text be quoted (operator mode
 * only).
 */
export function machineHealthSentence(
  m: MachineHealthView,
  {
    listed = null,
    withReason = false,
  }: { listed?: number | null; withReason?: boolean } = {}
): string {
  if (m.state !== "read" || m.counts === null) {
    return m.state === "could_not_read"
      ? "Machine health could not be read — unknown, so this view cannot say no machine is degrading."
      : "Machine health has not been read yet — unknown.";
  }
  const { total, degrading, noVerdict, placeholders } = m.counts;
  // The population is the live machines: never the rows coord served, which
  // stop at its row cap and are mostly abandoned on a long-lived tenant. The
  // reconcile line says how many abandoned machines are left out.
  const live = liveMachineCount(m.counts);
  const exclusions = m.exclusions ?? { kind: "not_stated" };
  if (total === 0 && placeholders === 0) {
    return emptyRosterSentence(exclusions, { withReason });
  }
  // A read view always carries its cut (an unreachable defensive fallback):
  // unstated is never "whole".
  const cut = rosterCutSentence(
    m.cut ?? unstatedRosterCut(total + placeholders)
  );
  const incomplete = [
    rosterIncompleteSentence(exclusions, { withReason }),
    cut,
  ].filter((x): x is string => x !== null);
  const withIncomplete = (s: string) =>
    incomplete.length === 0 ? s : `${s} ${incomplete.join(" ")}`;
  if (total === 0) {
    return withIncomplete(
      "Coord's roster holds no machine it grades, so there is no machine this view can call healthy."
    );
  }
  const parts: string[] = [];
  if (degrading > 0) {
    let where = "";
    if (listed !== null) {
      where =
        listed >= degrading
          ? " — listed above"
          : listed > 0
            ? ` — ${listed} listed above, ${degrading - listed} not in coord's list`
            : " — not in coord's list above";
    }
    parts.push(
      `${degrading} of ${machines(live)} ${degrading === 1 ? "is" : "are"} in a degrading state${where}`
    );
  }
  if (noVerdict > 0) {
    parts.push(
      `${noVerdict}${parts.length === 0 ? ` of ${machines(live)}` : ""} ${noVerdict === 1 ? "has" : "have"} no health verdict, so ${noVerdict === 1 ? "its" : "their"} health is unknown`
    );
  }
  if (parts.length > 0) return withIncomplete(`${parts.join("; ")}.`);
  if (noLiveMachine(m.counts)) {
    return withIncomplete(noLiveMachineSentence(m.counts));
  }
  // A CI registration the registrar has not refreshed is not a degradation,
  // but it is not healthy either, so "all report healthy" would be false. The
  // reconcile line names those rows; this one only stops short of "all".
  if (m.counts.ciUnrefreshed > 0) {
    return withIncomplete(
      `No machine is degrading; ${m.counts.healthy} of ${machines(live)} ${m.counts.healthy === 1 ? "reports" : "report"} healthy.`
    );
  }
  return withIncomplete(
    live === 1
      ? "The 1 machine reports healthy."
      : `All ${machines(live)} report healthy.`
  );
}

// ---------------------------------------------------------------------------
// What needs the operator — counts from the Gates and Questions pages' reads
// ---------------------------------------------------------------------------

export interface QueueCount {
  state: SupplementState;
  /** Present only when `state` is `read`. */
  count: number | null;
  /** `count` is the whole queue; false: at least `count`, more may exist. */
  exact: boolean;
  /** When the figure was produced: coord's `generated_at`, or the read's time. */
  asOf: string | null;
  /** A later read failed; this is the last good count. */
  stale: boolean;
}

export const QUEUE_NOT_READ: QueueCount = {
  state: "unknown",
  count: null,
  exact: false,
  asOf: null,
  stale: false,
};

/** The page size the questions read asks for — the Questions page's own. */
export const QUESTIONS_PAGE_SIZE = 50;

/** The page size the gates read asks for — coord's maximum. */
export const GATES_PAGE_SIZE = 500;

const asNumber = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;

/**
 * Pending agent questions addressed to the operator, from one page of the
 * Questions page's read at offset 0. Coord's `total` is an exact pre-limit
 * count; at offset 0 it sends `total: 0` for an empty page, and omits it only
 * past offset 0 or when its count failed to decode (`agent_questions.rs`
 * `page_from_rows`). So at offset 0 an empty page with no total (an older
 * build) is still an empty queue, a real zero. With rows but no total, the
 * page length is the count only when coord says the page was not truncated;
 * otherwise it is a lower bound. Null for a body with no `questions` array:
 * not a reading.
 */
export function countPendingOperatorQuestions(
  body: unknown
): { count: number; exact: boolean } | null {
  const rows = Array.isArray(body)
    ? body
    : body && typeof body === "object"
      ? (body as { questions?: unknown }).questions
      : undefined;
  if (!Array.isArray(rows)) return null;
  const env =
    body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};
  if (audienceWasIgnored(rows, "operator")) {
    // The total counts questions put to agents too; only these are known.
    const mine = rows.filter((r) => !audienceWasIgnored([r], "operator"));
    return { count: mine.length, exact: false };
  }
  const total = asNumber(env.total);
  if (total !== null) return { count: total, exact: true };
  if (rows.length === 0) return { count: 0, exact: true };
  return { count: rows.length, exact: env.truncated === false };
}

/** An open gate the operator must clear — coord's `needs_me` predicate
 *  (`needs_me.rs` `read_operator_gates`), unmuted only. */
function isOpenOperatorApproval(g: DevOverview["gates"][number]): boolean {
  return (
    g.verdict === "open" &&
    g.clearance_audience === "operator" &&
    (g.predicate as { kind?: unknown } | null)?.kind === "operator_approval" &&
    !g.muted
  );
}

/**
 * The four server filters that select exactly coord's `needs_me` operator-gate
 * set. Home sends them on its gates read; a coord that applies them echoes
 * them in `filters_applied`, and its `matching_total` is then the exact count
 * (plan 2026-12-02-coord-gates-page-cannot-reach-gates-older-than-its-newest-200
 * Phase 2 item 12).
 */
export const OPERATOR_APPROVAL_FILTERS = {
  verdict: "open",
  audience: "operator",
  predicateKind: "operator_approval",
  muted: false,
} as const;

/** Whether coord echoed all four Needs-operator filters as applied. */
function echoesOperatorApprovalFilters(overview: DevOverview): boolean {
  const f = overview.filters_applied;
  return (
    f != null &&
    f.verdict === "open" &&
    f.audience === "operator" &&
    f.predicate_kind === "operator_approval" &&
    f.muted === false &&
    typeof overview.matching_total === "number"
  );
}

/**
 * Open operator-approval gates, from the Gates page's read filtered to the
 * Needs-operator set. When coord echoes the four filters, its
 * `matching_total` is the exact count. Otherwise (an older coord or backend)
 * the rows are counted: coord's `counts.open` is tenant-wide, so the page
 * holds EVERY open gate when it is at least that long (or shorter than the
 * limit asked for); otherwise the count is a lower bound. Null when the web
 * proxy answered with its cold-start envelope (`coord_error` with no kept
 * data) or a body with no gate list: not a reading. A kept
 * (`coord_reconnecting`) envelope is a reading, marked stale by the caller.
 */
export function countOpenOperatorGates(
  overview: DevOverview | null | undefined
): { count: number; exact: boolean; kept: boolean } | null {
  if (!overview || !Array.isArray(overview.gates)) return null;
  if (overview.coord_error && !overview.coord_reconnecting) return null;
  if (echoesOperatorApprovalFilters(overview)) {
    return {
      count: overview.matching_total as number,
      exact: true,
      kept: overview.coord_reconnecting === true,
    };
  }
  const rows = overview.gates;
  const open = asNumber(overview.counts?.open);
  const complete =
    rows.length < GATES_PAGE_SIZE || (open !== null && rows.length >= open);
  return {
    count: rows.filter(isOpenOperatorApproval).length,
    exact: complete,
    kept: overview.coord_reconnecting === true,
  };
}

/**
 * A queue count in words: "3", "at least 50", or UNKNOWN. A lower bound of
 * zero is "none counted yet" — never "at least 0", and never a calm zero.
 */
export function queueCountText(q: QueueCount): string {
  if (q.state !== "read" || q.count === null) return "UNKNOWN";
  if (q.exact) return String(q.count);
  return q.count === 0 ? "none counted yet" : `at least ${q.count}`;
}

// ---------------------------------------------------------------------------
// Provenance — each supplementary figure names its own read
// ---------------------------------------------------------------------------

export const MACHINES_SOURCE = "coord's machine health";
export const GATES_SOURCE = "coord's open gates";
export const QUESTIONS_SOURCE = "coord's pending questions";

/** A supplementary reading's chip: its source (", last read" when kept) and time. */
export function supplementSource(
  source: string,
  reading: { stale: boolean; asOf: string | null }
): { key: string; source: string; asOf: string | null } {
  return {
    key: source,
    source: reading.stale ? `${source}, last read` : source,
    asOf: reading.asOf,
  };
}
