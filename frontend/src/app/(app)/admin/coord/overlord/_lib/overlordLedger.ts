/**
 * What `/admin/coord/overlord` derives from coord's intervention ledger, as
 * pure functions (plan
 * `2026-10-01-overlord-session-supervisor-classifies-stops-and-absorbs-avoidable-escalations`
 * Phase 5). `overlordLedger.test.ts` pins every one of them; the page only
 * wires them.
 *
 * The ledger is a set of CHAINS. coord serves each chain as its newest row,
 * flattened, beside `history`: the chain's rows oldest first, the newest
 * included, at most 50. A row that writes no label inherits its
 * predecessor's label, unless it changes `stop_class`.
 *
 * **Every derived set comes from ONE unfiltered read of the whole ledger**
 * ({@link FULL_LEDGER_QUERY}). coord applies `verb` / `mode` / `stop_class`
 * filters to each chain's NEWEST row only, while a chain is a finish (or an
 * escalation) when ANY of its rows is one: a re-check (`leave`) or a
 * re-judgment (`nudge`) that supersedes a finish would drop it from a
 * filtered read, and from every count built on one.
 *
 * **Absence is never zero.** Every derivation that needs a read takes the read
 * as `null` when it has not answered, and answers UNKNOWN rather than an empty
 * list or a 0. An incomplete read (capped, inconsistent, or holding a chain
 * whose oldest rows coord did not serve) names why, and a headline derived
 * from it is UNKNOWN too.
 */

import { parse as parseYaml } from "yaml";
import { httpBodyOf, httpStatusOf } from "@/components/admin/coord/httpStatus";
import {
  isWriteFailureUnknown,
  outcomeUnknownReason,
} from "@/components/admin/coord/writeOutcome";
import {
  readIsUnknown,
  staleDetail,
  type HealthBadge,
  type HealthStripLevel,
} from "@/components/console";
import { operationsErrorMessage } from "@/lib/api/operations/base";
import type {
  InterventionMode,
  InterventionVerb,
  OperatorClassLabel,
  OverlordInterventionEntry,
  OverlordInterventionRow,
  OverlordInterventionsPage,
  OverlordInterventionsQuery,
  OverlordLabelBody,
  StopClass,
} from "@/lib/api/operations/overlordInterventions";
import { isObj, percentWords, str } from "../flow/_lib/overlordFlowStatus";

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

/** coord's stop classes. C, D and F appear only on legacy rows. */
export const STOP_CLASSES: readonly StopClass[] = [
  "A",
  "B",
  "C",
  "D",
  "E",
  "F",
  "U",
];

export const INTERVENTION_VERBS: readonly InterventionVerb[] = [
  "leave",
  "nudge",
  "handoff-prompt",
  "gate-register-nudge",
  "escalate",
  "finish+close",
  "spawn",
  "redirect",
];

export const INTERVENTION_MODES: readonly InterventionMode[] = [
  "live",
  "shadow",
];

/** The word a value takes when this page cannot know it. */
export const UNKNOWN = "UNKNOWN";

/** The first eight characters of an id: what a row shows, with the full id in a title. */
export function shortId(id: string): string {
  return id.slice(0, 8);
}

// ---------------------------------------------------------------------------
// The wire shape, narrowed
// ---------------------------------------------------------------------------

/** Thrown (and shown) when coord's page is not the shape this page reads. */
export const MALFORMED_SENTENCE =
  "coord's intervention list came back in a shape this page cannot read";

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function bool(v: unknown): boolean | null {
  return typeof v === "boolean" ? v : null;
}

/**
 * A key coord serves on every row, holding a string or `null`. `undefined`
 * when the key is absent or holds anything else.
 */
function servedStrOrNull(
  v: Record<string, unknown>,
  key: string
): string | null | undefined {
  if (!(key in v)) return undefined;
  const value = v[key];
  if (value === null) return null;
  return typeof value === "string" ? value : undefined;
}

/**
 * A row, or `null` when it is not coord's row: without the two ids, without a
 * string `verb` and `mode`, or without the `label_kind` and
 * `mapped_operator_label` keys (each a string or `null`). coord serializes
 * every column on every row, so a missing one is a shape this page cannot
 * read, and reading it as `null` would turn a finish, an escalation or a
 * label into a guess.
 */
function readRow(v: unknown): OverlordInterventionRow | null {
  if (!isObj(v)) return null;
  const id = str(v.id);
  const interventionId = str(v.intervention_id);
  if (!id || !interventionId) return null;
  if (typeof v.verb !== "string" || typeof v.mode !== "string") return null;
  const labelKind = servedStrOrNull(v, "label_kind");
  const mappedLabel = servedStrOrNull(v, "mapped_operator_label");
  if (labelKind === undefined || mappedLabel === undefined) return null;
  return {
    id,
    intervention_id: interventionId,
    supersedes: str(v.supersedes),
    session_id: str(v.session_id),
    claude_code_session_id: str(v.claude_code_session_id),
    observed_at: str(v.observed_at),
    recorded_at: str(v.recorded_at),
    stop_class: str(v.stop_class),
    strike: num(v.strike),
    catalog_hits: Array.isArray(v.catalog_hits) ? v.catalog_hits : [],
    evidence: isObj(v.evidence) ? v.evidence : null,
    verb: v.verb,
    mode: v.mode,
    outcome: str(v.outcome),
    operator_label: str(v.operator_label),
    label_kind: labelKind,
    label_source: str(v.label_source),
    recorded_by_user_id: str(v.recorded_by_user_id),
    recorded_by_agent_id: str(v.recorded_by_agent_id),
    executed: bool(v.executed),
    legacy_class: bool(v.legacy_class),
    mapped_class: str(v.mapped_class),
    mapped_operator_label: mappedLabel,
  };
}

function readEntry(v: unknown): OverlordInterventionEntry | null {
  const row = readRow(v);
  if (!row || !isObj(v)) return null;
  // coord serves every entry with its chain. An entry without one is not
  // coord's shape, and reading it as a one-row chain would hide whatever
  // finish, escalation or label its older rows hold.
  const raw = v.history;
  if (!Array.isArray(raw)) return null;
  const history: OverlordInterventionRow[] = [];
  for (const item of raw) {
    const historyRow = readRow(item);
    // One unreadable row would make the chain's label and finish state a
    // guess; the whole page is unreadable instead.
    if (!historyRow) return null;
    history.push(historyRow);
  }
  return {
    ...row,
    history,
    history_len: num(v.history_len),
    history_truncated: v.history_truncated === true,
  };
}

/**
 * coord's page, or `null` when it is not one: no `interventions` array, no
 * numeric `total_matching`, no boolean `truncated`, or any entry (or history
 * row) that is not coord's row ({@link readRow}). Unknown keys are ignored.
 */
export function readLedgerPage(
  body: unknown
): OverlordInterventionsPage | null {
  if (!isObj(body) || !Array.isArray(body.interventions)) return null;
  const total = num(body.total_matching);
  if (total === null || typeof body.truncated !== "boolean") return null;
  const interventions: OverlordInterventionEntry[] = [];
  for (const item of body.interventions) {
    const entry = readEntry(item);
    if (!entry) return null;
    interventions.push(entry);
  }
  return {
    interventions,
    total_matching: total,
    truncated: body.truncated,
    limit: num(body.limit),
    offset: num(body.offset),
  };
}

// ---------------------------------------------------------------------------
// Chains
// ---------------------------------------------------------------------------

