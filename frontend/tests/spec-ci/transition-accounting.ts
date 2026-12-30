/**
 * How Spec CI counts transitions, and the run verdict that reads the count.
 *
 * `executed` means ATTEMPTED: the harness did not skip the transition. Until
 * plan 2026-12-01-spec-ci-counts-a-failing-transition-as-not-executed-so-its-behavioural-checks-are-green-while-they-fail
 * it meant "did not throw". A transition nearly always fails by throwing (its
 * target is missing, or its `waitAfter` times out), so a failing transition
 * left the denominator of its own pass rate, and a spec whose every transition
 * threw read 1.0. On 2026-12-30 all 15 transitions on main failed that way in a
 * run that reported `transitionPassRate: 1` and passed.
 */

/** What the page reports for one transition, before it is judged. */
export interface TransitionOutcome {
  id: string;
  effect: string | null;
  /** Why the harness did not run it, or null when it did. */
  skipped: "destructive" | "write" | null;
  /** The message it threw, or null. */
  thrown: string | null;
  /** The `activateStates` that were not active afterwards. */
  missingActivate: string[];
  durationMs: number;
}

/** One transition, as spec-ci-report.json records it. */
export interface TransitionResult {
  id: string;
  effect: string | null;
  /** True when the harness attempted it, whether or not it threw. */
  executed: boolean;
  passed: boolean;
  /** True when it was attempted and threw. */
  threw: boolean;
  durationMs: number;
  error: string | null;
}

export interface FailedTransition {
  specId: string;
  id: string;
  error: string;
}

/** The run-level count: `attempted === passed + failed.length`. */
export interface TransitionSummary {
  attempted: number;
  passed: number;
  failed: FailedTransition[];
}

export function recordTransition(outcome: TransitionOutcome): TransitionResult {
  const { id, effect, skipped, thrown, missingActivate, durationMs } = outcome;
  if (skipped !== null) {
    return {
      id,
      effect,
      executed: false,
      passed: false,
      threw: false,
      durationMs,
      error: `skipped: ${skipped}`,
    };
  }
  return {
    id,
    effect,
    executed: true,
    passed: thrown === null && missingActivate.length === 0,
    threw: thrown !== null,
    durationMs,
    error:
      thrown ??
      (missingActivate.length > 0
        ? `missing: ${missingActivate.join(",")}`
        : null),
  };
}

function passRate(transitions: TransitionResult[]): number {
  if (transitions.length === 0) return 1.0; // Nothing was attempted.
  return transitions.filter((t) => t.passed).length / transitions.length;
}

/** Passed over attempted; 1.0 only when nothing was attempted. */
export function transitionPassRate(transitions: TransitionResult[]): number {
  return passRate(transitions.filter((t) => t.executed));
}

/**
 * The rate the gate used before attempted transitions were counted: a thrown
 * transition leaves the denominator. It exists only until Phase 3 of the plan
 * named above gates on `summary.transitions.failed` instead.
 */
export function legacyTransitionPassRate(
  transitions: TransitionResult[]
): number {
  return passRate(transitions.filter((t) => t.executed && !t.threw));
}

export function summarizeTransitions(
  specs: Array<{ specId: string; transitions: TransitionResult[] }>
): TransitionSummary {
  const summary: TransitionSummary = { attempted: 0, passed: 0, failed: [] };
  for (const { specId, transitions } of specs) {
    for (const t of transitions) {
      if (!t.executed) continue;
      summary.attempted++;
      if (t.passed) summary.passed++;
      else {
        summary.failed.push({
          specId,
          id: t.id,
          error: t.error ?? "(no reason recorded)",
        });
      }
    }
  }
  return summary;
}

const MAX_ERROR_CHARS = 300;

/** One line, bounded, for a table cell or a workflow command. */
function oneLine(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > MAX_ERROR_CHARS
    ? `${flat.slice(0, MAX_ERROR_CHARS - 1)}…`
    : flat;
}

/** The step-summary section for the run's transitions, as markdown. */
export function transitionsMarkdown(summary: TransitionSummary): string {
  const { attempted, passed, failed } = summary;
  const lines = [
    "## Spec CI transitions",
    "",
    `${passed} of ${attempted} attempted transitions passed.`,
    "",
  ];
  if (failed.length > 0) {
    lines.push("| Spec | Transition | Error |", "| --- | --- | --- |");
    for (const f of failed) {
      const error = oneLine(f.error)
        .replace(/\\/g, "\\\\")
        .replace(/\|/g, "\\|")
        .replace(/</g, "&lt;");
      lines.push(`| ${f.specId} | ${f.id} | ${error} |`);
    }
    lines.push("");
  }
  return `${lines.join("\n")}\n`;
}

/**
 * The GitHub workflow command that puts the failures on the run page; null when
 * there are none. The message is data, so `%` and line breaks are escaped.
 */
export function failedTransitionsWarning(
  summary: TransitionSummary
): string | null {
  const { attempted, failed } = summary;
  if (failed.length === 0) return null;
  const names = failed.map((f) => `${f.specId}/${f.id}`).join(", ");
  const message =
    `${failed.length} of ${attempted} attempted transitions failed: ${names}`
      .replace(/%/g, "%25")
      .replace(/\r/g, "%0D")
      .replace(/\n/g, "%0A");
  return `::warning title=Spec CI transitions failed::${message}\n`;
}

/** The parts of the report the run verdict reads. */
export interface GateInput {
  summary: {
    error: number;
    minMatchRate: number;
    legacyTransitionPassRate: number;
    consoleErrors: { total: number };
    serverErrors: { total: number };
    apiAssertionPassRate: number;
  };
  /** Always present in a run's own report; absent, the verdict is a fail. */
  crawl?: { gatingFindings: number };
}

/**
 * The run verdict: `report.passed` and the exit code. run-spec-ci.ts explains
 * each clause where it returns the exit code.
 *
 * Transitions still gate on the legacy rate, so a run whose transitions throw
 * stays green while the failures it now lists are triaged. Phase 3 of the plan
 * named at the top of this file replaces that clause with
 * `summary.transitions.failed.length === 0` and deletes the legacy rate.
 */
export function gateVerdict(
  report: GateInput,
  run: { attributionOk: boolean; rendererStable: boolean }
): boolean {
  const { summary, crawl } = report;
  return (
    summary.error === 0 &&
    summary.minMatchRate >= 0.8 &&
    summary.legacyTransitionPassRate >= 0.999 &&
    summary.consoleErrors.total === 0 &&
    summary.serverErrors.total === 0 &&
    summary.apiAssertionPassRate >= 0.999 &&
    crawl?.gatingFindings === 0 &&
    run.rendererStable &&
    run.attributionOk
  );
}
