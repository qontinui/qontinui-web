/**
 * The Twin map's aspects — the environment, process and intent twins plus the
 * UI Bridge app twin — and each one's fidelity (plan
 * `2026-10-23-console-presentation-spaces` Phase 5).
 *
 * Fidelity is four figures per aspect, each from ONE named source so the
 * presentation lens can put that source and its age beside it (`Provenance`):
 *
 * | figure | environment / process / intent | UI Bridge app twin |
 * |---|---|---|
 * | observed | live probes answering, of those coord answers this workspace with a verdict (coord's live twin probe) | apps registered with the runner's UI Bridge |
 * | coverage | the answering probes' own average coverage | pages of the runner's own interface with a readable model |
 * | staleness | the oldest answering reading's staleness when read (the envelope door's dated by the bucket its drift class comes from, which need not be its oldest); UNKNOWN when one came with no age served | UNKNOWN: the models carry no time |
 * | honesty | violations among the parts coord's twin self-check measures | UNKNOWN: the self-check does not cover interface models |
 *
 * A twin with no live-probed part has no probe figure at all: its observed,
 * coverage and staleness are UNKNOWN because nothing in it is probed live,
 * whatever the probe holds — an answer, a refusal of every reading, or no
 * reading at all (`figures.notProbed`), as the Lifecycle view says of a
 * stage nothing probes. Which parts are live-probed is coord's catalog's to
 * say; with that catalog unread, the manifest's `snapshot` rows and the rows
 * the probe's answer has a cell for stand in for it (`resolve.ts`), so the
 * answer decides it too ({@link probeFedAspects}).
 *
 * Nothing here is ever a zero standing in for an unknown: a failed read, a
 * degraded probe answer (no probe made — the rule `probe-read.ts`
 * `probeUnread` gives every view of the probe), a refused one, a twin nothing probes
 * live, and a report with no per-part rows are each a labelled UNKNOWN naming
 * why (`verification-and-evidence` `unknown-must-not-render-as-a-default`). A measured zero — "no violations"
 * over parts the self-check judged — is a real zero and says what it covers.
 * A runner read whose latest attempt failed is UNKNOWN too, dated by that
 * attempt, even where react-query keeps an earlier answer beside the failure:
 * nothing on the card would say that answer is not current ({@link runnerAnswer}).
 *
 * Pure functions (unit-tested in `twin-aspects.test.ts`).
 */

import type { CaptionKey } from "@/components/presentation";
import { statusSuffix } from "./failure-text";
import { coverageOf, gradedOf } from "./lifecycle";
import { probeUnread, type ProbeRead, type ProbeSilence } from "./probe-read";
import {
  ageDates,
  formatAgeWhenRead,
  formatRatio,
  pastLimit,
  readingAge,
} from "./status-presentation";
import {
  ageLimitOf,
  fidelityReadAt,
  readFidelity,
  reportComputedAt,
  reportSubspaces,
  type FidelityQueryState,
} from "./twin-fidelity";
import type { ResolvedSubspace, SubspaceManifestEntry } from "./types";
import {
  summarizeSpecGraph,
  type AppListResponse,
  type SpecGraphResponse,
} from "./ui-bridge-types";
import { operatorWords } from "./words/operator";
import type { FigureKey, TwinWords } from "./words/types";

// ---------------------------------------------------------------------------
// The aspects.
// ---------------------------------------------------------------------------

export type TwinAspectId = "environment" | "process" | "intent" | "ui-bridge";

export interface TwinAspect {
  readonly id: TwinAspectId;
  /** Its card's caption — title, one-liner and why it matters. */
  readonly captionKey: CaptionKey;
  /**
   * What a sentence calls it ("the plans moving the UI Bridge app twin"):
   * its own casing, never a lower-cased title, which would lower a proper
   * noun.
   */
  readonly noun: string;
  /**
   * What its Observed, Coverage and Staleness figures are read from: coord's
   * live twin probe ({@link plantFidelity}) or the runner
   * ({@link appTwinFidelity}). Its Honesty is coord's twin self-check either
   * way.
   */
  readonly figuresFrom: "probe" | "runner";
  /** Whether a manifest row is one of this aspect's parts. */
  readonly includes: (
    row: Pick<SubspaceManifestEntry, "twin" | "layer">
  ) => boolean;
}

