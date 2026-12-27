/**
 * Coord's `correctness` block as project state serves it once it reads the
 * verification-metrics door (coord `project_state.rs`, plan
 * `2026-12-09-project-state-reports-the-verification-door-absent-while-it-answers`),
 * with the numbers that plan was vetted on: 179 of 1,273 checked over 84 days
 * and 151 of 173 held; 2 of 600 over 28 days with 1 of 2 held.
 */

export interface WindowFigures {
  days: number;
  population: number;
  verified: number;
  survived: number;
  refuted: number;
  rate?: number | null;
  ci?: readonly [number, number] | null;
  reason?: string | null;
  /** Refuted checks that were requested or rechecked, not drawn at random. */
  otherRefuted?: number;
}

/** One window of the door's answer. */
export function correctnessWindow(f: WindowFigures) {
  const n = f.survived + f.refuted;
  return {
    window: {
      days: f.days,
      from: "2026-09-16T17:27:00Z",
      to: "2026-12-09T17:27:00Z",
    },
    generated_at: "2026-12-09T17:27:00Z",
    population: f.population,
    trust_calibration: {
      value: n === 0 ? null : (f.rate ?? f.survived / n),
      ci95_low: n === 0 ? null : (f.ci?.[0] ?? 0),
      ci95_high: n === 0 ? null : (f.ci?.[1] ?? 1),
      survived: f.survived,
      refuted: f.refuted,
      n,
      population: f.population,
      method: "wilson+fpc",
      reason: n === 0 ? (f.reason ?? "no verdicts in window") : null,
      non_random: { survived: 0, refuted: f.otherRefuted ?? 0 },
    },
    independent_verification_coverage: {
      value: f.population === 0 ? null : f.verified / f.population,
      verified_disjoint: f.verified,
      population: f.population,
      reason: f.population === 0 ? "no shipped units in window" : null,
    },
  };
}

export const VETTED_84: WindowFigures = {
  days: 84,
  population: 1273,
  verified: 179,
  survived: 151,
  refuted: 22,
  rate: 0.873,
  ci: [0.82, 0.912],
};

export const VETTED_28: WindowFigures = {
  days: 28,
  population: 600,
  verified: 2,
  survived: 1,
  refuted: 1,
  rate: 0.5,
  ci: [0.095, 0.905],
};

/** A `read` block; pass figures to replace a window's. */
export function readCorrectness(
  over: {
    d28?: Partial<WindowFigures>;
    d84?: Partial<WindowFigures>;
    newest?: string | null;
  } = {}
) {
  return {
    state: "read",
    reason: null,
    inputs: {
      windows: {
        "28d": correctnessWindow({ ...VETTED_28, ...over.d28 }),
        "84d": correctnessWindow({ ...VETTED_84, ...over.d84 }),
      },
      series_28d: [],
      newest_verdict_at:
        over.newest === undefined ? "2026-12-08T09:00:00Z" : over.newest,
    },
  };
}
