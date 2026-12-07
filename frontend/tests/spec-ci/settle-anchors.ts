/**
 * What run-spec-ci.ts waits for before it scores a page, and for how long.
 *
 * The matcher scores a spec from ONE registry snapshot: `full_match` needs
 * every state's assertion criteria present in it at once. Until plan
 * 2026-12-05-spec-ci-default-settle-until-present, only the 10 specs that
 * declared `metadata.settleUntilPresent` waited for content. The other 60 were
 * scored after a fixed settle (2.5 s after `domcontentloaded`, widened by
 * `metadata.extraSettleMs` on 15 of them) and the spec-ci hook wait, which
 * waits for the hook rather than the content. On a loaded runner the
 * matcher found `no_candidates` for elements the same code rendered on a
 * re-run (dossier `spec-ci-reads-page-before-ready`: Spec CI run 47429806772
 * failed specs on attempt 1 that its attempt 2 scored full on the same commit,
 * and no spec that failed in it or in 47432065922 declared anchors). Whether a
 * given miss was a late render or a page that landed elsewhere, no signal could
 * tell; the settle records below are that signal.
 *
 * So every spec now waits for its own anchors: the target criteria of every
 * assertion the matcher will score (`enabled: false` included, because the
 * schema adapter maps every assertion), plus any explicit
 * `metadata.settleUntilPresent` list, de-duplicated. A healthy page renders
 * all of them at once, so waiting for that set is waiting for "the matcher
 * would score this page full", and nothing stricter.
 *
 * The rules for how long:
 * - A wait gets MAX_SETTLE_POLL_MS and returns as soon as every anchor is
 *   present. A wait that SEES them all is never charged to the run budget, so
 *   a healthy run pays only the time its pages needed.
 * - A wait that times out is charged its bound. Once the charged total reaches
 *   MAX_TOTAL_SETTLE_TIMEOUT_MS, a spec without explicit anchors gets bound 0:
 *   exactly one read and no polling, so it is scored when it would have been
 *   before this module.
 * - A spec WITH explicit `settleUntilPresent` anchors keeps a floor instead:
 *   once the budget is spent, it waits for its explicit anchors alone, under
 *   the full bound, which is the wait it had before this module whenever the
 *   hook wait returned `present`. (Before this module that wait also ran after
 *   a hook wait that did not, giving a late hook up to 15 s; now such a wait is
 *   skipped, by the next rule.)
 *   Without the floor, a loaded run whose earlier pages time out would score
 *   the 10 specs that declared anchors (dashboard's async project grid among
 *   them) after one read, the flake those anchors were added to stop.
 *   Regressed pages therefore add at most the budget plus one bound to a run,
 *   plus, per attempt of an explicit-anchor spec, the bound it already had.
 * - When the spec-ci hook wait (hook-wait.ts) did not return `present`, the
 *   settle is skipped and recorded `skipped_no_hook`, not charged. That covers
 *   both of its other outcomes. On `timeout` the hook was not seen within the
 *   hook wait's whole bound: it was absent, or the renderer crashed during the
 *   wait (a crash does not reject the wait, it ends as `timeout`). A read
 *   without the hook fails, so the executor reds the spec as "not exposed"; a hook later than that bound loses the up-to-15 s
 *   grace an explicit-anchor spec had before this module (the floor rule
 *   above), which the plan's soak is to revisit. On `error` the
 *   wait itself rejected (a closed page, for example):
 *   the hook may be there, but a settle read on that page is no likelier to
 *   succeed, so the spec is scored after the fixed settle alone.
 * - A read that fails during a wait counts as "not seen yet" and polling goes
 *   on; a wait whose last read failed records its missing anchors as
 *   UNREADABLE_REGISTRY rather than naming every anchor. A sleep that rejects
 *   (the page closed) ends the wait as a timeout. Every path returns a record,
 *   so the run's counters always agree with its records.
 *
 * A known budget hazard, accepted with the plan's rules rather than designed
 * out: the gate passes a spec at minMatchRate >= 0.8, but the settle waits for
 * EVERY state. A spec that legitimately sits at `partial_match` (a state that
 * renders only sometimes) times out on every attempt, its structural retry
 * included, so two such specs spend the budget and every later spec in the run
 * without explicit anchors gets one read. None exists today (70/70 full_match on main); the run-end
 * workflow warning is what makes one visible, and the plan's soak is where
 * the rule would be revisited.
 *
 * The wait never decides a verdict. On timeout the matcher snapshots anyway,
 * and a genuinely missing element still reds the spec as `no_candidates`. A
 * timeout in a run that ends green is still a defect signal (a page the matcher
 * scored without waiting for it), so run-spec-ci.ts raises a workflow warning
 * whenever the run charged the budget.
 */
