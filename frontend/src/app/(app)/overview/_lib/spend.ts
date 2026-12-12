/**
 * Pure display rules for the provider-reported spend on the Costs page. Kept
 * apart from the components so the two promises these sections make are
 * testable without rendering:
 *
 * - **Unknown is not zero.** An owner (a vendor, or the unattributed Costs
 *   ledger bucket) whose figure the server could not establish contributes
 *   nothing to a sum, and the sum then says it is a floor ("at least $X
 *   (GitHub not available)") rather than a total.
 * - **A missing day is a gap, not a $0 day.** A day with no series row is a
 *   REPORTED $0 only for a connector vendor, only inside
 *   [oldest_covered_day, newest_complete_day], and only when it is not one of
 *   the span's `uncovered_days`. A day awaiting a bill's amount, or holding
 *   money in another currency, is UNKNOWN even when rows exist for it.
 *
 * Nothing here estimates. The only arithmetic is adding figures the server
 * sent, so the page can show them side by side.
 */

import { formatMicros } from "@/components/overview/money";
import type {
  SpendAlert,
  SpendSeriesRow,
  SpendSummary,
  SpendVendor,
} from "./spend-api";

const MICROS_PER_UNIT = 1_000_000;

// ---------------------------------------------------------------------------
// Dates (billing days are UTC days)
// ---------------------------------------------------------------------------

const DAY_MS = 86_400_000;

function parseDay(day: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return null;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}

/** Every UTC day from `from` through `to`, inclusive. Empty when either is
 *  unreadable or `to` precedes `from`. */
export function daysBetween(from: string, to: string): string[] {
  const start = parseDay(from);
  const end = parseDay(to);
  if (!start || !end || end < start) return [];
  const days: string[] = [];
  for (let t = start.getTime(); t <= end.getTime(); t += DAY_MS) {
    days.push(new Date(t).toISOString().slice(0, 10));
  }
  return days;
}

/** `2026-10-02` → `Oct 2` for an axis tick. */
export function formatShortDay(day: string): string {
  const date = parseDay(day);
  if (!date) return day;
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

/** An ISO instant as the reader sees a fetch time: `Oct 3, 06:10 UTC`. */
export function formatFetched(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const day = date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
  const time = date.toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  });
  return `${day}, ${time} UTC`;
}

