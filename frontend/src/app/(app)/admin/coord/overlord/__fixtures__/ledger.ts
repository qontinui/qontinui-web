/**
 * Wire-shaped fixtures for coord's `GET /coord/overlord/interventions` page
 * (plan
 * `2026-10-01-overlord-session-supervisor-classifies-stops-and-absorbs-avoidable-escalations`
 * Phase 5), shared by the derivation tests and the page test. Every builder
 * returns what coord serves, so the tests run it through `readLedgerPage`.
 */

/** One `coord.overlord_interventions` row as coord serves it. */
export type WireRow = Record<string, unknown> & {
  id: string;
  intervention_id: string;
};

let seq = 0;

/** A fresh uuid-shaped id; `prefix` (hex) makes a fixture's ids readable in failures. */
export function fixtureId(prefix = "f"): string {
  seq += 1;
  const tail = seq.toString(16).padStart(12, "0");
  return `${prefix.padEnd(8, "0").slice(0, 8)}-0000-4000-8000-${tail}`;
}

/** A row with every key coord serves; the defaults are an executed live finish. */
export function wireRow(over: Partial<WireRow> = {}): WireRow {
  const interventionId =
    typeof over.intervention_id === "string"
      ? over.intervention_id
      : fixtureId("a");
  return {
    id: fixtureId("b"),
    intervention_id: interventionId,
    supersedes: null,
    session_id: "5e551011-0000-4000-8000-000000000001",
    claude_code_session_id: "c1a0de00-0000-4000-8000-000000000001",
    observed_at: "2026-12-01T10:00:00Z",
    recorded_at: "2026-12-01T10:00:01Z",
    stop_class: "E",
    strike: 0,
    catalog_hits: [],
    evidence: { executed: true },
    inputs_unreadable: [],
    verb: "finish+close",
    mode: "live",
    message_id: null,
    question_id: null,
    touch_key: null,
    outcome: null,
    operator_label: null,
    label_kind: null,
    label_source: null,
    recorded_by_user_id: null,
    recorded_by_agent_id: null,
    executed: true,
    mapped_class: null,
    mapped_operator_label: null,
    legacy_class: false,
    brief_version: "v7",
    judge_model: null,
    ...over,
  };
}

/**
 * A successor on the same chain: it supersedes `prev` and inherits what a
 * successor that sends nothing inherits (verb, mode, class, evidence and the
 * label), then applies `over`.
 */
export function successor(prev: WireRow, over: Partial<WireRow> = {}): WireRow {
  return {
    ...prev,
    id: fixtureId("b"),
    supersedes: prev.id,
    observed_at: prev.observed_at,
    recorded_at: "2026-12-02T09:00:00Z",
    ...over,
    intervention_id: prev.intervention_id,
  };
}

/** The operator a page label is recorded under. */
export const OPERATOR_USER_ID = "0b5e1a7e-0000-4000-8000-000000000001";

/** A class label the operator wrote on the page, as coord stores it. */
export function labelRow(
  prev: WireRow,
  label: "A" | "B" | "E",
  over: Partial<WireRow> = {}
): WireRow {
  return successor(prev, {
    operator_label: label,
    label_kind: "class",
    label_source: "operator_page",
    recorded_by_user_id: OPERATOR_USER_ID,
    mapped_operator_label: label,
    ...over,
  });
}

/**
 * A pre-revision-2 class label on a legacy chain, as the web migration left
 * it: `label_kind: "class"` with the old letter, and coord's mapping beside it
 * (C is B, F is A, D is UNKNOWN).
 */
export function legacyLabelRow(
  prev: WireRow,
  letter: "C" | "D" | "F",
  over: Partial<WireRow> = {}
): WireRow {
  const mapped = { C: "B", D: null, F: "A" }[letter];
  return successor(prev, {
    operator_label: letter,
    label_kind: "class",
    label_source: "operator_page",
    recorded_by_user_id: OPERATOR_USER_ID,
    legacy_class: true,
    mapped_operator_label: mapped,
    ...over,
  });
}

/**
 * A false-finish label, as coord stores it: bare, or naming the class the
 * session should have had (`label`, A or B).
 */
