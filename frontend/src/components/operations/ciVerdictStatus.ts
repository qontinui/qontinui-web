/**
 * ciVerdictStatus — main's CI verdict (coord's `main_verdict`), as a status.
 *
 * The contract: a surface that names main's verdict takes its COLOUR and its
 * `✕` from {@link CI_VERDICT_ATTENTION_BY_VERDICT} through
 * {@link CI_VERDICT_PALETTE} (style guide §4.2), never from the verdict's
 * name, so a red main and a red deploy are painted alike and red ⇔ `✕`
 * (§4.1) holds by construction. It takes its WORDS from
 * {@link MAIN_VERDICT_WORDING}, the one wording table the `CiRepoStrip` badge
 * and the CI dashboard's verdict cell share, so a verdict reads the same on
 * both surfaces.
 *
 * Pure and import-light (a `*Status.ts` module): the attention table is
 * audited against its palette by `paletteDisagreements` through
 * `CONSOLE_PALETTES`.
 */

import type { AttentionMap } from "@/components/console/attention";
import type { RowStatus, StatusPalette } from "@/components/console/statusRow";
import {
  AUTHOR_RED,
  INERT,
  UNKNOWN_AMBER,
} from "@/components/console/statusRow";
import type { MainCiVerdict } from "./types";

/**
 * The audited verdict → attention table (style guide §4.2 clause 1), keyed by
 * coord's `main_verdict` token.
 *
 * - `red` — **author.** Main is red for merging: PRs read main-red, and a
 *   candidate lands only if its own rebased CI is green. Not a land freeze,
 *   but someone has to look at it.
 * - `deploy_red` — **author.** A push-only deploy workflow is failing on main.
 *   Merges are not blocked, but nothing clears it except a fix, and R3's amber
 *   promises a row will clear itself.
 * - `unknown` — **waiting**, the ignorance floor: coord could not read main.
 * - `vacuously_green` — **waiting**, the ignorance floor: no required check
 *   has ever reported on main, so green would claim a pass nobody observed.
 * - `green` — **none.**
 */
export const CI_VERDICT_ATTENTION_BY_VERDICT = {
  red: "author",
  deploy_red: "author",
  unknown: "waiting",
  vacuously_green: "waiting",
  green: "none",
} satisfies AttentionMap<MainCiVerdict>;

export const CI_VERDICT_BADGE_CLASS: Record<MainCiVerdict, string> = {
  red: AUTHOR_RED,
  deploy_red: AUTHOR_RED,
  unknown: UNKNOWN_AMBER,
  vacuously_green: UNKNOWN_AMBER,
  green: INERT,
};

export const CI_VERDICT_AUTHOR_GLYPH_KINDS: ReadonlySet<MainCiVerdict> =
  new Set<MainCiVerdict>(["red", "deploy_red"]);

export const CI_VERDICT_PALETTE: StatusPalette<MainCiVerdict> = {
  badgeClass: CI_VERDICT_BADGE_CLASS,
  authorGlyphKinds: CI_VERDICT_AUTHOR_GLYPH_KINDS,
};

/** How one verdict is worded, on every surface that names it. */
export interface MainVerdictWording {
  /** The short words. Never the wire token (R8). */
  readonly label: string;
  /**
   * Whether the verdict is a READING of main. `unknown` and `vacuously_green`
   * are not: they say there is no reading, so a cell renders `–` for them.
   */
  readonly known: boolean;
  /** The full sentence about main, where the short label needs one. */
  readonly reason: string | null;
  /**
   * The badge text, where `main: <label>` would misread. Only `deploy_red`
   * sets it: "main: deploy red" (or a muted "main" beside "deploy red") reads
   * as "main is red", the mis-reading that verdict exists to prevent.
   */
  readonly badge?: string;
}

/**
 * What a red main does NOT do: freeze landing. A candidate whose own rebased
 * CI is green can still land (`stuck_pr_watcher`); passing checks are
 * necessary, not sufficient. The CI surfaces say so in these words; the red-main
 * banner says it in its own plain sentence (`presentationHeadline`).
 */