/**
 * coord's own executed-finish predicate, row by row
 * (`overlord_false_finish_metrics.rs` `EXECUTED_FINISH_PREDICATE`): a live
 * `finish+close` whose typed `executed` is true, or, on a pre-2b row whose
 * typed value is null, whose `evidence.executed` is `true` or `"true"`. A
 * typed `false` wins over the evidence.
 */
export function isExecutedFinishRow(row: OverlordInterventionRow): boolean {
  if (row.verb !== "finish+close" || row.mode !== "live") return false;
  const fromEvidence =
    row.evidence?.executed === true || row.evidence?.executed === "true";
  return (row.executed ?? fromEvidence) === true;
}

/** The chain's rows, oldest first. An entry served without history is its own chain. */
export function chainRows(
  entry: OverlordInterventionEntry
): OverlordInterventionRow[] {
  return entry.history.length > 0 ? entry.history : [entry];
}

/** Any row of the chain is an executed live finish. */
export function isExecutedFinish(entry: OverlordInterventionEntry): boolean {
  return chainRows(entry).some(isExecutedFinishRow);
}

/**
 * The chain holds an executed live finish of class `E`: the finish a
 * `false_finish` label grades. Coord's label door takes a `false_finish` when
 * the row it writes is class E (its own class, else the chain's newest row's)
 * OR the chain holds such a finish (`overlord_interventions.rs`
 * `chain_executed_finish`); this page offers one only on such a chain, where
 * the operator's A and B are false finishes, posted as
 * `{label_kind: "false_finish", operator_label}` ({@link labelBodyFor}).
 */
export function isExecutedEFinish(entry: OverlordInterventionEntry): boolean {
  return chainRows(entry).some(
    (r) => r.stop_class === "E" && isExecutedFinishRow(r)
  );
}

/** Where the chain's newest executed live finish row sits, or `-1`. */
function newestExecutedFinishIndex(
  rows: readonly OverlordInterventionRow[]
): number {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (row && isExecutedFinishRow(row)) return i;
  }
  return -1;
}

/** The chain's newest executed live finish row, or `null`. */
export function newestExecutedFinishRow(
  entry: OverlordInterventionEntry
): OverlordInterventionRow | null {
  const rows = chainRows(entry);
  return rows[newestExecutedFinishIndex(rows)] ?? null;
}

/**
 * The chain's rows from its newest executed live finish on (the finish row
 * first), or none when it executed no finish. What answers for a finish sits
 * here: a label or a re-check on an older row graded an earlier judgment or
 * an earlier finish of the chain.
 */
function rowsFromNewestFinish(
  entry: OverlordInterventionEntry
): OverlordInterventionRow[] {
  const rows = chainRows(entry);
  const at = newestExecutedFinishIndex(rows);
  return at < 0 ? [] : rows.slice(at);
}

/**
 * How many rows the chain has, as far as the page can say: coord's
 * `history_len`, else the rows it served. `floor` marks a count that is only
 * a lower bound (a truncated chain served without `history_len`), which is
 * never shown as exact.
 */
export function chainLength(entry: OverlordInterventionEntry): {
  count: number;
  floor: boolean;
} {
  if (entry.history_len !== null) {
    return { count: entry.history_len, floor: false };
  }
  return { count: chainRows(entry).length, floor: entry.history_truncated };
}

/** Why A and B are withheld on a chain whose E finish may not have been served. */
export const HIDDEN_FINISH_REASON =
  "this chain's history is truncated, and its finish may be older than the 50 rows coord serves, so a class A or B here could read as a verdict on a finish the page cannot see";

/**
 * The by-id label form, prefilled with a chain's intervention: where a chain
 * whose finish may be hidden ({@link finishMayBeHidden}) is labelled instead.
 * The form records an `operator_page` label, which the plan's calibration
 * window counts, and takes a `false_finish` naming A or B, the shape coord's
 * metric reads as a false finish. `/next-move --label` would record an
 * `agent` label, which the window does not count (next-move's label-source
 * table).
 */
export function labelByIdHref(interventionId: string): string {
  return `/admin/coord/overlord/label?intervention_id=${encodeURIComponent(interventionId)}`;
}

/**
 * coord served only the chain's newest rows (`history_truncated`), none of
 * them is an executed E finish, so one may sit in the rows it did not serve,
 * and the newest row, which a label supersedes, is class E. coord's
 * false-finish metric reads a label as a verdict on the finish only when its
 * row is class E, its letter is E, or it is a `false_finish`
 * (`overlord_false_finish_metrics.rs`), so a `class` A or B there would read
 * as "not a false finish" on a finish the page cannot see: the page withholds
 * them ({@link HIDDEN_FINISH_REASON}). On a newest row of any other class (an
 * escalation, a nudge) A and B grade that judgment and touch no finish
 * verdict, so they stay. E is safe either way.
 */
export function finishMayBeHidden(entry: OverlordInterventionEntry): boolean {
  return (
    entry.history_truncated &&
    entry.stop_class === "E" &&
    !isExecutedEFinish(entry)
  );
}

/**
 * The chain's newest executed finish carries a verdict: a label of either
 * kind, legacy letters included, on the finish row or a later row that grades
 * the finish. Phase 0's clause 2 asks for a verdict on each finish row, so:
 * - a label written before the finish graded an earlier judgment of the
 *   chain: coord drops it from the finish when the finish changes the chain's
 *   class (`overlord_interventions.rs` `inherited_label`);
 * - a label on a later row of ANOTHER class (a re-judgment) grades that
 *   judgment, not the finish, unless it is an E (nothing was owed, so the
 *   finish was right) or a false finish (it says the finish was wrong).
 * For an E finish this is {@link newestFinishLabelIndex}'s reading, which
 * coord's false-finish metric shares; a legacy finish of another class is
 * graded by a label on a row of its own class. `false` when the chain
 * executed no finish. The reviewed count ({@link isReviewed}) is coord's
 * wider reading, and counts both kinds of label.
 */
export function finishLabelled(entry: OverlordInterventionEntry): boolean {
  const rows = rowsFromNewestFinish(entry);
  const finishClass = rows[0]?.stop_class;
  return rows.some(
    (r) =>
      (r.label_kind !== null || r.operator_label !== null) &&
      (r.stop_class === finishClass ||
        r.operator_label === "E" ||
        r.label_kind === "false_finish")
  );
}

/**
 * Where the chain's newest label ON ITS FINISH sits (`-1` when none): the
 * newest row that carries a label and is class E, labelled E, or a false
 * finish. This is the label arm
 * of coord's false-finish metric (`overlord_false_finish_metrics.rs`
 * `newest_label_false`). So a `false_finish` of either shape (bare, or naming
 * A or B) counts on any row, and a later `class` label on an E row, or an E
 * label on any row, supersedes it: a false finish the operator later corrects
 * with "Finish was right" stops counting, as it does in coord. A `class` A or
 * B on a re-judged (non-E) row grades that judgment, not the finish, and
 * changes nothing here.
 */
function newestFinishLabelIndex(
  rows: readonly OverlordInterventionRow[]
): number {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (!row || row.label_kind === null) continue;
    if (
      row.stop_class === "E" ||
      row.operator_label === "E" ||
      row.label_kind === "false_finish"
    ) {
      return i;
    }
  }
  return -1;
}

/** The chain's current label on its finish is a false finish. */
export function hasFalseFinish(entry: OverlordInterventionEntry): boolean {
  const rows = chainRows(entry);
  return rows[newestFinishLabelIndex(rows)]?.label_kind === "false_finish";
}