/** `2026-10-02` → `2 Oct 2026` — the same words as the rest of the page. */
export function formatSpendDay(day: string | null | undefined): string | null {
  if (!day) return null;
  const date = parseDay(day.slice(0, 10));
  if (!date) return day;
  return date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

// ---------------------------------------------------------------------------
// Owners: every vendor, plus the unattributed Costs-ledger bucket
// ---------------------------------------------------------------------------

/** The key the unattributed bucket goes by (its series rows carry
 *  `vendor_id: null`). */
export const UNATTRIBUTED_ID = "__unattributed__";
/** The server's own name for the bucket (`UNATTRIBUTED_LABEL`), which is
 *  also how `totals.unknown_vendors` names it. */
export const UNATTRIBUTED_NAME = "Unattributed costs";

/** Who money belongs to: a vendor, or the unattributed bucket. */
export interface SpendOwner {
  id: string;
  name: string;
  /** `null` for the bucket and for a vendor with no billing API. */
  vendor: SpendVendor | null;
  connector: string | null;
  status: string;
  status_reason: string | null;
  provenance: string | null;
  awaiting_amount_days: readonly string[];
  foreign_currency_days: readonly string[];
  month_to_date_micros: number | null;
  today_micros: number | null;
  yesterday_micros: number | null;
  last_month_micros: number | null;
}

export function vendorOwner(v: SpendVendor): SpendOwner {
  return {
    id: v.id,
    name: v.name,
    vendor: v,
    connector: v.connector,
    status: v.status,
    status_reason: v.status_reason,
    provenance: v.provenance,
    awaiting_amount_days: v.awaiting_amount_days,
    foreign_currency_days: v.foreign_currency_days,
    month_to_date_micros: v.month_to_date_micros,
    today_micros: v.today_micros,
    yesterday_micros: v.yesterday_micros,
    last_month_micros: v.last_month_micros,
  };
}

/** The vendors in the server's order, then the unattributed bucket when the
 *  read carries one (it does not when filtered to one vendor). */
export function spendOwners(summary: SpendSummary): SpendOwner[] {
  const owners = summary.vendors.map(vendorOwner);
  const u = summary.unattributed;
  if (u) {
    owners.push({
      id: UNATTRIBUTED_ID,
      name: UNATTRIBUTED_NAME,
      vendor: null,
      connector: null,
      status: "manual",
      status_reason: u.status_reason,
      provenance:
        "entered on the Costs page, under a vendor that names no provider here",
      awaiting_amount_days: u.awaiting_amount_days,
      foreign_currency_days: u.foreign_currency_days,
      month_to_date_micros: u.month_to_date_micros,
      today_micros: u.today_micros,
      yesterday_micros: u.yesterday_micros,
      last_month_micros: u.last_month_micros,
    });
  }
  return owners;
}

/** A series row's owner key. */
export function ownerKey(row: Pick<SpendSeriesRow, "vendor_id">): string {
  return row.vendor_id ?? UNATTRIBUTED_ID;
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

export type StatusTone = "good" | "warning" | "critical" | "neutral";

const STATUS_LABEL: Record<string, { label: string; tone: StatusTone }> = {
  ok: { label: "Up to date", tone: "good" },
  stale: { label: "Behind", tone: "warning" },
  failed: { label: "Last fetch failed", tone: "critical" },
  never: { label: "Never fetched", tone: "warning" },
  not_linked: { label: "Not linked", tone: "neutral" },
  manual: { label: "Entered on this page", tone: "neutral" },
};

/** The status a reader sees for any value the server sends, including one
 *  this build does not know yet — shown as itself, never as "ok". */
export function statusLabel(status: string): {
  label: string;
  tone: StatusTone;
} {
  return STATUS_LABEL[status] ?? { label: status, tone: "warning" };
}

/** True when an owner's figures cannot be relied on right now. */
export function isOwnerUnknown(owner: { status: string }): boolean {
  return (
    owner.status === "stale" ||
    owner.status === "failed" ||
    owner.status === "never"
  );
}

/**
 * The sentence an UNKNOWN vendor shows in place of a figure:
 * "Not available since 1 Oct 2026 — <reason>". The date is the newest day
 * the provider's figures are complete for (else the last good fetch); a
 * vendor never fetched has no such date and says so.
 */
export function unavailableSentence(owner: SpendOwner): string {
  const since =
    formatSpendDay(owner.vendor?.newest_complete_day) ??
    formatSpendDay(owner.vendor?.last_ok_at?.slice(0, 10));
  const reason =
    owner.status_reason?.trim() ||
    (owner.status === "never"
      ? "nothing has been fetched from this provider yet"
      : owner.status === "not_linked"
        ? "this provider's account is not linked"
        : owner.status === "failed"
          ? "the last fetch failed"
          : owner.status === "stale"
            ? "the provider's figures are behind"
            : "no figure for this period");
  return since
    ? `Not available since ${since} — ${reason}`
    : `Not available — ${reason}`;
}

// ---------------------------------------------------------------------------
// Figures added across owners
// ---------------------------------------------------------------------------

export type OwnerFigure =
  | "month_to_date_micros"
  | "today_micros"
  | "yesterday_micros"
  | "last_month_micros";

export interface CombinedFigure {
  /** The sum of the figures that ARE known; `null` when none is. */
  knownMicros: number | null;
  /** Owners whose figure is in the sum, in the order given. */
  reported: SpendOwner[];
  /** Owners whose figure is not available — the sum is a floor. */
  missing: SpendOwner[];
  /** Owners in the sum whose figures are behind or failed, so their part
   *  may be short — the sum is a floor for them too. */
  incomplete: SpendOwner[];
}

/**
 * Add one figure across owners. An owner whose figure is `null` is MISSING
 * and adds nothing — it is never counted as 0. One that is stale, failed or
 * never fetched but did send a figure is added, and marked INCOMPLETE.
 */
export function combineFigure(
  owners: readonly SpendOwner[],
  figure: OwnerFigure
): CombinedFigure {
  const reported: SpendOwner[] = [];
  const missing: SpendOwner[] = [];
  const incomplete: SpendOwner[] = [];
  let known: number | null = null;
  for (const owner of owners) {
    const value = owner[figure];
    if (value === null || value === undefined) {
      missing.push(owner);
      continue;
    }
    reported.push(owner);
    if (isOwnerUnknown(owner)) incomplete.push(owner);
    known = (known ?? 0) + value;
  }
  return { knownMicros: known, reported, missing, incomplete };
}

/** "GitHub", "GitHub and AWS", "GitHub, AWS and Vercel". */
export function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * The words for a combined figure. A complete total is just the amount; one
 * over a missing or incomplete owner is a floor that names who; one with
 * nothing known is `null`, for the caller to render as "not available".
 */
export function combinedText(
  combined: CombinedFigure,
  currency: string
): { text: string | null; partial: boolean } {
  const partial = combined.missing.length > 0 || combined.incomplete.length > 0;
  const amount = formatMicros(combined.knownMicros, currency, {
    maximumFractionDigits: 2,
  });
  if (amount === null) return { text: null, partial };
  if (!partial) return { text: amount, partial: false };
  const notes: string[] = [];
  if (combined.missing.length > 0)
    notes.push(
      `${joinNames(combined.missing.map((v) => v.name))} not available`
    );
  if (combined.incomplete.length > 0)
    notes.push(
      `${joinNames(combined.incomplete.map((v) => v.name))} may be incomplete`
    );
  return { text: `at least ${amount} (${notes.join("; ")})`, partial: true };
}

/** Where a combined figure came from, as a provenance line. */
export function provenanceLine(combined: CombinedFigure): string | null {
  if (combined.reported.length === 0) return null;
  return combined.reported
    .map((o) => (o.provenance ? `${o.name}: ${o.provenance}` : o.name))
    .join(" · ");
}

// ---------------------------------------------------------------------------
// The month-to-date meter
// ---------------------------------------------------------------------------

export type MeterTone = "normal" | "warning" | "over";

/**
 * The meter's colour. It turns warning-coloured once a month-to-date
 * threshold alert has fired for this vendor this month (the thresholds are
 * the tenant's own rule, so the alert is the only honest signal that one was
 * crossed), and "over" at or past the ceiling.
 */
export function meterTone(
  vendor: SpendVendor,
  alerts: readonly SpendAlert[],
  month: string
): MeterTone {
  if (vendor.ceiling_pct !== null && vendor.ceiling_pct >= 100) return "over";
  const crossed = alerts.some(
    (a) =>
      a.rule === "mtd_threshold" &&
      a.vendor_id === vendor.id &&
      a.period_key === month
  );
  return crossed ? "warning" : "normal";
}

/** The first day of `day`'s month as `YYYY-MM`. */
export function monthKey(day: string): string {
  return day.slice(0, 7);
}

// ---------------------------------------------------------------------------
// The daily bars
// ---------------------------------------------------------------------------

/** Why an owner's day has no amount. */
export type DayGap =
  | "no_data"
  | "not_complete"
  | "awaiting_amount"
  | "other_currency";

/** One day of the stacked chart. Each owner's slot holds its amount in
 *  currency units, or `null` when the day's amount is not known — a gap,
 *  never a zero. */
export interface DailyBar {
  day: string;
  /** owner id → amount in units, or null when not known. */
  values: Record<string, number | null>;
  /** owner id → why its value is null (only for null values). */
  gaps: Record<string, DayGap>;
  /** Whether ANY owner has a known amount for this day. */
  hasData: boolean;
}

/**
 * True when a connector vendor's imports are known to cover `day`, so a day
 * with no line is a REPORTED $0: inside [oldest_covered_day,
 * newest_complete_day] and not one of the span's `uncovered_days`. Every
 * piece must come from the server; without them nothing is filled.
 */
export function isCoveredDay(owner: SpendOwner, day: string): boolean {
  const v = owner.vendor;
  if (!v || v.connector === null) return false;
  const oldest = v.oldest_covered_day;
  const newest = v.newest_complete_day;
  const holes = v.uncovered_days;
  if (!oldest || !newest || !Array.isArray(holes)) return false;
  return day >= oldest && day <= newest && !holes.includes(day);
}

/**
 * One entry per day in [from, to]. An owner's amount for a day is the sum of
 * its rows for that day (a connector row and a Costs-page row can share a
 * day). The day is UNKNOWN (`null`) when it awaits a bill's amount or holds
 * money in another currency, whatever rows it has. For a connector vendor, a
 * day its imports do not cover ({@link isCoveredDay}) is a gap with no row,
 * and its rows are only a floor (marked `not_complete`) when it has some; a
 * covered day with no row is a reported $0. Any other owner's day with no
 * row is a gap.
 */
export function dailyBars(
  series: readonly SpendSeriesRow[],
  owners: readonly SpendOwner[],
  from: string,
  to: string
): DailyBar[] {
  const byDay = new Map<string, Map<string, number>>();
  for (const row of series) {
    let day = byDay.get(row.key);
    if (!day) {
      day = new Map();
      byDay.set(row.key, day);
    }
    const key = ownerKey(row);
    day.set(key, (day.get(key) ?? 0) + row.net_micros);
  }
  const awaiting = new Map(
    owners.map((o) => [o.id, new Set(o.awaiting_amount_days)])
  );
  const foreign = new Map(
    owners.map((o) => [o.id, new Set(o.foreign_currency_days)])
  );
  return daysBetween(from, to).map((day) => {
    const reported = byDay.get(day);
    const values: Record<string, number | null> = {};
    const gaps: Record<string, DayGap> = {};
    let hasData = false;
    for (const owner of owners) {
      const micros = reported?.get(owner.id);
      if (awaiting.get(owner.id)?.has(day)) {
        values[owner.id] = null;
        gaps[owner.id] = "awaiting_amount";
      } else if (foreign.get(owner.id)?.has(day)) {
        values[owner.id] = null;
        gaps[owner.id] = "other_currency";
      } else if (
        micros !== undefined &&
        owner.connector !== null &&
        !isCoveredDay(owner, day)
      ) {
        // A connector day no ok import covered is UNKNOWN (the server's own
        // rule for the figures): what rows it has are a floor, not its total.
        values[owner.id] = micros / MICROS_PER_UNIT;
        gaps[owner.id] = "not_complete";
        hasData = true;
      } else if (micros !== undefined) {
        values[owner.id] = micros / MICROS_PER_UNIT;
        hasData = true;
      } else if (isCoveredDay(owner, day)) {
        values[owner.id] = 0;
        hasData = true;
      } else {
        values[owner.id] = null;
        gaps[owner.id] = "no_data";
      }
    }
    return { day, values, gaps, hasData };
  });
}

export const GAP_WORDS: Record<DayGap, string> = {
  no_data: "no data reported",
  not_complete: "the provider has not reported this whole day",
  awaiting_amount: "a bill awaiting its amount",
  other_currency: "money in another currency",
};

// ---------------------------------------------------------------------------
// The breakdown table
// ---------------------------------------------------------------------------

export interface BreakdownRow {
  ownerId: string;
  key: string;
  gross: number | null;
  discount: number | null;
  net: number;
  sources: string[];
}

/**
 * Rows of a `group_by=scope|sku` read, one per (owner, key). Gross and
 * discount are kept apart from net, and a sum over any line the provider did
 * not report them for is `null` — never back-filled from the net. Largest
 * net first.
 */
export function breakdownRows(
  series: readonly SpendSeriesRow[]
): BreakdownRow[] {
  const rows = new Map<
    string,
    BreakdownRow & { grossUnknown: boolean; discountUnknown: boolean }
  >();
  for (const line of series) {
    const owner = ownerKey(line);
    const id = `${owner}\u0000${line.key}`;
    const row = rows.get(id) ?? {
      ownerId: owner,
      key: line.key,
      gross: null,
      discount: null,
      net: 0,
      sources: [],
      grossUnknown: false,
      discountUnknown: false,
    };
    if (line.gross_micros === null) row.grossUnknown = true;
    else row.gross = (row.gross ?? 0) + line.gross_micros;
    if (line.discount_micros === null) row.discountUnknown = true;
    else row.discount = (row.discount ?? 0) + line.discount_micros;
    row.net += line.net_micros;
    if (!row.sources.includes(line.source)) row.sources.push(line.source);
    rows.set(id, row);
  }
  return [...rows.values()]
    .map(({ grossUnknown, discountUnknown, ...row }) => ({
      ...row,
      gross: grossUnknown ? null : row.gross,
      discount: discountUnknown ? null : row.discount,
    }))
    .sort((a, b) => b.net - a.net || a.key.localeCompare(b.key));
}

// ---------------------------------------------------------------------------
// Alerts
// ---------------------------------------------------------------------------

const RULE_LABEL: Record<string, string> = {
  mtd_threshold: "Month to date crossed a threshold",
  daily_abs: "A day's spend went over the daily limit",
  spike: "Spend spike",
  stale: "Collector stale",
  scheduled_renewal: "Scheduled renewal charged",
};

export function ruleLabel(rule: string): string {
  return RULE_LABEL[rule] ?? rule;
}

const PUSH_LABEL: Record<string, { label: string; tone: StatusTone }> = {
  pending: { label: "Not sent yet", tone: "neutral" },
  accepted: { label: "Accepted by the push service", tone: "neutral" },
  delivered: { label: "Delivered to the phone", tone: "good" },
  failed: { label: "Push failed", tone: "critical" },
  unknown_recipients: {
    label: "Recipients could not be read — will retry",
    tone: "warning",
  },
  muted: { label: "Muted", tone: "neutral" },
};

/** The push delivery as observed — "accepted" is not "delivered". */
export function pushLabel(status: string): { label: string; tone: StatusTone } {
  return PUSH_LABEL[status] ?? { label: status, tone: "warning" };
}

const COORD_LABEL: Record<string, string> = {
  pending: "not yet handed to agents",
  sent: "handed to agents",
  failed: "hand-off to agents failed — will retry",
  unsupported: "agent hand-off not available",
  disabled: "agent hand-off switched off",
};

/** The coord (agent work) delivery as observed. */
export function coordLabel(status: string): string {
  return COORD_LABEL[status] ?? status;
}