export function falseFinishRow(
  prev: WireRow,
  note?: string,
  over: Partial<WireRow> = {},
  label: "A" | "B" | null = null
): WireRow {
  const evidence = {
    ...(prev.evidence as Record<string, unknown>),
    ...(note ? { label_note: note } : {}),
  };
  return successor(prev, {
    operator_label: label,
    label_kind: "false_finish",
    label_source: "operator_page",
    recorded_by_user_id: OPERATOR_USER_ID,
    mapped_operator_label: label,
    evidence,
    ...over,
  });
}

/**
 * A re-check on the same chain, as the retired re-check gates wrote it: verb
 * `leave`, the chain's class kept (so it inherits the chain's label), the
 * previous row's `executed` kept (coord serves `rec.executed.or(prev.executed)`),
 * and the results in `evidence.recheck`.
 */
export function recheckRow(
  prev: WireRow,
  recheck: unknown,
  over: Partial<WireRow> = {}
): WireRow {
  return successor(prev, {
    verb: "leave",
    evidence: { recheck },
    ...over,
  });
}

/**
 * A re-judgment on the same chain that changes its class: coord writes no
 * label columns on it (`inherited_label`), so it reads unlabelled whatever
 * the chain carried before. It keeps the previous row's `executed`, as coord
 * serves it (`rec.executed.or(prev.executed)`).
 */
export function rejudgmentRow(
  prev: WireRow,
  over: Partial<WireRow> & { stop_class: string; verb: string }
): WireRow {
  return successor(prev, {
    evidence: {},
    operator_label: null,
    label_kind: null,
    label_source: null,
    recorded_by_user_id: null,
    recorded_by_agent_id: null,
    mapped_operator_label: null,
    ...over,
  });
}

/** One chain as coord serves it: the newest row flattened, plus its history. */
export function wireEntry(rows: WireRow[]): Record<string, unknown> {
  const newest = rows[rows.length - 1];
  if (!newest) throw new Error("a chain has at least one row");
  return {
    ...newest,
    history: rows,
    history_len: rows.length,
    history_truncated: false,
  };
}

/** coord's page around some chains. */
export function wirePage(
  chains: Record<string, unknown>[],
  over: {
    total_matching?: number;
    truncated?: boolean;
    limit?: number;
    offset?: number;
  } = {}
): Record<string, unknown> {
  return {
    ok: true,
    interventions: chains,
    total_matching: over.total_matching ?? chains.length,
    truncated: over.truncated ?? false,
    limit: over.limit ?? 50,
    offset: over.offset ?? 0,
  };
}

/** An escalation citing `reservingClause` (`undefined` cites nothing). */
export function escalationRow(
  reservingClause: unknown,
  over: Partial<WireRow> = {}
): WireRow {
  return wireRow({
    stop_class: "B",
    verb: "escalate",
    executed: null,
    evidence:
      reservingClause === undefined
        ? {}
        : { reserving_clause: reservingClause },
    ...over,
  });
}

/** The served `success_metric/stop-short-rate` document, as coord serves it today. */
export const STOP_SHORT_MANUAL_DOC = {
  kind: "success_metric",
  name: "stop-short-rate",
  current_version: 3,
  body: [
    "---",
    "metric: operator_touch_stop_short_rate",
    "source_query: >-",
    "  manual: an agent session computes it by hand from the operator",
    "  touches marked stop_short over the trailing seven days",
    "baseline: null",
    "baseline_as_of: 2026-09-27",
    "target: 0",
    "direction: decrease",
    "unit: share of operator touches",
    "---",
    "",
    "# Stop-short rate",
    "",
    "The share of operator touches that were a session stopping short.",
    "",
  ].join("\n"),
};

/** A measure coord could run, with a declared baseline. */
export const STOP_SHORT_NAMED_DOC = {
  kind: "success_metric",
  name: "stop-short-rate",
  current_version: 4,
  body: [
    "---",
    "metric: operator_touch_stop_short_rate",
    "source_query: named:operator_touch_stop_short_rate",
    "baseline: 0.42",
    "baseline_as_of: 2026-10-01",
    "---",
    "",
    "# Stop-short rate",
    "",
  ].join("\n"),
};