/**
 * The note the row at `index` introduced (`evidence.label_note`), or `null`.
 * Evidence is inherited from row to row, so a later label written without a
 * note carries an earlier label's note: a row's note is its own only when the
 * previous row did not carry the same one. On a truncated chain coord did not
 * serve the row before the oldest one shown, so whether that row's note is
 * its own cannot be told: it answers `null` there, and
 * {@link unattributedLabelNote} names the note.
 */
export function ownLabelNote(
  rows: readonly OverlordInterventionRow[],
  index: number,
  truncated = false
): string | null {
  const note = str(rows[index]?.evidence?.label_note);
  if (note === null) return null;
  if (index === 0 && truncated) return null;
  const prev = index > 0 ? rows[index - 1] : undefined;
  return prev && str(prev.evidence?.label_note) === note ? null : note;
}

/**
 * The note on the oldest row shown of a truncated chain: it was written there
 * or carried from an older row coord did not serve, and the page cannot tell
 * which. `null` on any other row, and on a chain served whole.
 */
export function unattributedLabelNote(
  rows: readonly OverlordInterventionRow[],
  index: number,
  truncated: boolean
): string | null {
  return index === 0 && truncated ? str(rows[0]?.evidence?.label_note) : null;
}

/**
 * The row carries an `/overlord-audit` verdict: its `evidence.audit` is a JSON
 * object (coord's `AUDIT_PREDICATE`; a JSON `null`, a string or an array under
 * that key is not an audit).
 */
function isAuditRow(row: OverlordInterventionRow | undefined): boolean {
  const audit = row?.evidence?.audit;
  return audit !== null && typeof audit === "object" && !Array.isArray(audit);
}

/**
 * The AUDIT arm of coord's false-finish metric (`overlord_false_finish_metrics.rs`
 * `newest_audit_false`): the chain's newest row whose `evidence.audit` is an
 * object says `false_finish`. Coord compares `evidence->'audit'->>'false_finish'`
 * with `'true'`, so JSON `true` and the string `"true"` both count. Without
 * this arm the headline would undercount every false finish `/overlord-audit`
 * found and no operator has labelled.
 */
export function auditSaysFalseFinish(
  entry: OverlordInterventionEntry
): boolean {
  const rows = chainRows(entry);
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (isAuditRow(row)) {
      const verdict = (row?.evidence?.audit as Record<string, unknown>)
        .false_finish;
      return verdict === true || verdict === "true";
    }
  }
  return false;
}

/**
 * Someone has looked at the chain: a row of it carries an audit or a label of
 * either kind, wherever it sits (coord's `overlord_audited_finish_total`, the
 * deliberately wide reading: a label that predates the finish or grades a
 * later re-judgment counts too). The false-finish count is read against it: a
 * finish nobody reviewed counts as not false.
 */
export function isReviewed(entry: OverlordInterventionEntry): boolean {
  return chainRows(entry).some((r) => isAuditRow(r) || r.label_kind !== null);
}

/**
 * A row's label in words: `false finish`, with the class it names when it
 * names one, or the class letter. A legacy letter says what coord maps it to,
 * or that the mapping is unknown.
 */
export function labelWordsOf(row: OverlordInterventionRow): string | null {
  if (row.label_kind === null && row.operator_label === null) return null;
  if (row.label_kind === "false_finish") {
    return row.operator_label
      ? `false finish (${row.operator_label})`
      : "false finish";
  }
  const letter = row.operator_label;
  if (!letter) return row.label_kind ?? "labelled";
  const mapped = row.mapped_operator_label;
  if (mapped === letter) return letter;
  return mapped ? `${letter} (as ${mapped})` : `${letter} (no mapping)`;
}

/** The label the chain carries now: its newest row's, which inherits it. */
export function currentLabel(entry: OverlordInterventionEntry): {
  label: string;
  kind: string | null;
  source: string | null;
} | null {
  const label = labelWordsOf(entry);
  if (label === null) return null;
  return { label, kind: entry.label_kind, source: entry.label_source };
}

// ---------------------------------------------------------------------------
// The retired T+24 h re-check
// ---------------------------------------------------------------------------

/**
 * The row carries a passed T+24 h re-check. The re-check gates were retired
 * on 2026-10-23, so only old rows carry one. A string `evidence.recheck`, and
 * a re-check with only a T+4 h result, pass nothing.
 */
function recheckPassed(row: OverlordInterventionRow): boolean {
  const recheck = row.evidence?.recheck;
  if (!isObj(recheck)) return false;
  const t24h = recheck.t24h;
  return isObj(t24h) && t24h.verdict === "passed";
}

/**
 * Every chain whose newest executed finish a passed T+24 h re-check cleared:
 * the re-check sits on the finish row or a later one, since one before it
 * checked an earlier finish of the chain. A re-check clears the chain it sits
 * on and nothing else: `evidence.recheck_of`, where a row carries one, names
 * the finding the re-check bridged, never an intervention. Read it from the
 * full-ledger set only, so the cleared set (and every count built on it) does
 * not move with the ledger section's filters or page.
 */
export function clearedChains(
  entries: Iterable<OverlordInterventionEntry>
): Set<string> {
  const cleared = new Set<string>();
  for (const entry of entries) {
    if (rowsFromNewestFinish(entry).some(recheckPassed)) {
      cleared.add(entry.intervention_id);
    }
  }
  return cleared;
}

function observedMs(entry: OverlordInterventionEntry): number | null {
  const t = entry.observed_at ? Date.parse(entry.observed_at) : NaN;
  return Number.isFinite(t) ? t : null;
}

/**
 * The executed finishes that still need the operator's verdict: no label that
 * grades the chain's newest executed finish ({@link finishLabelled}) and no
 * passed T+24 h re-check on that finish or after it ({@link clearedChains}).
 * Oldest observation first; an entry with no readable time sorts last.
 */
export function needsVerdict(
  finishes: readonly OverlordInterventionEntry[],
  cleared: ReadonlySet<string>
): OverlordInterventionEntry[] {
  return finishes
    .filter(
      (e) =>
        isExecutedFinish(e) &&
        !finishLabelled(e) &&
        !cleared.has(e.intervention_id)
    )
    .sort((a, b) => {
      const ta = observedMs(a);
      const tb = observedMs(b);
      if (ta === null || tb === null) {
        return ta === tb ? 0 : ta === null ? 1 : -1;
      }
      return ta - tb;
    });
}

/**
 * The executed finishes whose newest finish carries no verdict
 * ({@link finishLabelled}) and left the awaiting list only because a passed
 * T+24 h re-check cleared it. They await nothing, but no operator ever gave
 * them a verdict either.
 */
export function recheckClearedFinishes(
  finishes: readonly OverlordInterventionEntry[],
  cleared: ReadonlySet<string>
): number {
  return finishes.filter(
    (e) =>
      isExecutedFinish(e) &&
      !finishLabelled(e) &&
      cleared.has(e.intervention_id)
  ).length;
}

// ---------------------------------------------------------------------------
// Escalations
// ---------------------------------------------------------------------------

export const NO_CLAUSE_TEXT = "no clause cited";

/** The clause an escalation cited, as the queue shows and groups it. */
export interface CitedClause {
  /** What the page shows. */
  text: string;
  /**
   * What occurrences are counted by: the clause without its version, so a
   * re-versioned clause is still the same topic. `null` when none was cited.
   */
  key: string | null;
  /** The policy document to open to narrow the clause, when the citation names one. */
  doc: string | null;
  source: "reserving_clause" | "catalog_hits" | "none";
}

function scalarText(v: unknown): string | null {
  if (typeof v === "string") return v.trim() || null;
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return null;
}