/**
 * The aspects, in display order. The first three are the manifest's three
 * coupled twins (`twin`), which partition its rows. The UI Bridge app twin is
 * a CUT across them, not a fourth plant: the rows the UI Bridge layer observes
 * (`layer: "ui-bridge"`), which also belong to the environment twin, plus the
 * runner's model of each app's interface.
 */
export const TWIN_ASPECTS: readonly TwinAspect[] = [
  {
    id: "environment",
    captionKey: "digital-twin.aspect-environment",
    noun: "environment twin",
    figuresFrom: "probe",
    includes: (row) => row.twin === "environment",
  },
  {
    id: "process",
    captionKey: "digital-twin.aspect-process",
    noun: "process twin",
    figuresFrom: "probe",
    includes: (row) => row.twin === "process",
  },
  {
    id: "intent",
    captionKey: "digital-twin.aspect-intent",
    noun: "intent twin",
    figuresFrom: "probe",
    includes: (row) => row.twin === "intent",
  },
  {
    id: "ui-bridge",
    captionKey: "digital-twin.aspect-ui-bridge",
    noun: "UI Bridge app twin",
    figuresFrom: "runner",
    includes: (row) => row.layer === "ui-bridge",
  },
];

/** An aspect by id; throws on an id outside {@link TWIN_ASPECTS}. */
export function twinAspect(id: TwinAspectId): TwinAspect {
  const aspect = TWIN_ASPECTS.find((a) => a.id === id);
  if (!aspect) throw new Error(`unknown twin aspect: ${id}`);
  return aspect;
}

/**
 * A part's name in the operator's words: its sub-space id with spaces
 * (`merge_train` → `merge train`). Whatever a presenting viewer may see takes
 * the name from its own words (`words.parts.name`).
 */
export function partName(id: string): string {
  return operatorWords.parts.name(id);
}

/** The rows that are this aspect's parts, in the order given. */
export function aspectRows<
  T extends Pick<SubspaceManifestEntry, "twin" | "layer">,
>(aspect: TwinAspect, rows: readonly T[]): T[] {
  return rows.filter((row) => aspect.includes(row));
}