export const RED_MAIN_CANDIDATE_LANDS =
  "a candidate lands only if its own rebased CI is green";

/**
 * The one wording table, keyed by `MainCiVerdict`: a token added there
 * without a row here is a compile error. A wire token this build does not
 * know is worded as `unknown` ({@link mainVerdictWording}), never as green.
 */
export const MAIN_VERDICT_WORDING = {
  green: { label: "green", known: true, reason: null },
  red: {
    label: "red",
    known: true,
    reason:
      "main is red for merging (a required check failed; or the required set is empty or unreadable and a failing workflow is not proven push-only; or a failure's jobs cannot be read or pinned to a named job); PRs read main-red, and " +
      RED_MAIN_CANDIDATE_LANDS,
  },
  deploy_red: {
    label: "deploy red",
    badge: "deploy: red",
    known: true,
    reason:
      "main is green for merging, but a push-only deploy workflow no PR can run is failing on it; merges are not blocked, and the fix may be outside this repo",
  },
  unknown: {
    label: "unknown",
    known: false,
    reason: "coord could not read main's verdict, so it is unknown, not green",
  },
  vacuously_green: {
    label: "no baseline",
    known: false,
    reason:
      "no required check has ever reported on main, so green would be an absence of evidence, not a pass",
  },
} satisfies Record<MainCiVerdict, MainVerdictWording>;

/**
 * The table's key for a wire token. A token this build does not know reads as
 * `unknown`, the ignorance floor, and never as green.
 */
export function ciVerdictKind(verdict: string): MainCiVerdict {
  return Object.hasOwn(CI_VERDICT_ATTENTION_BY_VERDICT, verdict)
    ? (verdict as MainCiVerdict)
    : "unknown";
}

const UNRECOGNISED_VERDICT_REASON =
  "coord sent a verdict this build has no words for, so it is shown as unknown, not green";

/**
 * A wire token this build has no row for. It is painted as `unknown` (the
 * ignorance floor) but NOT worded as one: coord did read main and sent a
 * verdict, so "coord could not read main's verdict" would be false.
 */
export const UNRECOGNISED_VERDICT_WORDING: MainVerdictWording = {
  label: "unknown",
  known: false,
  reason: UNRECOGNISED_VERDICT_REASON,
};

/**
 * Why a verdict shown as unknown (attention `waiting`) is unknown, never null:
 * coord's own `unknown` could not be read, `vacuously_green` has no baseline,
 * and anything else is a token coord DID send that this build has no words for
 * — never "could not read". For the waiting arm only: a surface asks after its
 * red, deploy-red and green arms have answered.
 */
export function unknownVerdictReason(verdict: string): string {
  switch (verdict) {
    case "unknown":
      return MAIN_VERDICT_WORDING.unknown.reason;
    case "vacuously_green":
      return MAIN_VERDICT_WORDING.vacuously_green.reason;
    default:
      return UNRECOGNISED_VERDICT_REASON;
  }
}

/** The wording for a wire token; an unrecognised one gets its own. */
export function mainVerdictWording(verdict: string): MainVerdictWording {
  return Object.hasOwn(MAIN_VERDICT_WORDING, verdict)
    ? MAIN_VERDICT_WORDING[verdict as MainCiVerdict]
    : UNRECOGNISED_VERDICT_WORDING;
}

/**
 * The verdict badge's status, for `StatusBadge` with
 * {@link CI_VERDICT_PALETTE}. The wording table decides the subject: a row
 * with its own {@link MainVerdictWording.badge} (`deploy_red`, "deploy: red")
 * is NOT `main: …`. The label stays short (a badge does not shrink); the full
 * sentence is the reason, which `StatusBadge` puts in its title.
 */
export function ciVerdictRowStatus(verdict: string): RowStatus<MainCiVerdict> {
  const kind = ciVerdictKind(verdict);
  const wording = mainVerdictWording(verdict);
  return {
    kind,
    label: wording.badge ?? `main: ${wording.label}`,
    ...(wording.reason !== null ? { reason: wording.reason } : {}),
    attention: CI_VERDICT_ATTENTION_BY_VERDICT[kind],
  };
}