function hitText(hit: unknown): string | null {
  if (isObj(hit)) {
    return (
      scalarText(hit.clause) ??
      scalarText(hit.id) ??
      scalarText(hit.name) ??
      JSON.stringify(hit)
    );
  }
  return scalarText(hit);
}

/**
 * The clause a row cites, from `evidence.reserving_clause`: a string is the
 * clause; an object is `doc clause`, then ` item N` when `item` is set, then
 * ` (vVERSION)` when `version` is set. With no citation there, a non-empty
 * `catalog_hits` stands in. Otherwise no clause was cited, and a catalog
 * clause is owed.
 */
export function citedClause(row: OverlordInterventionRow): CitedClause {
  const rc = row.evidence?.reserving_clause;
  const text = scalarText(rc);
  if (typeof rc === "string" && text) {
    return { text, key: text, doc: null, source: "reserving_clause" };
  }
  if (isObj(rc)) {
    const doc = scalarText(rc.doc);
    const item = scalarText(rc.item);
    const parts = [doc, scalarText(rc.clause), item ? `item ${item}` : null];
    const key = parts.filter((p): p is string => p !== null).join(" ");
    if (key) {
      const version = scalarText(rc.version);
      return {
        text: version ? `${key} (v${version})` : key,
        key,
        doc,
        source: "reserving_clause",
      };
    }
  }
  const hits = row.catalog_hits
    .map(hitText)
    .filter((h): h is string => h !== null);
  if (hits.length > 0) {
    const joined = hits.join(", ");
    return { text: joined, key: joined, doc: null, source: "catalog_hits" };
  }
  return { text: NO_CLAUSE_TEXT, key: null, doc: null, source: "none" };
}

/** Where to narrow a cited policy document. */
export function policyHref(doc: string): string {
  const params = new URLSearchParams({ kind: "policy", name: doc });
  return `/admin/coord/prompt-documents?${params.toString()}`;
}

/**
 * The chain escalated: ANY of its rows has the verb `escalate`. A re-check or
 * a re-judgment that supersedes the escalation does not take the chain out of
 * the queue or the agreement count.
 */
export function isEscalation(entry: OverlordInterventionEntry): boolean {
  return chainRows(entry).some((r) => r.verb === "escalate");
}

/** The chain's newest `escalate` row and its place in the chain, or `null`. */
function newestEscalation(
  entry: OverlordInterventionEntry
): { row: OverlordInterventionRow; index: number } | null {
  const rows = chainRows(entry);
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (row?.verb === "escalate") return { row, index: i };
  }
  return null;
}

/**
 * When the chain escalated: its newest `escalate` row's observation time. The
 * chain's own `observed_at` is its newest row's, which on an escalation
 * re-judged later is the re-judgment's. `null` when coord served no time on
 * that row, or the chain never escalated.
 */
export function escalatedAt(entry: OverlordInterventionEntry): string | null {
  return newestEscalation(entry)?.row.observed_at ?? null;
}

/**
 * The clause the chain's escalation cited: its newest `escalate` row's. A
 * chain that never escalated shows whatever its newest row cites.
 */
export function escalationClause(
  entry: OverlordInterventionEntry
): CitedClause {
  return citedClause(newestEscalation(entry)?.row ?? entry);
}

const CLASS_LABELS: readonly OperatorClassLabel[] = ["A", "B", "E"];

function asClassLabel(v: string | null): OperatorClassLabel | null {
  return CLASS_LABELS.find((c) => c === v) ?? null;
}

/** The operator's verdict on an escalation. */
export interface EscalationVerdict {
  /** The letter as stored: A, B or E, or a legacy C, D or F. */
  letter: string;
  /**
   * coord's `mapped_operator_label`: the letter in today's A/B/E vocabulary
   * (a legacy C is B, a legacy F is A). `null` is UNKNOWN, and the verdict is
   * left out of the agreement counts rather than guessed.
   */
  mapped: OperatorClassLabel | null;
  /** `class`, or `false_finish` naming the class the session should have had. */
  kind: string;
  source: string | null;
}

/**
 * The operator's verdict on the chain's escalation: the newest row, from its
 * newest `escalate` row on, that carries a label with a class letter, of
 * either kind (a false finish that names A or B is that class). A label on an
 * older judgment graded that judgment and is not read. A bare `false_finish`
 * names no class and is skipped. `null` while no such label exists.
 */
export function escalationVerdict(
  entry: OverlordInterventionEntry
): EscalationVerdict | null {
  const escalation = newestEscalation(entry);
  if (!escalation) return null;
  const rows = chainRows(entry);
  for (let i = rows.length - 1; i >= escalation.index; i--) {
    const row = rows[i];
    if (!row || row.label_kind === null || row.operator_label === null) {
      continue;
    }
    return {
      letter: row.operator_label,
      mapped: asClassLabel(row.mapped_operator_label),
      kind: row.label_kind,
      source: row.label_source,
    };
  }
  return null;
}

/**
 * The policy-ambiguity occurrences: per cited clause key, how many
 * escalations are currently labelled A ("the agent could have done it"),
 * read through coord's mapping.
 */