/** `a`, `a and b`, `a, b and c`. */
function listed(names: readonly string[]): string {
  return names.length === 1
    ? names[0]!
    : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

// ---------------------------------------------------------------------------
// Fidelity figures.
// ---------------------------------------------------------------------------

export type FidelityKey = FigureKey;

export const FIDELITY_KEYS: readonly FidelityKey[] = [
  "observed",
  "coverage",
  "staleness",
  "honesty",
];

/**
 * The aspects whose Observed, Coverage and Staleness figures the live probe's
 * answer decides, in display order. Only the twins read from the probe can
 * be among them; the UI Bridge app twin's figures come from the runner.
 *
 * Which parts are live-probed decides it (`resolve.ts`), and that is
 * coord's catalog's to say while the page holds it (`declared`):
 * - Under the catalog: the twins with a part it declares. A twin with none
 *   shows its figures as UNKNOWN because nothing in it is probed live
 *   (`figures.notProbed`), which the catalog says and no probe answer
 *   does, so it is not one.
 * - With the catalog unread: every twin. The manifest's `snapshot` rows and
 *   the rows the answer has a cell for are then the live-probed ones, so the
 *   answer decides even that a twin has no live-probed part.
 */
export function probeFedAspects(
  rows: readonly ResolvedSubspace[],
  declared: boolean
): TwinAspect[] {
  return TWIN_ASPECTS.filter(
    (aspect) =>
      aspect.figuresFrom === "probe" &&
      (!declared || coverageOf(aspectRows(aspect, rows)).probed > 0)
  );
}

/**
 * What on the Twin map shows the live probe's answer, as the subject of a
 * sentence: the probe figures of each twin it decides ({@link probeFedAspects})
 * and the statuses of the live-probed parts in a drill-down. Every
 * live-probed part belongs to one of those twins, the UI Bridge app twin's
 * included (its rows are the environment twin's too). `null` when the answer
 * decides no twin's figures, so nothing on the map is that answer.
 */
export function probeFedContent(
  rows: readonly ResolvedSubspace[],
  declared: boolean,
  words: TwinWords = operatorWords
): string | null {
  const fed = probeFedAspects(rows, declared);
  if (fed.length === 0) return null;
  const twins = listed(fed.map((aspect) => `the ${aspect.noun}`));
  return words.figures.probeFed(twins);
}

export type FidelityFigure =
  | {
      readonly key: FidelityKey;
      readonly state: "known";
      readonly value: string;
      /** What the value covers, in one clause. */
      readonly detail: string;
      readonly source: string;
      readonly asOf: string | number | null;
    }
  | {
      readonly key: FidelityKey;
      readonly state: "unknown";
      /** Why there is no figure — always said, never a blank. */
      readonly reason: string;
      readonly source: string;
      /** When the attempt that established the UNKNOWN was made, if known. */
      readonly asOf: string | number | null;
    }
  | {
      readonly key: FidelityKey;
      readonly state: "loading";
      readonly source: string;
    };

/** The twin-fidelity report query, with its timestamps. */
export interface ReportRead extends FidelityQueryState {
  readonly dataUpdatedAt: number;
  readonly errorUpdatedAt: number;
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function isAnswering(row: ResolvedSubspace): boolean {
  return (
    row.liveProbed &&
    (row.cellStatus === "implemented" || row.cellStatus === "partial")
  );
}

function finite(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * The reason the probe says nothing about `rows`, or `null` when it does.
 * Shared by the three probe-sourced figures, so they cannot disagree.
 *
 * A twin with no live-probed part comes first, whatever the probe holds: an
 * answer, a refusal of every reading, or no reading at all. Nothing in it is
 * read live, so neither coord's refusal nor the probe's silence is why its
 * figures are UNKNOWN; the Lifecycle view says the same of a stage nothing
 * probes. After that it applies `probeUnread`, the rule the Completeness and
 * Lifecycle views apply too, so no view of the probe counts what another
 * calls UNKNOWN.
 */
function probeSilence(
  rows: readonly ResolvedSubspace[],
  probe: ProbeRead,
  words: TwinWords
): ProbeSilence | "probing" | null {
  const counts = coverageOf(rows);
  if (counts.probed === 0) {
    return { reason: words.figures.notProbed, asOf: probe.asOf };
  }
  const unread = probeUnread(probe, words);
  if (unread) return unread;
  if (probe.restricted) {
    return { reason: words.probe.restricted, asOf: probe.asOf };
  }
  if (counts.pending > 0) return "probing";
  if (gradedOf(counts) === 0) {
    return {
      reason:
        counts.served > 0 ? words.figures.onlyReports : words.figures.notShared,
      asOf: probe.asOf,
    };
  }
  return null;
}

function observedFigure(
  rows: readonly ResolvedSubspace[],
  probe: ProbeRead,
  words: TwinWords
): FidelityFigure {
  const source = words.sources.probe;
  const silence = probeSilence(rows, probe, words);
  if (silence === "probing")
    return { key: "observed", state: "loading", source };
  if (silence) return { key: "observed", state: "unknown", source, ...silence };
  const counts = coverageOf(rows);
  return {
    key: "observed",
    state: "known",
    value: `${counts.live} of ${gradedOf(counts)}`,
    detail: words.figures.observed(counts.probed, counts.total),
    source,
    asOf: probe.asOf,
  };
}

function coverageFigure(
  rows: readonly ResolvedSubspace[],
  probe: ProbeRead,
  words: TwinWords
): FidelityFigure {
  const source = words.sources.probe;
  const silence = probeSilence(rows, probe, words);
  if (silence === "probing")
    return { key: "coverage", state: "loading", source };
  if (silence) return { key: "coverage", state: "unknown", source, ...silence };
  const answering = rows.filter(isAnswering);
  if (answering.length === 0) {
    return {
      key: "coverage",
      state: "unknown",
      reason: words.figures.noneAnswering,
      source,
      asOf: probe.asOf,
    };
  }
  const values = answering.map((r) => r.metrics?.coverage).filter(finite);
  if (values.length === 0) {
    return {
      key: "coverage",
      state: "unknown",
      reason: words.figures.noCoverage,
      source,
      asOf: probe.asOf,
    };
  }
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return {
    key: "coverage",
    state: "known",
    value: formatRatio(mean),
    detail: words.figures.coverage(values.length),
    source,
    asOf: probe.asOf,
  };
}

/** An age when read, marked when it is past the self-check's limit. */
function markedAge(
  seconds: number,
  ageLimit: number | null,
  separator: string,
  words: TwinWords
): { readonly age: string; readonly mark: string } {
  const past = pastLimit(seconds, ageLimit, words);
  return {
    age: formatAgeWhenRead(seconds, words),
    mark: past === null ? "" : `${separator}${past}`,
  };
}

function stalenessFigure(
  rows: readonly ResolvedSubspace[],
  probe: ProbeRead,
  ageLimit: number | null,
  words: TwinWords
): FidelityFigure {
  const source = words.sources.probe;
  const silence = probeSilence(rows, probe, words);
  if (silence === "probing")
    return { key: "staleness", state: "loading", source };
  if (silence)
    return { key: "staleness", state: "unknown", source, ...silence };
  const answering = rows.filter(isAnswering);
  if (answering.length === 0) {
    return {
      key: "staleness",
      state: "unknown",
      reason: words.figures.noneAnswering,
      source,
      asOf: probe.asOf,
    };
  }
  // Each reading's age when it was read, as it was served: coord omits a
  // DriftVerdict's `staleness_seconds` on an answer it computed live; an
  // envelope door's age is that of the bucket its drift class comes from, and
  // with none served it is UNKNOWN (`readingAge`). Every age here is worded
  // as of that read (`formatAgeWhenRead`): the figure is shown some time
  // after it, and in operator mode nothing on the card dates it.
  const ages = answering.map((row) => ({
    row,
    age: readingAge(
      row.metrics?.staleness_seconds,
      row.doorShape,
      row.metrics?.age_basis
    ),
  }));
  const undated = ages.filter((a) => a.age === null).map((a) => a.row);
  const dated = ages.flatMap((a) => (typeof a.age === "number" ? [a.age] : []));
  // The readings dated by one part of them rather than as a whole, named as
  // such. One dated by its oldest surface needs no note beside "the oldest".
  const datedBy = (part: "bucket" | "secrets") =>
    ages
      .filter(
        ({ age, row }) =>
          ageDates(age, row.doorShape, row.metrics?.age_basis) === part
      )
      .map(({ row }) => words.parts.name(row.id));
  const bucketDated = datedBy("bucket");
  const secretsDated = datedBy("secrets");
  if (undated.length > 0) {
    // Any reading of unknown age may be the oldest, so the oldest is unknown.
    return {
      key: "staleness",
      state: "unknown",
      reason: undatedReason(undated, answering.length, dated, ageLimit, words),
      source,
      asOf: probe.asOf,
    };
  }
  if (dated.length === 0) {
    return {
      key: "staleness",
      state: "known",
      value: words.figures.allLive,
      detail: words.figures.allLiveDetail(answering.length),
      source,
      asOf: probe.asOf,
    };
  }
  const oldest = markedAge(Math.max(...dated), ageLimit, "; ", words);
  return {
    key: "staleness",
    state: "known",
    value: oldest.age,
    detail:
      words.figures.oldestOf(answering.length) +
      oldest.mark +
      (bucketDated.length > 0
        ? `; ${words.figures.bucketDated(listed(bucketDated), bucketDated.length)}`
        : "") +
      (secretsDated.length > 0
        ? `; ${words.figures.secretsDated(listed(secretsDated))}`
        : ""),
    source,
    asOf: probe.asOf,
  };
}

/**
 * Why a twin's oldest reading is UNKNOWN: which answering readings came with
 * no age served, and what the others say.
 */
function undatedReason(
  undated: readonly ResolvedSubspace[],
  answering: number,
  dated: readonly number[],
  ageLimit: number | null,
  words: TwinWords
): string {
  const oldest =
    dated.length === 0
      ? null
      : markedAge(Math.max(...dated), ageLimit, ", ", words);
  return words.figures.undated({
    names: listed(undated.map((row) => words.parts.name(row.id))),
    count: undated.length,
    others: answering - undated.length,
    oldest: oldest === null ? null : oldest.age + oldest.mark,
  });
}

function honestyFigure(
  rows: readonly ResolvedSubspace[],
  report: ReportRead,
  renderNow: number,
  words: TwinWords
): FidelityFigure {
  const source = words.sources.selfCheck;
  // The report's ages are taken at its read, as the header takes them.
  const now = fidelityReadAt(report, renderNow);
  const read = readFidelity(report, now, words);
  const failedAt = report.errorUpdatedAt > 0 ? report.errorUpdatedAt : null;
  if (read.kind === "loading")
    return { key: "honesty", state: "loading", source };
  if (read.kind === "internal") {
    return {
      key: "honesty",
      state: "unknown",
      reason: words.selfCheck.internal,
      source,
      asOf: failedAt,
    };
  }
  if (read.kind === "unknown") {
    return {
      key: "honesty",
      state: "unknown",
      reason: read.reason,
      source,
      asOf: failedAt,
    };
  }
  const asOf = reportComputedAt(report.data, now);
  const parts = reportSubspaces(report.data);
  if (!parts) {
    return {
      key: "honesty",
      state: "unknown",
      reason:
        "the self-check gives no per-part breakdown, so it cannot be split by twin",
      source,
      asOf,
    };
  }
  const measured = rows.flatMap((row) => {
    const part = parts.get(row.id);
    return part ? [part] : [];
  });
  if (measured.length === 0) {
    return {
      key: "honesty",
      state: "unknown",
      reason: words.figures.notSelfChecked,
      source,
      asOf,
    };
  }
  const judged = measured.filter((part) => part.honest !== null);
  if (judged.length === 0) {
    return {
      key: "honesty",
      state: "unknown",
      reason: "the self-check could not judge any of this twin's parts",
      source,
      asOf,
    };
  }
  const violations = judged.filter((part) => part.honest === false).length;
  const unjudged = measured.length - judged.length;
  return {
    key: "honesty",
    state: "known",
    value: words.figures.violations(violations),
    detail: words.figures.judged(judged.length, unjudged),
    source,
    asOf,
  };
}

/** The four figures of the environment, process or intent twin. */
export function plantFidelity(
  rows: readonly ResolvedSubspace[],
  probe: ProbeRead,
  report: ReportRead,
  now: number,
  words: TwinWords = operatorWords
): FidelityFigure[] {
  return [
    observedFigure(rows, probe, words),
    coverageFigure(rows, probe, words),
    stalenessFigure(rows, probe, ageLimitOf(report), words),
    honestyFigure(rows, report, now, words),
  ];
}

// ---------------------------------------------------------------------------
// The UI Bridge app twin.
// ---------------------------------------------------------------------------

/** A relay read, as react-query reports it. */
export interface RelayRead<T> {
  readonly data: T | undefined;
  readonly isLoading: boolean;
  readonly isError: boolean;
  readonly error: unknown;
  readonly dataUpdatedAt: number;
  readonly errorUpdatedAt: number;
}

export interface AppTwinRead {
  /** The runner the page targets, or `null` when none is connected. */
  readonly deviceId: string | null;
  /**
   * Whether react-query's `onlineManager` holds this browser online. It makes
   * no read while it does not (the app's default `online` network mode), so
   * this names why a runner read with no answer has none in flight, as it
   * does for the probe (`probe-read.ts` `probeUnansweredReason`).
   */
  readonly online: boolean;
  /** The runner's app registry (`GET /apps`). */
  readonly apps: RelayRead<AppListResponse>;
  /** The state graph of the runner's own interface (`apps/qontinui-runner/spec/graph`). */
  readonly graph: RelayRead<SpecGraphResponse>;
}

const at = (ms: number): number | null => (ms > 0 ? ms : null);

/** What one runner read gives its figure. */
type RunnerAnswer<T> =
  | { readonly kind: "loading" }
  | {
      readonly kind: "unknown";
      readonly reason: string;
      /** When the attempt that established it was made, if one was. */
      readonly asOf: number | null;
    }
  | {
      readonly kind: "answered";
      /** What the runner answered, which may still lack what is counted. */
      readonly data: T | null;
      readonly asOf: number | null;
    };

/**
 * One runner read, as its figure reads it; `what` names the read in words.
 *
 * A read whose LATEST attempt failed is UNKNOWN, dated by that attempt, even
 * when react-query keeps an earlier answer beside the failure (it keeps a
 * query's `data` when a refetch fails). That earlier answer is not shown as
 * a figure: the UI Bridge tab trusts these reads only while their latest
 * attempt succeeded (`UiBridgePanel`), and the self-check figure beside them
 * is UNKNOWN on any failed read (`twin-fidelity.ts` `readFidelity`), so every
 * figure on the map with no notice above it follows one rule. The probe's
 * figures keep their last answer only under the map's notice that names it
 * (`TwinMapHeldNotice`).
 *
 * A read with no answer, no failure and none in flight is one react-query is
 * holding (it makes none while this browser is offline): nothing failed, so
 * it is not worded as a failure.
 */
function runnerAnswer<T>(
  read: RelayRead<T>,
  what: string,
  online: boolean,
  words: TwinWords
): RunnerAnswer<T> {
  if (read.isLoading) return { kind: "loading" };
  if (read.isError) {
    return {
      kind: "unknown",
      reason: words.figures.runnerUnread(what, statusSuffix(read.error)),
      asOf: at(read.errorUpdatedAt),
    };
  }
  if (read.data === undefined) {
    return {
      kind: "unknown",
      reason: words.figures.runnerUnanswered(what, online),
      asOf: null,
    };
  }
  return { kind: "answered", data: read.data, asOf: at(read.dataUpdatedAt) };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function appsFigure(read: AppTwinRead, words: TwinWords): FidelityFigure {
  const key: FidelityKey = "observed";
  const source = words.sources.appRegistry;
  if (!read.deviceId) {
    return {
      key,
      state: "unknown",
      reason: words.figures.noRunner,
      source,
      asOf: null,
    };
  }
  const answer = runnerAnswer(
    read.apps,
    words.figures.appRegistry,
    read.online,
    words
  );
  if (answer.kind === "loading") return { key, state: "loading", source };
  if (answer.kind === "unknown") {
    return {
      key,
      state: "unknown",
      reason: answer.reason,
      source,
      asOf: answer.asOf,
    };
  }
  const apps = isObject(answer.data) ? answer.data.apps : undefined;
  if (!Array.isArray(apps)) {
    return {
      key,
      state: "unknown",
      reason: words.figures.noAppList,
      source,
      asOf: answer.asOf,
    };
  }
  return {
    key,
    state: "known",
    value: plural(apps.length, "app"),
    detail: words.figures.apps,
    source,
    asOf: answer.asOf,
  };
}

function modelsFigure(read: AppTwinRead, words: TwinWords): FidelityFigure {
  const key: FidelityKey = "coverage";
  const source = words.sources.appModels;
  if (!read.deviceId) {
    return {
      key,
      state: "unknown",
      reason: words.figures.noRunner,
      source,
      asOf: null,
    };
  }
  const answer = runnerAnswer(
    read.graph,
    words.figures.appModel,
    read.online,
    words
  );
  if (answer.kind === "loading") return { key, state: "loading", source };
  if (answer.kind === "unknown") {
    return {
      key,
      state: "unknown",
      reason: answer.reason,
      source,
      asOf: answer.asOf,
    };
  }
  if (!isObject(answer.data)) {
    return {
      key,
      state: "unknown",
      reason: words.figures.noAppModel,
      source,
      asOf: answer.asOf,
    };
  }
  const summary = summarizeSpecGraph(answer.data);
  if (summary.pages === 0) {
    return {
      key,
      state: "unknown",
      reason: words.figures.noAppPages,
      source,
      asOf: answer.asOf,
    };
  }
  return {
    key,
    state: "known",
    value: `${summary.pages - summary.unreadablePages} of ${summary.pages}`,
    detail: words.figures.appPages,
    source,
    asOf: answer.asOf,
  };
}

/** The four figures of the UI Bridge app twin. */
export function appTwinFidelity(
  read: AppTwinRead,
  words: TwinWords = operatorWords
): FidelityFigure[] {
  return [
    appsFigure(read, words),
    modelsFigure(read, words),
    {
      key: "staleness",
      state: "unknown",
      reason: read.deviceId
        ? words.figures.appModelsUndated
        : words.figures.noRunner,
      source: words.sources.appModels,
      asOf: null,
    },
    {
      key: "honesty",
      state: "unknown",
      reason: words.figures.modelsNotSelfChecked,
      source: words.sources.selfCheck,
      asOf: null,
    },
  ];
}
