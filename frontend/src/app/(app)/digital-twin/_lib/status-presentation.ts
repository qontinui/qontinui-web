/**
 * Shared visual vocabulary for cell statuses: their colours, and the rules
 * that pick a row's words. The words themselves are `words/`'s, the
 * operator's unless a caller passes others.
 */

import { UNKNOWN_AMBER } from "@/components/console/statusRow";
import type {
  AgeBasis,
  CellStatus,
  DoorShape,
  ResolvedSubspace,
} from "./types";
import { operatorWords } from "./words/operator";
import type { AgeDates, PageAccess, TwinWords } from "./words/types";

/** A reason as the start of a sentence: its first letter capitalised. */
export function upperFirst(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export interface StatusStyle {
  label: string;
  /** Tailwind classes for the status dot / accent. */
  dot: string;
  /** Tailwind classes for the cell's left border accent. */
  border: string;
  /** One-line meaning, shown in tooltips / the detail drawer. */
  meaning: string;
}

/**
 * Coloured solid dots (emerald / amber / sky / red) are probe results — live
 * verdicts from this page's snapshot probe. The two built-but-unprobed
 * statuses — `interactive` and `unprobed` — are manifest claims, so they
 * render as hollow rings and never reuse the green / amber live vocabulary.
 * Solid neutral zinc marks a row with no verdict to show: the roadmap
 * (`planned`, `not-built`), a probe still in flight (`probing`) and an access
 * refusal (`restricted`). A solid violet dot is a live answer that is not a
 * verdict (`served`: coord answered with its own report), so it is neither the
 * healthy green nor the amber/red of a degraded or failed read. A hollow red
 * ring is drift between the manifest and coord (`not-served`): no probe ran,
 * so it never reuses the solid live vocabulary. `unknown` — the probe holds
 * no reading at all, or coord refused every one — sits on R3's ignorance
 * floor (`UNKNOWN_AMBER`, the console's own token): amber because nobody
 * knows, never the red of a read that failed nor a calm hue that would paint
 * the ignorance as fine. `restricted`'s meaning is a refusal of that one
 * sub-space, the others unaffected, so only such a refusal carries it: one
 * that refused every sub-space is `unknown` (`probe-read.ts` `probeReadOf`).
 */
const STATUS_LOOK: Readonly<
  Record<CellStatus, Pick<StatusStyle, "dot" | "border">>
> = {
  implemented: {
    dot: "bg-emerald-500",
    border: "border-l-emerald-500",
  },
  partial: {
    dot: "bg-amber-500",
    border: "border-l-amber-500",
  },
  blind: {
    dot: "bg-sky-500",
    border: "border-l-sky-500",
  },
  served: {
    dot: "bg-violet-500",
    border: "border-l-violet-500",
  },
  "not-served": {
    dot: "border border-red-500 bg-transparent",
    border: "border-l-red-300 dark:border-l-red-800",
  },
  interactive: {
    dot: "border border-indigo-500 bg-transparent",
    border: "border-l-indigo-500",
  },
  unprobed: {
    dot: "border border-zinc-500 bg-transparent dark:border-zinc-400",
    border: "border-l-zinc-500 dark:border-l-zinc-400",
  },
  planned: {
    dot: "bg-zinc-400",
    border: "border-l-zinc-400",
  },
  "not-built": {
    dot: "bg-zinc-300 dark:bg-zinc-600",
    border: "border-l-zinc-300 dark:border-l-zinc-600",
  },
  restricted: {
    dot: "bg-zinc-700 dark:bg-zinc-200",
    border: "border-l-zinc-700 dark:border-l-zinc-200",
  },
  error: {
    dot: "bg-red-500",
    border: "border-l-red-500",
  },
  probing: {
    dot: "bg-zinc-400 animate-pulse",
    border: "border-l-zinc-300 dark:border-l-zinc-600",
  },
  unknown: {
    dot: `border ${UNKNOWN_AMBER}`,
    // UNKNOWN_AMBER's own border tint, on the left edge only (R4).
    border: "border-l-amber-500/30",
  },
};

/** Every status as `words` says it, with its colours. */
export function statusStyles(
  words: TwinWords
): Record<CellStatus, StatusStyle> {
  const styles = {} as Record<CellStatus, StatusStyle>;
  for (const status of Object.keys(STATUS_LOOK) as CellStatus[]) {
    styles[status] = {
      ...STATUS_LOOK[status],
      ...words.status.words[status],
    };
  }
  return styles;
}

/** Every status in the operator's words. */
export const STATUS_STYLES = statusStyles(operatorWords);

/**
 * `partial` is two answers to the backend (`digital_twin.py` `_classify`): a
 * coverage between none and full, or an answer carrying no coverage at all,
 * which it cannot grade. "Below 100%" is true only of the first, where coord
 * saw only part of the sub-space or answered from its cache. A predicate
 * of coord's live probe, in the past tense, so it reads the same after
 * "Coord's live probe" and after "it" (a last answer kept after a failed
 * refresh).
 */
export function partialFinding(
  row: Partial<Pick<ResolvedSubspace, "metrics">>,
  words: TwinWords = operatorWords
): string {
  return words.status.partialFinding(typeof row.metrics?.coverage === "number");
}

/**
 * What an `error` row's probe got, as a predicate of the probe (see
 * {@link partialFinding}). With a token, the probe made a read of the
 * observer and it failed. Without one, either coord's door for it answered
 * 404 (`no_snapshot_tool`) or the probe's answer carried no cell for it — the
 * row cannot tell which, so the sentence names both and claims neither.
 */
export function errorFinding(
  token: string | undefined,
  words: TwinWords = operatorWords
): string {
  return words.status.errorFinding(token);
}

/**
 * The presentation of one row's status (its cell status, refined by its door
 * and, for Ask the Twin, by the runners it answers from; by which of its two
 * answers a `partial` or an `error` is; or — for an `unknown` row — by why
 * there is no reading, so the tooltip and the drawer name the outage rather
 * than a generic one).
 */
export function presentStatus(
  row: Pick<
    ResolvedSubspace,
    "cellStatus" | "ask_via" | "ask_scope" | "unknownReason"
  > &
    Partial<Pick<ResolvedSubspace, "error" | "metrics">>,
  words: TwinWords = operatorWords
): StatusStyle {
  const style = {
    ...STATUS_LOOK[row.cellStatus],
    ...words.status.words[row.cellStatus],
  };
  if (row.cellStatus === "unknown" && row.unknownReason) {
    return {
      ...style,
      meaning: words.status.unknownBecause(upperFirst(row.unknownReason)),
    };
  }
  // Each is two answers, and only the row's own is true of it: the same
  // findings the drawer's Status says (`drawer-status.ts`).
  if (row.cellStatus === "partial") {
    return {
      ...style,
      meaning: words.status.current(partialFinding(row, words)),
    };
  }
  if (row.cellStatus === "error") {
    return {
      ...style,
      meaning: words.status.current(errorFinding(row.error, words)),
    };
  }
  if (row.cellStatus !== "interactive" || row.ask_via === undefined) {
    return style;
  }
  // Ask the Twin answers a row of narrower scope only from some runners; a
  // row with another door, or none, says so instead of pointing there.
  const door =
    row.ask_via === "ask-the-twin" && row.ask_scope === "system-tenant"
      ? "ask-the-twin-system-tenant"
      : row.ask_via;
  return { ...style, ...words.status.interactive[door] };
}

/**
 * How this page can read a row: what its `query_kind`, refined by `ask_via`
 * and `ask_scope`, means here (the detail drawer's "On this page" field). The
 * raw `query_kind` would mislead — `parameterized` means "a coord tool answers
 * it, but this page does not probe it", even for a tool coord's own catalog
 * lists as kind `snapshot` (twin_fidelity, cost). A row Ask the Twin answers
 * only from a runner registered to Qontinui's own tenant says so, as its
 * cell's meaning does.
 *
 * A resolved row's `liveProbed` (coord's declaration, joined in `resolve.ts`)
 * outranks the manifest's `query_kind` when present: a row coord declares is
 * live-probed whatever the manifest says, and a manifest `snapshot` row coord
 * does not declare is not. A scoped row keeps its scope when live-probed
 * (twin_fidelity, once coord's catalog is read): the drawer still offers its
 * Ask button.
 */
export function pageAccessLabel(
  row: PageAccessRow,
  words: TwinWords = operatorWords
): string {
  return words.status.access[pageAccessOf(row)];
}

type PageAccessRow = Pick<
  ResolvedSubspace,
  "query_kind" | "ask_via" | "ask_scope"
> & {
  liveProbed?: boolean;
};

function pageAccessOf(row: PageAccessRow): PageAccess {
  const scoped = row.ask_scope === "system-tenant";
  if (row.liveProbed === true) return scoped ? "live-system-tenant" : "live";
  if (row.liveProbed === false && row.query_kind === "snapshot") {
    return "not-served";
  }
  switch (row.query_kind) {
    case "snapshot":
      return "live";
    case "none":
      return "claim";
    case "parameterized":
      if (row.ask_via && row.ask_via !== "ask-the-twin") return row.ask_via;
      return scoped ? "ask-the-twin-system-tenant" : "ask-the-twin";
  }
}

/**
 * Fills for the bars and gauges that COUNT rows. A count of probe answers uses
 * the live green; a count of manifest claims uses the claim indigo (the hue of
 * the `interactive` ring), never a live colour.
 */
export const COUNT_FILLS = {
  live: "bg-emerald-500",
  claim: "bg-indigo-300 dark:bg-indigo-700",
} as const;

/**
 * How old a reading was when it was read: seconds stale; `"live"`; or `null`
 * — UNKNOWN, because no age was served for it.
 *
 * `"live"` is coord's meaning for a missing `staleness_seconds` on a
 * DriftVerdict, and only there: the verdict carries it "when the answer came
 * from a cached fallback", and omits it "on a fresh live answer"
 * (`twin_verdict.rs`). Every door shape but one is read as the backend reads
 * it, as a DriftVerdict.
 *
 * An `envelope` door's answer is NOT a DriftVerdict. The admin outbound door
 * (`OutboundBudgetResponse`, `outbound_budget_read.rs`) has no answer-level
 * age: each bucket carries its own, coord sorts the buckets worst-first, and
 * the answer's drift class is the first bucket's. The web backend serves
 * that bucket's age as the reading's `staleness_seconds`
 * (`digital_twin.py` `_class_bucket_age`), so an envelope door's age dates
 * its worst bucket — the one its class comes from — and not the rest of the
 * answer, and every sentence about it names that bucket
 * ({@link ageDates}). A missing one means no age was served: no
 * bucket was observed, or a backend that predates carrying it. It is UNKNOWN,
 * never live (`verification-and-evidence`
 * `unknown-must-not-render-as-a-default`).
 *
 * The backend says what an age dates (`AgeBasis`), and `unknown` there is
 * UNKNOWN here whatever the door: an answer that listed nothing, a settings
 * answer whose secrets carry no age, or a shape nobody recognises.
 *
 * A number that is not finite is no age either; JSON cannot carry one.
 */
export type ReadingAge = number | "live" | null;

/** A reading's {@link ReadingAge}, from what its door is and what it carried. */
export function readingAge(
  stalenessSeconds: number | null | undefined,
  doorShape: DoorShape | null | undefined,
  basis?: AgeBasis
): ReadingAge {
  if (basis === "unknown") return null;
  if (stalenessSeconds === null || stalenessSeconds === undefined) {
    return doorShape === "envelope" ? null : "live";
  }
  return Number.isFinite(stalenessSeconds) ? stalenessSeconds : null;
}

/**
 * What `age` dates: the whole reading, or one part of the answer that every
 * sentence showing the age then names. An envelope door's age is its worst
 * bucket's ({@link readingAge}), and the other bases are the backend's.
 */
export function ageDates(
  age: ReadingAge,
  doorShape: DoorShape | null | undefined,
  basis?: AgeBasis
): AgeDates {
  if (typeof age !== "number") return "reading";
  if (doorShape === "envelope") return "bucket";
  if (basis === "oldest_surface") return "oldest";
  return basis === "secrets" ? "secrets" : "reading";
}

/**
 * The words that mark an age past `limitSeconds`, the age coord's own
 * self-check accepts, or `null` when it is not past it, is not a number, or no
 * limit was served.
 */
export function pastLimit(
  age: ReadingAge,
  limitSeconds: number | null,
  words: TwinWords = operatorWords
): string | null {
  if (limitSeconds === null || typeof age !== "number") return null;
  if (age <= limitSeconds) return null;
  // The limit in the largest unit that states it exactly.
  if (limitSeconds % 3600 === 0) {
    return words.reading.pastLimit(limitSeconds / 3600, "hours");
  }
  return limitSeconds % 60 === 0
    ? words.reading.pastLimit(limitSeconds / 60, "minutes")
    : words.reading.pastLimit(limitSeconds, "seconds");
}

/** A {@link ReadingAge} in words: "45s stale", "live" or "UNKNOWN". */
export function formatReadingAge(
  age: ReadingAge,
  words: TwinWords = operatorWords
): string {
  if (age === null) return "UNKNOWN";
  if (age === "live") return "live";
  if (age < 60) return words.reading.age(age, "seconds");
  if (age < 3600) return words.reading.age(Math.round(age / 60), "minutes");
  return words.reading.age(Math.round(age / 3600), "hours");
}

/**
 * A {@link ReadingAge} as of when it was read: "45s stale when read", "live
 * when read", or "UNKNOWN".
 *
 * A reading's own staleness is its age at the moment it was read, never its
 * age now. Every reading on this page is shown some time after that moment.
 * The backend caches its twin-door probes for up to 30 s (the operator-gated
 * outbound door is probed on every request). React-query holds the probe's
 * answer between refetches and keeps it after a failed one, and a delivery
 * verdict stays on screen until the next lookup. So "45s stale" alone would
 * claim an age the reading no longer has. The time since the read is what its
 * as-of says.
 */
export function formatAgeWhenRead(
  age: ReadingAge,
  words: TwinWords = operatorWords
): string {
  return age === null ? "UNKNOWN" : `${formatReadingAge(age, words)} when read`;
}

/**
 * A DriftVerdict's own staleness as of when it was read, where a missing one
 * is "live when read" (coord's contract, {@link readingAge}). A reading whose
 * door may not answer with a DriftVerdict goes through {@link readingAge}.
 */
export function formatStalenessWhenRead(
  seconds: number | null | undefined,
  words: TwinWords = operatorWords
): string {
  return formatAgeWhenRead(readingAge(seconds, "verdict_wrapper"), words);
}

/**
 * A ratio as a number, or `null` for one that was not served. coord's config
 * answer sends its credibility as text ("0.9"), and one part has sent a value
 * that is no number at all.
 */
export function ratioOf(value: number | string | null | undefined) {
  const ratio =
    typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof ratio === "number" && Number.isFinite(ratio) ? ratio : null;
}

export function formatRatio(value: number | string | null | undefined): string {
  const ratio = ratioOf(value);
  return ratio === null ? "—" : `${Math.round(ratio * 100)}%`;
}