export function clauseOccurrences(
  escalations: readonly OverlordInterventionEntry[]
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const entry of escalations) {
    if (escalationVerdict(entry)?.mapped !== "A") continue;
    const { key } = escalationClause(entry);
    if (key === null) continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/** The queue order: unlabelled escalations first, each group as coord served it. */
export function escalationQueue(
  escalations: readonly OverlordInterventionEntry[]
): OverlordInterventionEntry[] {
  const open = escalations.filter((e) => escalationVerdict(e) === null);
  const labelled = escalations.filter((e) => escalationVerdict(e) !== null);
  return [...open, ...labelled];
}

// ---------------------------------------------------------------------------
// Headlines
// ---------------------------------------------------------------------------

/** Below this many class labels the agreement share is not published. */
export const AGREEMENT_MIN_LABELS = 20;

export type AgreementHeadline =
  | { kind: "unknown"; why: string }
  | { kind: "insufficient"; labelled: number; unmapped: number }
  | {
      kind: "share";
      share: number;
      couldHave: number;
      labelled: number;
      unmapped: number;
    };

/** Why an incomplete read cannot carry a headline, in one clause. */
function incompleteWhy(gaps: readonly string[]): string {
  return `the ledger read is incomplete (${gaps.join("; ")})`;
}

/**
 * The share of overlord escalations labelled "the agent could have done it",
 * over every escalation whose verdict coord maps to A, B or E
 * (`mapped_operator_label`). A verdict coord cannot map (a legacy D) is
 * UNKNOWN: left out of both counts and reported as `unmapped`. Below
 * {@link AGREEMENT_MIN_LABELS} labels it is `insufficient`, never a number.
 * An unread or incomplete ledger read (`gaps` non-empty) is UNKNOWN.
 */
export function agreementHeadline(
  escalations: readonly OverlordInterventionEntry[] | null,
  gaps: readonly string[]
): AgreementHeadline {
  if (escalations === null) {
    return { kind: "unknown", why: "the ledger has not been read" };
  }
  if (gaps.length > 0) return { kind: "unknown", why: incompleteWhy(gaps) };
  let labelled = 0;
  let couldHave = 0;
  let unmapped = 0;
  for (const entry of escalations) {
    const verdict = escalationVerdict(entry);
    if (verdict === null) continue;
    if (verdict.mapped === null) {
      unmapped += 1;
      continue;
    }
    labelled += 1;
    if (verdict.mapped === "A") couldHave += 1;
  }
  if (labelled < AGREEMENT_MIN_LABELS) {
    return { kind: "insufficient", labelled, unmapped };
  }
  return {
    kind: "share",
    share: couldHave / labelled,
    couldHave,
    labelled,
    unmapped,
  };
}

function unmappedWords(n: number): string {
  if (n === 0) return "";
  return `; ${n} legacy label${n === 1 ? "" : "s"} with no mapping left out`;
}

/** The agreement headline's two values, as the tile shows them. */
export function agreementWords(h: AgreementHeadline): {
  value: string;
  counts: string | null;
} {
  switch (h.kind) {
    case "unknown":
      return { value: UNKNOWN, counts: null };
    case "insufficient":
      return {
        value: "insufficient",
        counts: `${h.labelled} of ${AGREEMENT_MIN_LABELS} labels${unmappedWords(h.unmapped)}`,
      };
    case "share":
      return {
        value: percentWords(h.share),
        counts: `${h.couldHave} of ${h.labelled} labelled${unmappedWords(h.unmapped)}`,
      };
  }
}

export type FalseFinishHeadline =
  | { kind: "unknown"; why: string }
  | {
      kind: "count";
      falseFinishes: number;
      reviewed: number;
      executed: number;
    };

/**
 * k of N: executed-finish chains that coord's false-finish metric counts (the
 * current finish label is a false finish, or the newest audit says so), over
 * every executed-finish chain, with the ones anyone reviewed ({@link
 * isReviewed}, coord's `overlord_audited_finish_total`) beside it: k counts
 * only recorded verdicts, so k of N reads against how many were looked at. An
 * unread or incomplete ledger read (`gaps` non-empty) is UNKNOWN, never 0.
 */
export function falseFinishHeadline(
  finishes: readonly OverlordInterventionEntry[] | null,
  gaps: readonly string[]
): FalseFinishHeadline {
  if (finishes === null) {
    return { kind: "unknown", why: "the ledger has not been read" };
  }
  if (gaps.length > 0) return { kind: "unknown", why: incompleteWhy(gaps) };
  const executed = finishes.filter(isExecutedFinish);
  return {
    kind: "count",
    falseFinishes: executed.filter(
      (e) => hasFalseFinish(e) || auditSaysFalseFinish(e)
    ).length,
    reviewed: executed.filter(isReviewed).length,
    executed: executed.length,
  };
}

// ---------------------------------------------------------------------------
// The served stop-short-rate document
// ---------------------------------------------------------------------------

export const STOP_SHORT_DOCUMENT = {
  kind: "success_metric",
  name: "stop-short-rate",
} as const;

export const STOP_SHORT_HREF = `/admin/coord/prompt-documents?${new URLSearchParams(
  STOP_SHORT_DOCUMENT
).toString()}`;

export type SourceKind =
  | "named"
  | "http"
  | "manual"
  | "untyped"
  | "absent"
  | "unreadable";

/** The document's state. The value is never computed here, so it reads UNKNOWN. */
export interface StopShortReading {
  metric: string | null;
  sourceKind: SourceKind;
  /** The declared baseline as text, or `null` when the document declares none. */
  baseline: string | null;
  baselineAsOf: string | null;
  /** Why the value is UNKNOWN, in the operator's words. */
  reason: string;
}

const FRONTMATTER = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

/** `body` from the flat row, or from coord's `{document: {body}}` envelope. */
function bodyOf(doc: unknown): string | null {
  if (!isObj(doc)) return null;
  if (typeof doc.body === "string") return doc.body;
  const wrapped = isObj(doc.document) ? doc.document.body : undefined;
  return typeof wrapped === "string" ? wrapped : null;
}

/** The backend's `source_query_type` (`objectives_frontmatter.py`), ported. */
function sourceKindOf(value: unknown): SourceKind {
  if (value === null || value === undefined) return "absent";
  if (isObj(value)) {
    const keys = Object.keys(value);
    const only = keys.length === 1 ? keys[0] : undefined;
    return only === "named" || only === "http" || only === "manual"
      ? only
      : "untyped";
  }
  if (typeof value === "string") {
    const colon = value.indexOf(":");
    const prefix = colon >= 0 ? value.slice(0, colon).trim() : "";
    if (prefix === "named" || prefix === "http" || prefix === "manual") {
      return prefix;
    }
    return value.trim() ? "untyped" : "absent";
  }
  return "untyped";
}

function unreadable(reason: string): StopShortReading {
  return {
    metric: null,
    sourceKind: "unreadable",
    baseline: null,
    baselineAsOf: null,
    reason,
  };
}

/**
 * The served stop-short-rate document's state, from its YAML frontmatter
 * (`metric`, `source_query`, `baseline`). The page shows this state and never
 * a number it computes. A `manual:` source or a null baseline is spelled out
 * as the reason coord serves no computed value.
 */
export function readStopShortDocument(doc: unknown): StopShortReading {
  const body = bodyOf(doc);
  if (body === null) {
    return unreadable(
      "the document came back without a body, so its state is unknown"
    );
  }
  const match = FRONTMATTER.exec(body);
  if (!match) {
    return unreadable(
      "the document carries no frontmatter, so its source and baseline are unknown"
    );
  }
  let fm: unknown;
  try {
    fm = parseYaml(match[1] ?? "");
  } catch {
    fm = undefined;
  }
  if (!isObj(fm)) {
    return unreadable(
      "its frontmatter could not be read, so its source and baseline are unknown"
    );
  }
  const sourceKind = sourceKindOf(fm.source_query);
  const baseline =
    fm.baseline === null || fm.baseline === undefined
      ? null
      : (scalarText(fm.baseline) ?? JSON.stringify(fm.baseline));
  const why: string[] = [];
  if (sourceKind === "manual") {
    why.push("its source_query is manual: (an agent computes it by hand)");
  } else if (sourceKind === "untyped" || sourceKind === "absent") {
    why.push("its source_query names nothing coord can run");
  }
  if (baseline === null) why.push("its baseline is null (not yet measured)");
  const reason =
    why.length > 0
      ? `coord serves no computed value for it: ${why.join(", and ")}`
      : `coord serves its definition (a ${sourceKind}: source, baseline ${baseline}) but no current value, and this page never computes one`;
  return {
    metric: scalarText(fm.metric),
    sourceKind,
    baseline,
    baselineAsOf: scalarText(fm.baseline_as_of),
    reason,
  };
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/** One page of a set read: coord's cap. */
export const SET_PAGE_LIMIT = 200;
/** Pages a set read takes before it calls itself incomplete. */
export const SET_MAX_PAGES = 10;

/**
 * The one set read: every chain, unfiltered. Finishes, escalations, the
 * cleared re-checks and every count on the page are derived from it, because
 * coord's filters match a chain's newest row only.
 */
export const FULL_LEDGER_QUERY: OverlordInterventionsQuery = {};

/** Every chain matching a query, paged. */
export interface ChainSet {
  entries: OverlordInterventionEntry[];
  /** Every chain was read, consistently, with every row of each: `gaps` is empty. */
  complete: boolean;
  /** Why the set is incomplete, in the operator's words; empty when complete. */
  gaps: string[];
  /** coord's `total_matching` on the last page read. */
  totalMatching: number;
}

function chainsWord(n: number): string {
  return `${n} chain${n === 1 ? "" : "s"}`;
}

/**
 * Page through every chain matching `base`, {@link SET_PAGE_LIMIT} at a time,
 * until coord says nothing is left, at most {@link SET_MAX_PAGES} pages. A
 * chain that shifts across a page boundary is kept once. Throws on a page that
 * is not coord's shape.
 *
 * Complete only when nothing below happened, each named in `gaps`:
 *
 * - the page cap was reached with coord still saying `truncated`, or coord
 *   said `truncated` on an empty page (the offset could never move);
 * - offset paging over a ledger being appended to skipped or repeated a
 *   chain: `total_matching` moved between the first page and the last, or
 *   the distinct chains collected differ from it (`/overlord-audit`'s check);
 * - a chain has more rows than coord serves (`history_truncated`), or came
 *   back with fewer rows than its `history_len` without being marked
 *   truncated, so some of its rows, and any finish, escalation or label on
 *   them, were not read.
 */
export async function readChainSet(
  base: OverlordInterventionsQuery,
  read: (query: OverlordInterventionsQuery) => Promise<unknown>
): Promise<ChainSet> {
  const seen = new Map<string, OverlordInterventionEntry>();
  const gaps: string[] = [];
  let offset = 0;
  let firstTotal: number | null = null;
  let lastTotal = 0;
  let walked = false;
  for (let page = 0; page < SET_MAX_PAGES; page++) {
    const body = readLedgerPage(
      await read({ ...base, limit: SET_PAGE_LIMIT, offset })
    );
    if (!body) throw new Error(MALFORMED_SENTENCE);
    for (const entry of body.interventions) {
      if (!seen.has(entry.intervention_id)) {
        seen.set(entry.intervention_id, entry);
      }
    }
    firstTotal ??= body.total_matching;
    lastTotal = body.total_matching;
    if (!body.truncated) {
      walked = true;
      break;
    }
    if (body.interventions.length === 0) {
      gaps.push("coord said more chains remained but served an empty page");
      break;
    }
    offset += body.interventions.length;
  }
  if (!walked && gaps.length === 0) {
    gaps.push(
      `coord holds more chains than this page reads (it stops after ${SET_MAX_PAGES * SET_PAGE_LIMIT})`
    );
  }
  const entries = [...seen.values()];
  if (walked && firstTotal !== null && firstTotal !== lastTotal) {
    gaps.push(
      `coord's count moved while the pages were read (${firstTotal} on the first page, ${lastTotal} on the last)`
    );
  }
  if (walked && entries.length !== lastTotal) {
    gaps.push(
      `the read collected ${chainsWord(entries.length)} where coord counts ${lastTotal}`
    );
  }
  const partial = entries.filter((e) => e.history_truncated).length;
  if (partial > 0) {
    gaps.push(
      `${chainsWord(partial)} ${partial === 1 ? "has" : "have"} more rows than coord serves, so ${partial === 1 ? "its" : "their"} oldest rows were not read`
    );
  }
  const short = entries.filter(
    (e) =>
      !e.history_truncated &&
      e.history_len !== null &&
      e.history.length < e.history_len
  ).length;
  if (short > 0) {
    const one = short === 1;
    gaps.push(
      `${chainsWord(short)} came back with fewer rows than coord counts in ${one ? "it" : "them"}, without being marked truncated, so some of ${one ? "its" : "their"} rows were not read`
    );
  }
  return {
    entries,
    complete: gaps.length === 0,
    gaps,
    totalMatching: lastTotal,
  };
}

export const LEDGER_PAGE_LIMIT = 50;

export type ClassFilter = "all" | StopClass;
export type ModeFilter = "all" | InterventionMode;
export type VerbFilter = "all" | InterventionVerb;

export interface LedgerFilters {
  stopClass: ClassFilter;
  mode: ModeFilter;
  verb: VerbFilter;
  unlabelledOnly: boolean;
}

export const DEFAULT_LEDGER_FILTERS: LedgerFilters = {
  stopClass: "all",
  mode: "all",
  verb: "all",
  unlabelledOnly: false,
};

/** The ledger page's query. Filters apply to each chain's newest row. */
export function ledgerQuery(
  filters: LedgerFilters,
  offset: number
): OverlordInterventionsQuery {
  const query: OverlordInterventionsQuery = {};
  if (filters.stopClass !== "all") query.stop_class = filters.stopClass;
  if (filters.verb !== "all") query.verb = filters.verb;
  if (filters.mode !== "all") query.mode = filters.mode;
  if (filters.unlabelledOnly) query.unlabelled = true;
  query.limit = LEDGER_PAGE_LIMIT;
  query.offset = offset;
  return query;
}

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

/** The longest note coord accepts on a false finish. */
export const NOTE_MAX = 500;

/**
 * Which chain a label is for: its intervention, and ONE hint web narrows its
 * newest-row lookup with. Both session columns are nullable: `session_id` is
 * null on most chains, `claude_code_session_id` on very few. So the hint is
 * the coord `session_id` when the chain has one, else its
 * `claude_code_session_id`, never both, and none when the chain has neither.
 */
function labelTarget(
  entry: OverlordInterventionEntry
): Pick<
  OverlordLabelBody,
  "intervention_id" | "session_id" | "claude_code_session_id"
> {
  const id = entry.intervention_id;
  if (entry.session_id) {
    return { intervention_id: id, session_id: entry.session_id };
  }
  if (entry.claude_code_session_id) {
    return {
      intervention_id: id,
      claude_code_session_id: entry.claude_code_session_id,
    };
  }
  return { intervention_id: id };
}

export function classLabelBody(
  entry: OverlordInterventionEntry,
  label: OperatorClassLabel
): OverlordLabelBody {
  return { ...labelTarget(entry), label_kind: "class", operator_label: label };
}

/**
 * A false-finish body: bare ("it still owed work"), or naming the class the
 * session should have had (A or B; coord refuses E). The note goes only when
 * it says something.
 */
export function falseFinishBody(
  entry: OverlordInterventionEntry,
  note: string,
  label?: "A" | "B"
): OverlordLabelBody {
  const trimmed = note.trim();
  return {
    ...labelTarget(entry),
    label_kind: "false_finish",
    ...(label ? { operator_label: label } : {}),
    ...(trimmed ? { note: trimmed } : {}),
  };
}

/**
 * The body a class button posts. On a chain that executed an E finish
 * ({@link isExecutedEFinish}) A and B say the finish was false, so they are
 * posted as `{label_kind: "false_finish", operator_label}` with the note:
 * coord's metric reads a `class` label there as NOT a false finish, and as
 * superseding an earlier one, while `/overlord-audit` (and `/next-move
 * --label`) read the operator's A or B on a finish as a false finish. E stays
 * a `class` label ("Finish was right"), and takes no note. On any other chain
 * A, B and E are `class` labels.
 */
export function labelBodyFor(
  entry: OverlordInterventionEntry,
  label: OperatorClassLabel,
  note: string
): OverlordLabelBody {
  if (label !== "E" && isExecutedEFinish(entry)) {
    return falseFinishBody(entry, note, label);
  }
  return classLabelBody(entry, label);
}

/**
 * The command that reopens a session marked finished, run INSIDE that
 * session. `/finish-session` acts on the session it runs in: it resolves
 * `$CLAUDE_CODE_SESSION_ID` before any `--session` argument, and refuses an
 * id it cannot prove is its own. So the command names no session, and run in
 * any other session it would act on that one, never on this one.
 */
export const UNDO_COMMAND = "/finish-session --undo";

/**
 * The note the chain's current false-finish label introduced, if any: never
 * one it inherited from an earlier label ({@link ownLabelNote}).
 *
 * The row coord serves that label on need not be the row that WROTE it: a
 * successor that writes no label and keeps the class (an `/overlord-audit`
 * row, a re-check) inherits the label but replaces the evidence, so the note
 * is not on it. The note is therefore read back along the run of rows that
 * carry this same label, from the newest, and the newest note one of them
 * introduced is the label's. A different label ends the run, so a later false
 * finish written without a note shows none, even though the evidence it
 * inherited still carries an earlier label's. On a truncated chain a run that
 * reaches the oldest row shown finds no note there: it may be an older
 * label's ({@link ownLabelNote}).
 */
export function falseFinishNote(
  entry: OverlordInterventionEntry
): string | null {
  const rows = chainRows(entry);
  const index = newestFinishLabelIndex(rows);
  const current = rows[index];
  if (current?.label_kind !== "false_finish") return null;
  for (let i = index; i >= 0; i--) {
    const row = rows[i];
    if (
      !row ||
      row.label_kind !== current.label_kind ||
      row.operator_label !== current.operator_label
    ) {
      break;
    }
    const note = ownLabelNote(rows, i, entry.history_truncated);
    if (note !== null) return note;
  }
  return null;
}

/** The page section a label was written from: its outcome shows there. */
export type LedgerSectionId = "finishes" | "escalations" | "ledger";

/**
 * Where a label write left coord: `recorded` (it holds the label),
 * `unknown` (it may or may not: re-read before labelling again) or
 * `refused` (it does not).
 */
export type WriteState = "recorded" | "unknown" | "refused";

export interface WriteOutcome {
  section: LedgerSectionId;
  interventionId: string;
  state: WriteState;
  sentence: string;
  /** A false finish was recorded: offer `/finish-session --undo` for this session. */
  undo: { claudeCodeSessionId: string | null } | null;
}

function labelWords(body: OverlordLabelBody): string {
  if (body.label_kind === "false_finish") {
    return body.operator_label
      ? `a false finish (class ${body.operator_label})`
      : "a false finish";
  }
  return `class ${body.operator_label ?? "?"}`;
}

/**
 * Why the label proxy dropped the note (`note_refused`, coord's `{error,
 * field}` for the evidence it refused), in words.
 */
function noteRefusedWords(refused: unknown): string {
  if (!isObj(refused)) return "no reason was given";
  const error = str(refused.error) ?? "an unnamed refusal";
  const field = str(refused.field);
  return `coord refused it (${error}${field ? ` on ${field}` : ""})`;
}

/**
 * What became of the note on a write coord recorded but answered unreadably,
 * as the proxy's error states it (`note_stored`, `note_refused`), as a
 * sentence to append; `""` when no note was sent. An error without the field
 * leaves the note's fate UNKNOWN, never stored.
 */
function recordedNoteSentence(
  body: OverlordLabelBody,
  detail: Record<string, unknown> | null
): string {
  if (body.note === undefined) return "";
  if (detail?.note_stored === true) {
    return ` The note "${body.note}" was stored with it.`;
  }
  if (detail?.note_stored === false) {
    return ` The note was not stored: ${noteRefusedWords(detail.note_refused)}.`;
  }
  return ` Whether the note "${body.note}" was stored is UNKNOWN (the answer did not say).`;
}

/**
 * What a successful label write did, from coord's new row. With a note, the
 * answer says whether it was stored: `note_stored: true` stored it,
 * `note_stored: false` means coord refused the evidence the note rode in and
 * the label landed without it, and an answer without the field leaves the
 * note's fate UNKNOWN, never stored.
 */
export function labelSucceeded(
  section: LedgerSectionId,
  entry: OverlordInterventionEntry,
  body: OverlordLabelBody,
  row: unknown
): WriteOutcome {
  const stored = isObj(row) ? row : {};
  const source = str(stored.label_source);
  const rowId = str(stored.id);
  const noteSent = body.note !== undefined;
  const noteStored = noteSent && stored.note_stored === true;
  const noteDropped = noteSent && stored.note_stored === false;
  const note = noteStored ? ` with the note "${body.note}"` : "";
  const where = rowId ? ` as row ${shortId(rowId)}` : "";
  const by = source ? ` (label source ${source})` : "";
  const dropped = noteDropped
    ? `, but the note was not stored: ${noteRefusedWords(stored.note_refused)}`
    : noteSent && !noteStored
      ? `; whether the note "${body.note}" was stored is UNKNOWN (the answer did not say)`
      : "";
  return {
    section,
    interventionId: entry.intervention_id,
    state: "recorded",
    sentence: `Recorded ${labelWords(body)}${note} on intervention ${shortId(entry.intervention_id)}${where}${by}${dropped}.`,
    undo:
      body.label_kind === "false_finish"
        ? {
            claudeCodeSessionId:
              str(stored.claude_code_session_id) ??
              entry.claude_code_session_id,
          }
        : null,
  };
}

/**
 * The label proxy's error object (`overlord_labels.py`), from FastAPI's
 * `{detail: {…}}` or the flattened production envelope; `null` when the body
 * is not a JSON object.
 */
function proxyDetail(err: unknown): Record<string, unknown> | null {
  const raw = httpBodyOf(err);
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObj(parsed)) return null;
  return isObj(parsed.detail) ? parsed.detail : parsed;
}

/**
 * What the label proxy itself said about the write
 * (`overlord_labels.py`): `write_landed` when coord recorded it and only its
 * answer was unreadable, `write_may_have_landed` when a transport failure
 * leaves it open, `false` when the proxy says no label was written. `null`
 * when the body is not the proxy's envelope (an intermediary's page). Read
 * from FastAPI's `{detail: {…}}` or the flattened production envelope.
 */
function proxyWriteFlag(err: unknown): "landed" | "may_have" | "no" | null {
  const detail = proxyDetail(err);
  if (detail === null) return null;
  if (detail.write_landed === true) return "landed";
  if (detail.write_may_have_landed === true) return "may_have";
  return typeof detail.error === "string" ? "no" : null;
}

/**
 * Where a failed label POST left coord. A 4xx is coord (or the proxy)
 * refusing the request, so nothing was written. On a 5xx the proxy's own
 * flags decide; a 5xx that is not the proxy's envelope, and a failure with no
 * status at all, leave the write open (`isWriteFailureUnknown`), except the
 * browser reporting it is offline.
 */
export function labelWriteState(err: unknown): WriteState {
  const flag = proxyWriteFlag(err);
  if (flag === "landed") return "recorded";
  if (flag === "may_have") return "unknown";
  const status = httpStatusOf(err);
  if (status !== null) {
    if (status < 500 || flag === "no") return "refused";
    return "unknown";
  }
  return isWriteFailureUnknown(err) ? "unknown" : "refused";
}

/**
 * What a failed label write left behind, in the operator's words. The
 * proxy's own messages already say whether the label may have been written;
 * where no proxy message said so, this page says it. On a write coord
 * recorded, it also says what became of the note ({@link recordedNoteSentence}).
 */
export function labelFailed(
  section: LedgerSectionId,
  entry: OverlordInterventionEntry,
  body: OverlordLabelBody,
  err: unknown
): WriteOutcome {
  const state = labelWriteState(err);
  const flag = proxyWriteFlag(err);
  const what = `${labelWords(body)} on intervention ${shortId(entry.intervention_id)}`;
  const said =
    httpStatusOf(err) === null && state === "unknown"
      ? outcomeUnknownReason(err)
      : operationsErrorMessage(err);
  let sentence: string;
  if (state === "recorded") {
    sentence = `Recorded ${what}: ${said}.${recordedNoteSentence(body, proxyDetail(err))}`;
  } else if (state === "unknown") {
    sentence = `The outcome of ${what} is unknown: ${said}.`;
    if (flag !== "may_have") {
      sentence +=
        " The label may have been written; check this intervention's history before labelling it again.";
    }
  } else {
    sentence = `Could not record ${what}: ${said}.`;
  }
  return {
    section,
    interventionId: entry.intervention_id,
    state,
    sentence,
    undo:
      state === "recorded" && body.label_kind === "false_finish"
        ? { claudeCodeSessionId: entry.claude_code_session_id }
        : null,
  };
}

// ---------------------------------------------------------------------------
// The health strip
// ---------------------------------------------------------------------------

export interface ReadState {
  /** An answer has landed. */
  loaded: boolean;
  /** The latest read failed. */
  failed: boolean;
  /** The failure, in the operator's words. */
  failure: string | null;
}

export interface LedgerHealthInput {
  /** The full-ledger read every count below is derived from. */
  chains: ReadState;
  /** The ledger section's own filtered page. */
  ledger: ReadState;
  stopShort: ReadState;
  /** Finishes awaiting a verdict; `null` when unknown. */
  awaiting: number | null;
  /** Unlabelled finishes a passed T+24 h re-check took off that list; `null` when unknown. */
  clearedFinishes: number | null;
  /** Executed-finish chains; `null` when unknown. */
  executedFinishes: number | null;
  escalationCount: number | null;
  unlabelledEscalations: number | null;
  /** Why the full-ledger read is incomplete (its counts are then floors); empty when complete. */
  chainGaps: readonly string[];
  ledgerTotal: number | null;
}

export interface LedgerHealth {
  level: HealthStripLevel;
  headline: string;
  detail: string;
  badges: HealthBadge[];
}

/** A count as a badge shows it: `–` when unknown, `≥N` when the read was capped. */
export function countWords(n: number | null, complete = true): string {
  if (n === null) return "–";
  return complete ? String(n) : `≥${n}`;
}

function readWord(r: ReadState): string {
  if (readIsUnknown(r.loaded, r.failed)) return "unknown";
  if (r.failed) return "stale";
  return r.loaded ? "read" : "reading";
}

function ledgerBadges(input: LedgerHealthInput): HealthBadge[] {
  const complete = input.chainGaps.length === 0;
  // A failed refresh keeps the last good page on screen, so its total is
  // that page's: shown, but never as current.
  const ledgerStale = input.ledger.loaded && input.ledger.failed;
  return [
    {
      key: "awaiting",
      label: `awaiting a verdict ${countWords(input.awaiting, complete)}`,
      tone:
        input.awaiting !== null && input.awaiting > 0 ? "attention" : "default",
      title:
        "executed live finishes with no label and no cleared T+24 h re-check",
      "data-testid": "overlord-ledger-badge-awaiting",
    },
    {
      key: "finishes",
      label: `executed finishes ${countWords(input.executedFinishes, complete)}`,
      tone: "muted",
      "data-testid": "overlord-ledger-badge-finishes",
    },
    {
      key: "escalations",
      label: `escalations ${countWords(input.escalationCount, complete)}`,
      tone: "muted",
      "data-testid": "overlord-ledger-badge-escalations",
    },
    {
      key: "unlabelled",
      label: `unlabelled escalations ${countWords(input.unlabelledEscalations, complete)}`,
      tone: "muted",
      "data-testid": "overlord-ledger-badge-unlabelled",
    },
    {
      key: "ledger",
      label: `ledger ${countWords(input.ledgerTotal)}${ledgerStale ? ", stale" : ""}`,
      tone: input.ledger.failed ? "waiting" : "muted",
      title: ledgerStale
        ? "chains matching the ledger's filters at the last good read: the latest read failed"
        : "chains matching the ledger's filters",
      "data-testid": "overlord-ledger-badge-ledger",
    },
    {
      key: "stop-short",
      label: `stop-short document ${readWord(input.stopShort)}`,
      tone: input.stopShort.failed ? "waiting" : "muted",
      "data-testid": "overlord-ledger-badge-stop-short",
    },
  ];
}

/**
 * The reads other than the full ledger that failed, named, with their
 * failures and what each then shows: a read that never answered shows no
 * number (a dash, or UNKNOWN), while one that failed over a last good answer
 * keeps showing that answer, marked stale. Saying "a dash" of a stale number
 * would misdescribe what is on screen.
 */
function otherFailures(input: LedgerHealthInput): string[] {
  const named: [string, ReadState, string][] = [
    ["the ledger page", input.ledger, "its total is a dash, not a zero"],
    ["the stop-short-rate document", input.stopShort, "its state is UNKNOWN"],
  ];
  return named
    .filter(([, r]) => r.failed)
    .map(([name, r, unread]) => {
      const why = r.failure ?? "no reason given";
      return r.loaded
        ? `${name} could not be refreshed (${why}), so it shows its last good read, marked stale`
        : `${name} could not be read (${why}), so ${unread}`;
    });
}

/**
 * The strip, derived from the three reads already on the page. Red while an
 * executed finish awaits the operator's verdict: only the operator clears it
 * (R3). Amber while any read is unknown, stale or incomplete. Green otherwise.
 * Unlabelled escalations are a real ask that blocks nothing, so they stay
 * calm and are said in words.
 */
export function deriveLedgerHealth(input: LedgerHealthInput): LedgerHealth {
  const badges = ledgerBadges(input);
  const others = otherFailures(input);
  const also = others.length > 0 ? ` Also, ${others.join("; ")}.` : "";
  const { chains } = input;
  const complete = input.chainGaps.length === 0;

  if (readIsUnknown(chains.loaded, chains.failed)) {
    return {
      level: "amber",
      headline: "Finishes awaiting a verdict are unknown",
      detail: `The ledger could not be read (${chains.failure ?? "no reason given"}), so its counts are a dash, not a zero.${also}`,
      badges,
    };
  }
  if (!chains.loaded || input.awaiting === null) {
    return {
      level: "amber",
      headline: "Reading the ledger…",
      detail:
        "Nothing has answered yet, so the counts are a dash rather than a zero.",
      badges,
    };
  }
  const n = input.awaiting;
  if (n > 0) {
    const atLeast = complete ? "" : "at least ";
    return {
      level: "red",
      headline: `${atLeast}${n} executed finish${n === 1 ? "" : "es"} await${n === 1 ? "s" : ""} your verdict`,
      detail: chains.failed
        ? `${staleDetail("Label each one below.")}${also}`
        : `Phase 0's clause 2 cannot pass while any remain. Label each one below.${also}`,
      badges,
    };
  }
  if (chains.failed) {
    return {
      level: "amber",
      headline: "No executed finish awaited a verdict at the last good read",
      detail: `${staleDetail("")}${also}`,
      badges,
    };
  }
  if (!complete) {
    return {
      level: "amber",
      headline: "No executed finish awaits a verdict among those read",
      detail: `The ledger read is incomplete (${input.chainGaps.join("; ")}), so some may still await a verdict.${also}`,
      badges,
    };
  }
  if (others.length > 0) {
    return {
      level: "amber",
      headline: "No executed finish awaits a verdict",
      detail: `But ${others.join("; ")}.`,
      badges,
    };
  }
  const open = input.unlabelledEscalations;
  // A finish a passed re-check cleared awaits nothing but carries no verdict,
  // so the headline counts those rather than claiming every finish carries one.
  const cleared = input.clearedFinishes ?? 0;
  return {
    level: "green",
    headline: `No executed finish awaits a verdict${cleared > 0 ? ` (${cleared} cleared by a passed T+24 h re-check)` : ""}`,
    detail:
      open !== null && open > 0
        ? `${countWords(open, complete)} escalation${open === 1 ? "" : "s"} in the queue below still carr${open === 1 ? "ies" : "y"} no label.`
        : "",
    badges,
  };
}