import type { HookWaitOutcome } from "./hook-wait";

/** Bound for one settle wait. */
export const MAX_SETTLE_POLL_MS = 15_000;
/** Run budget for settle waits that time out. */
export const MAX_TOTAL_SETTLE_TIMEOUT_MS = 60_000;
/** How many missing anchors a timeout line or record names before "+N more". */
export const MAX_MISSING_NAMED = 5;

/** An element criterion, the shape of an assertion's `target.criteria`. */
export type SettleCriterion = Record<string, unknown>;

export interface SettleAnchors {
  /** The anchors to wait for: derived first, then explicit-only ones. */
  criteria: SettleCriterion[];
  /**
   * The distinct anchors the explicit `metadata.settleUntilPresent` list
   * declares, in list order, whether or not the assertions derive them too.
   * They are also the floor's anchors once the budget is spent.
   */
  explicit: SettleCriterion[];
}

export type SettleOutcome = "seen" | "timeout" | "skipped_no_hook";

/** One settle wait, as spec-ci-report.json records it per spec attempt. */
export interface SettleRecord {
  /** 0 for the first evaluation, 1.. for structural retries. */
  attempt: number;
  /**
   * How many anchors the wait covered: derived ∪ explicit, or the explicit
   * list alone under the floor (see runSettleWait).
   */
  anchors: number;
  /** How many distinct anchors the spec's explicit list declares. */
  explicitAnchors: number;
  /**
   * True when the run budget was spent and the explicit-anchor floor ran this
   * wait over the explicit list alone; false for every other wait.
   */
  explicitOnly: boolean;
  outcome: SettleOutcome;
  /** Time spent waiting; 0 when skipped or when there were no anchors. */
  waitedMs: number;
  /**
   * The bound in effect for the wait: settleWaitBoundMs, so 0 once the budget
   * is spent, except under the explicit-anchor floor, which keeps the full
   * bound. A skipped wait had one but did not use it.
   */
  boundMs: number;
  /** Anchors still missing at the end, capped; empty unless timed out. */
  missing: string[];
  /** Pathname of the page the wait ended on; null when unreadable. */
  landedPath: string | null;
}

/** The run's settle bound state plus the counters its summary line reports. */
export interface SettleWaitState {
  /** Total bound charged by waits that timed out. */
  budgetSpentMs: number;
  waits: number;
  seen: number;
  timedOut: number;
  skippedNoHook: number;
  /** Total time spent in settle waits, seen or timed out. */
  waitedMs: number;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** JSON with object keys sorted, so key order does not split identical criteria. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isObject(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/**
 * The anchors a spec's settle wait covers: every state's
 * `assertions[].target.criteria`, then each `metadata.settleUntilPresent`
 * entry not already among them. Non-object criteria are skipped.
 */
export function deriveSettleCriteria(doc: unknown): SettleAnchors {
  const criteria: SettleCriterion[] = [];
  const seenKeys = new Set<string>();
  const add = (criterion: SettleCriterion, key: string): void => {
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    criteria.push(criterion);
  };

  const states = isObject(doc) && Array.isArray(doc.states) ? doc.states : [];
  for (const state of states) {
    if (!isObject(state) || !Array.isArray(state.assertions)) continue;
    for (const assertion of state.assertions) {
      if (!isObject(assertion) || !isObject(assertion.target)) continue;
      const criterion = assertion.target.criteria;
      if (isObject(criterion)) add(criterion, canonicalJson(criterion));
    }
  }

  const metadata = isObject(doc) ? doc.metadata : undefined;
  const declared =
    isObject(metadata) && Array.isArray(metadata.settleUntilPresent)
      ? metadata.settleUntilPresent
      : [];
  const explicit: SettleCriterion[] = [];
  const explicitKeys = new Set<string>();
  for (const criterion of declared) {
    if (!isObject(criterion)) continue;
    const key = canonicalJson(criterion);
    if (!explicitKeys.has(key)) {
      explicitKeys.add(key);
      explicit.push(criterion);
    }
    add(criterion, key);
  }

  return { criteria, explicit };
}

const DESCRIBED_KEYS = [
  "id",
  "role",
  "text",
  "textContains",
  "text_contains",
] as const;
const MAX_DESCRIBED_VALUE_CHARS = 40;

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** A short, log-safe name for one anchor: its id, role and text, if any. */
export function describeCriterion(criterion: SettleCriterion): string {
  const parts: string[] = [];
  for (const key of DESCRIBED_KEYS) {
    const value = criterion[key];
    if (typeof value !== "string" || value === "") continue;
    parts.push(
      key === "id" || key === "role"
        ? `${key}=${value}`
        : `${key}=${JSON.stringify(clip(value, MAX_DESCRIBED_VALUE_CHARS))}`
    );
  }
  if (parts.length > 0) return parts.join(" ");
  return clip(canonicalJson(criterion), 2 * MAX_DESCRIBED_VALUE_CHARS);
}

/** The first MAX_MISSING_NAMED names, then "+N more" for the rest. */
export function capMissing(names: string[]): string[] {
  if (names.length <= MAX_MISSING_NAMED) return [...names];
  return [
    ...names.slice(0, MAX_MISSING_NAMED),
    `+${names.length - MAX_MISSING_NAMED} more`,
  ];
}

/** Whether the settle is skipped after a hook wait that ended in `outcome`. */
export function settleSkippedForHook(outcome: HookWaitOutcome): boolean {
  return outcome !== "present";
}

export function initialSettleWaitState(): SettleWaitState {
  return {
    budgetSpentMs: 0,
    waits: 0,
    seen: 0,
    timedOut: 0,
    skippedNoHook: 0,
    waitedMs: 0,
  };
}

/** The bound the next wait gets: 0 (one read, no polling) once the budget is spent. */
export function settleWaitBoundMs(state: SettleWaitState): number {
  return state.budgetSpentMs >= MAX_TOTAL_SETTLE_TIMEOUT_MS
    ? 0
    : MAX_SETTLE_POLL_MS;
}

/**
 * The state after a wait ended in `outcome` after `waitedMs`. `boundMs` is the
 * bound in effect for it, passed for every outcome; only a timeout is charged.
 */
export function recordSettleWait(
  state: SettleWaitState,
  outcome: SettleOutcome,
  boundMs: number,
  waitedMs: number
): SettleWaitState {
  const next: SettleWaitState = {
    ...state,
    waits: state.waits + 1,
    waitedMs: state.waitedMs + Math.max(0, waitedMs),
  };
  switch (outcome) {
    case "seen":
      return { ...next, seen: state.seen + 1 };
    case "timeout":
      return {
        ...next,
        timedOut: state.timedOut + 1,
        budgetSpentMs: state.budgetSpentMs + boundMs,
      };
    case "skipped_no_hook":
      return { ...next, skippedNoHook: state.skippedNoHook + 1 };
  }
}

/** Named as a timed-out wait's `missing` when its last read failed. */
export const UNREADABLE_REGISTRY = "(registry unreadable)";

/** What a settle wait reads and waits with: the page, or a test's fake. */
export interface SettleWaitIo {
  /**
   * Indices of the `criteria` the page's registry does not match yet; null
   * when the read failed (no hook, a throwing registry, a navigation in
   * flight).
   */
  readMissing(criteria: SettleCriterion[]): Promise<number[] | null>;
  /** Waits `ms`; rejects when the page is gone. */
  sleep(ms: number): Promise<void>;
  /** The clock, in ms. */
  now(): number;
  /** Pathname of the page the wait ended on; null when unreadable. */
  landedPath(): string | null;
}

export interface SettleWaitResult {
  /** The wait's record, without the attempt index main() stamps. */
  record: Omit<SettleRecord, "attempt">;
  /** The run's state after this wait. */
  state: SettleWaitState;
  /** Anchors missing at the end, before capping: 0 unless it timed out. */
  missingCount: number;
}

/**
 * One settle wait, under the bound settleWaitBoundMs gives `state`, or under
 * the explicit-anchor floor once that bound is 0 (the spec's explicit anchors
 * alone, under MAX_SETTLE_POLL_MS; see the module comment). Skipped, without a
 * read, after a hook wait that did not return `present`; seen at once when
 * there are no anchors. Otherwise it reads, and polls every
 * `pollIntervalMs` until every anchor is present or the bound elapses, so bound
 * 0 makes exactly one read and a wait overruns its bound by at most one read.
 * That bounds a count, not a time: on the page a read is a `page.evaluate`
 * with no timeout of its own (the matcher's evaluate has the same exposure).
 * See the module comment for failed reads and a page that closes.
 */
export async function runSettleWait(
  anchors: SettleAnchors,
  hookOutcome: HookWaitOutcome,
  state: SettleWaitState,
  io: SettleWaitIo,
  pollIntervalMs: number
): Promise<SettleWaitResult> {
  const budgetBoundMs = settleWaitBoundMs(state);
  const skipped = settleSkippedForHook(hookOutcome);
  const floor = !skipped && budgetBoundMs === 0 && anchors.explicit.length > 0;
  const criteria = floor ? anchors.explicit : anchors.criteria;
  const boundMs = floor ? MAX_SETTLE_POLL_MS : budgetBoundMs;
  const finish = (
    outcome: SettleOutcome,
    waitedMs: number,
    missing: string[],
    missingCount: number
  ): SettleWaitResult => ({
    record: {
      anchors: criteria.length,
      explicitAnchors: anchors.explicit.length,
      explicitOnly: floor,
      outcome,
      waitedMs,
      boundMs,
      missing,
      landedPath: io.landedPath(),
    },
    state: recordSettleWait(state, outcome, boundMs, waitedMs),
    missingCount,
  });

  if (skipped) return finish("skipped_no_hook", 0, [], 0);
  if (criteria.length === 0) return finish("seen", 0, [], 0);

  const read = async (): Promise<number[] | null> => {
    try {
      return await io.readMissing(criteria);
    } catch {
      return null;
    }
  };
  const started = io.now();
  const deadline = started + boundMs;
  let missing = await read();
  while (missing === null || missing.length > 0) {
    const remainingMs = deadline - io.now();
    if (remainingMs <= 0) break;
    try {
      await io.sleep(Math.min(pollIntervalMs, remainingMs));
    } catch {
      break;
    }
    missing = await read();
  }
  const waitedMs = Math.max(0, io.now() - started);

  if (missing === null) {
    return finish("timeout", waitedMs, [UNREADABLE_REGISTRY], criteria.length);
  }
  if (missing.length === 0) return finish("seen", waitedMs, [], 0);
  const names = missing.flatMap((i) => {
    const criterion = criteria[i];
    return criterion === undefined ? [] : [describeCriterion(criterion)];
  });
  return finish("timeout", waitedMs, capMissing(names), missing.length);
}

/** One spec's settle records and attempt-0 outcome, across its attempts. */
export interface SettleAttempts<O> {
  settle: SettleRecord[];
  /** Attempt 0's outcome; null until attempt 0 has been folded in. */
  firstAttemptOutcome: O | null;
}

export function initialSettleAttempts<O>(): SettleAttempts<O> {
  return { settle: [], firstAttemptOutcome: null };
}

/**
 * Fold one evaluation of a spec into its attempts. An evaluation records its
 * own settle wait as attempt 0 (it does not know its attempt), so its records
 * are re-stamped `attempt` here; an evaluation that failed before the settle
 * has none. Attempt 0's outcome is kept, because a structural retry replaces
 * the spec's `matchOutcome` with the last attempt's and would hide the miss.
 */
export function foldSettleAttempt<O>(
  acc: SettleAttempts<O>,
  attempt: number,
  records: readonly SettleRecord[],
  outcome: O
): SettleAttempts<O> {
  return {
    settle: [...acc.settle, ...records.map((r) => ({ ...r, attempt }))],
    firstAttemptOutcome: attempt === 0 ? outcome : acc.firstAttemptOutcome,
  };
}
