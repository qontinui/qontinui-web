/**
 * Every word on `/digital-twin` that depends on who reads the page (plan
 * `2026-12-24-digital-twin-presented-wording-and-catalogue-names` D2).
 *
 * There are two implementations: `operator.ts`, whose words match coord, the
 * manifest and the agents' tools, and `presented.ts`, whose words a person who
 * has never seen the product can read. A string missing from either one is a
 * compile error. Components pick one with `useTwinWords()`; the functions in
 * `_lib/` take it as an argument that defaults to the operator's.
 *
 * Both implementations import types and part names only, so any module in
 * `_lib/` may import them. Callers hand over what they have already formatted:
 * an HTTP suffix (`" (HTTP 502)"`), an age, a percentage.
 *
 * A string that reads the same in both views stays where it is rendered.
 */

import type {
  AskVia,
  CellStatus,
  DeliveryAnchorKind,
  LifecycleStage,
  SurfaceName,
  TwinPlant,
} from "../types";

/** A status as a word, and what the word means. */
export interface StatusWords {
  readonly label: string;
  readonly meaning: string;
}

/** Where a built row that is not read live answers, with Ask the Twin's scope. */
export type InteractiveDoor = AskVia | "ask-the-twin-system-tenant";

/** How this page can read a row (the drawer's "On this page" field). */
export type PageAccess =
  | "live"
  | "live-system-tenant"
  | "not-served"
  | "claim"
  | InteractiveDoor;

/** The answers whose finding depends on nothing but the status. */
export type FixedFinding = "implemented" | "blind" | "served" | "restricted";

export type AgeUnit = "seconds" | "minutes" | "hours";

/** What an age dates: the whole reading, or one part of it. */
export type AgeDates = "reading" | "bucket" | "oldest" | "secrets";

/** An age that dates one part of the answer, said as what it is. */
export interface PartAgeWords {
  /** On a tile; `ageWhenRead` is "45s stale when read". */
  tile(ageWhenRead: string): string;
  /** In a definition list; `age` is "45s stale". */
  fact(age: string): string;
  readonly title: string;
}

/** The four figures on a twin's card. */
export type FigureKey = "observed" | "coverage" | "staleness" | "honesty";

/** The segments of the Lifecycle tab's bars. */
export type SegmentKey =
  | "live"
  | "served"
  | "restricted"
  | "pending"
  | "unknown"
  | "silent"
  | "claim"
  | "unbuilt";

/** What a delivery verdict says about the work, one per badge. */
export type DeliveryOutcome =
  | "closed"
  | "landed"
  | "not-landed"
  | "landed-not-recorded"
  | "in-flight"
  | "disagreement"
  | "diverged"
  | "unknown"
  | "not-on-record"
  | "unclassified";

/** A line with an optional code-styled list in the middle. */
export interface CodedLine {
  readonly before: string;
  readonly code: string | null;
  readonly after: string;
}

export interface TwinWords {
  /** The parts of the twin (manifest rows): what each is called and is. */
  readonly parts: {
    name(id: string): string;
    /** What the part is; `description` is the manifest's own. */
    sentence(id: string, description: string): string;
    /** Operator names are lower-case ids that CSS capitalises. */
    readonly nameClassName: string;
    /** The line under "All parts". */
    indexCount(count: number): string;
  };

  readonly status: {
    readonly words: Readonly<Record<CellStatus, StatusWords>>;
    /** `interactive`, refined by where the row answers. */
    readonly interactive: Readonly<Record<InteractiveDoor, StatusWords>>;
    /** An `unknown` row's meaning; `reason` starts the sentence. */
    unknownBecause(reason: string): string;
    /** The same, where the drawer's own reading stands above it. */
    unknownBesideOwnRead(reason: string): string;
    /** The reason for an `unknown` row that carries none. */
    readonly noReadingHeld: string;
    /** What a live answer found, as `current` and `lastAnswer` take it. */
    readonly findings: Readonly<Record<FixedFinding, string>>;
    partialFinding(gradesCoverage: boolean): string;
    /** `token` is the backend's name for the failure, when it gave one. */
    errorFinding(token: string | undefined): string;
    /** The meaning of a current answer. */
    current(finding: string): string;
    /** The meaning of an answer kept after a failed refresh. */
    lastAnswer(httpSuffix: string, finding: string): string;
    /** Points from the Status to the drawer's own reading above it. */
    readonly ownReadPointer: string;
    readonly access: Readonly<Record<PageAccess, string>>;
  };

  /** A reading's age, coverage and trust. */
  readonly reading: {
    /** "45s stale"; `formatAgeWhenRead` adds "when read". */
    age(value: number, unit: AgeUnit): string;
    /** Why an age is UNKNOWN. */
    readonly ageUnserved: string;
    readonly ageTitle: string;
    /** An age that dates one part of the answer, not all of it. */
    readonly partAge: Readonly<
      Record<Exclude<AgeDates, "reading">, PartAgeWords>
    >;
    /** Said of an age past the limit coord's self-check accepts. */
    pastLimit(value: number, unit: AgeUnit): string;
    /** Beside a coverage of 0 an age does not date the part's state. */
    ageFact(age: string, coverage: number | null | undefined): string;
    /** On the tile of a part whose reading sums up several places. */
    surfaces(input: {
      readonly driftClass: string | null;
      readonly subclass: string | null;
      readonly unread: number;
      readonly total: number;
    }): string;
    coverage(ratio: string): string;
    readonly coverageTitle: string;
    /**
     * At a coverage of 0 a source was not read, though others may have been:
     * a rating would vouch for a state the answer does not settle.
     */
    trust(ratio: string, coverage: number | null | undefined): string;
    trustFact(ratio: string, coverage: number | null | undefined): string;
    readonly trustTitle: string;
  };

  /** The live probe: why it holds no reading, and what the notices say. */
  readonly probe: {
    readonly restricted: string;
    unread(httpSuffix: string): string;
    latestFailed(tail: string): string;
    notMade(cause: string | undefined): string;
    /** What each token of the backend's degraded answer means. */
    readonly notMadeCause: Readonly<Record<string, string>>;
    unanswered(online: boolean): string;
    /** What each notice says of the screen, after "so". */
    readonly restrictedHeld: string;
    readonly indexUnread: string;
    readonly indexHeld: string;
    mapHeld(content: string): string;
  };

  /** Who made a reading: every "source: …" chip. */
  readonly sources: {
    readonly probe: string;
    /** Beside the probe's chip: which statuses the probe does not date. */
    readonly undatedStatuses: string;
    readonly selfCheck: string;
    readonly appRegistry: string;
    readonly appModels: string;
    readonly workUnits: string;
    readonly delivery: string;
    readonly drawer: string;
  };

  /** The self-check header on the Completeness tab. */
  readonly selfCheck: {
    readonly title: string;
    age(value: number, unit: AgeUnit): string;
    reportAge(age: string, source: "served" | "computed_at"): string;
    readonly observability: string;
    /** `total` is how many parts the check covers, when it says. */
    blind(total: number | null): string;
    readonly honesty: string;
    readonly staleEvidence: string;
    readonly staleAtDecision: string;
    /** A row of the report, which need not be a part of the twin. */
    rowName(id: string): string;
    /** Why there is no report. */
    readonly internal: string;
    readonly notServed: string;
    failed(httpSuffix: string): string;
    readonly unread: string;
    readonly noReport: string;
    /** `reason` is coord's own text, or `null` when it gave none. */
    notObserved(reason: string | null): string;
    readonly noNumber: string;
  };

  /** The Completeness tab's count strip and tiers. */
  readonly matrix: {
    readonly countsLabel: string;
    readonly live: string;
    /** Follows `live`; empty where the reader does not need it. */
    notReadLive(count: number, total: number): string;
    readonly built: string;
    outsideCount(served: number, restricted: number): string;
    readonly restrictedMeaning: string;
    readonly probing: string;
    readonly notResponding: string;
    unlisted(ids: readonly string[]): CodedLine;
    readonly tiers: Readonly<Record<1 | 2 | 3, string>>;
  };

  readonly lifecycle: {
    readonly intro: string;
    readonly segments: Readonly<Record<SegmentKey, string>>;
    /** The live count's label, at a stage and on a twin's card. */
    readonly liveCount: string;
    /** What follows the UNKNOWN badge on a twin's card. */
    readonly liveCountUnknown: string;
    readonly probing: string;
    twinLive(live: number, graded: number): string;
    readonly twinNoneProbed: string;
    twinServed(count: number): string;
    readonly twinRestricted: string;
    claims(built: number, unbuilt: number): string;
    readonly stageNoneProbed: string;
    readonly stageNoneAnswering: string;
    readonly stageRestricted: string;
    readonly touchpointHeading: string;
    readonly touchpoints: Readonly<Record<LifecycleStage, string>>;
    readonly consoleHeading: string;
    /** A console page's name, from the name the console gives it. */
    consoleLink(label: string): string;
    readonly twins: Readonly<Record<TwinPlant, string>>;
  };

  /** The Twin map's four figures per twin. */
  readonly figures: {
    readonly labels: Readonly<Record<FigureKey, string>>;
    observed(probed: number, total: number): string;
    coverage(answering: number): string;
    /** The Staleness value when every reading was live, and its detail. */
    readonly allLive: string;
    allLiveDetail(answering: number): string;
    oldestOf(answering: number): string;
    /** Whose age is that of one bucket; `names` is a list in words. */
    bucketDated(names: string, count: number): string;
    /** Whose age is that of the secrets in it alone. */
    secretsDated(names: string): string;
    /** Which readings came with no age, and what the others say. */
    undated(input: {
      readonly names: string;
      readonly count: number;
      readonly others: number;
      /** The oldest of the others, or `null` when all were read live. */
      readonly oldest: string | null;
    }): string;
    violations(count: number): string;
    judged(judged: number, unjudged: number): string;
    /** The figures and statuses the live probe's answer decides. */
    probeFed(twins: string): string;
    /** Why there is no figure. */
    readonly notProbed: string;
    readonly noneAnswering: string;
    readonly noCoverage: string;
    readonly onlyReports: string;
    readonly notShared: string;
    readonly notSelfChecked: string;
    readonly modelsNotSelfChecked: string;
    /** The app twin's own reads, made through the runner. */
    readonly noRunner: string;
    readonly appRegistry: string;
    readonly appModel: string;
    runnerUnread(what: string, httpSuffix: string): string;
    runnerUnanswered(what: string, online: boolean): string;
    readonly noAppList: string;
    readonly apps: string;
    readonly noAppModel: string;
    readonly noAppPages: string;
    readonly appPages: string;
    readonly appModelsUndated: string;
  };

  readonly plans: {
    readonly reading: string;
    readFrom(units: number): string;
    incompleteTitle(reason: string): string;
    movingIt(count: number, incomplete: boolean): string;
    /** A failure while presenting; `status` is its HTTP status. */
    failed(status: number | null): string;
    stoppedAnswering(pages: string): string;
    pageCap(pages: string): string;
    readonly stalled: string;
    readonly onePage: string;
    readonly unread: string;
    /** A plan's status badge, from the console's own label. */
    badge(label: string): string;
    /** A plan no work unit was read for. */
    readonly noUnit: string;
    readonly noUnitTitle: string;
    readonly unitUnreadTitle: string;
    readonly noneTied: string;
    readonly noneFound: string;
    readonly noneUnfinishedFound: string;
  };

  /** A part's drawer. */
  readonly drawer: {
    readonly liveEnvelope: string;
    readonly retainedEnvelope: string;
    readonly report: string;
    /** Follows `report` where the report itself is shown below it. */
    readonly reportBelow: string;
    /**
     * `noun` is what the door answers with; `statusRead` is whether the Status
     * below holds an answer of the probe's.
     */
    ownFailed(noun: string, tail: string, statusRead: boolean): string;
    ownUnanswered(online: boolean): string;
    readonly ownInFlight: string;
    ownEmpty(noun: string): string;
    probeFailed(httpSuffix: string): string;
    noEnvelope(held: boolean): string;
    readonly plannedIn: string;
  };

  /** A verdict in sentences and facts. */
  readonly verdict: {
    /** `subclass` names the cause where the class is a general one. */
    drift(driftClass: string | undefined, subclass?: string | null): string;
    /**
     * The headline's state for a clean class over a coverage of 0, or beside a
     * place that did not settle its own state.
     */
    readonly nothingRead: string;
    headline(name: string, drift: string): string;
    /** `null` is a figure the verdict did not carry. */
    trust(input: {
      readonly coverage: string | null;
      /** The coverage is exactly 0: at least one part was not read. */
      readonly nothingRead: boolean;
      readonly credibility: string | null;
      readonly age: string | null;
      readonly dates: AgeDates;
      readonly provenance: string;
    }): string;
    /**
     * The sentences on an answer that sums up several places. `reason` is
     * coord's own text on why it read none of them live.
     */
    surfaces(input: {
      readonly total: number;
      readonly unread: number;
      readonly worst: SurfaceName | null;
      readonly oldest: SurfaceName | null;
      readonly reason: string | null;
    }): readonly string[];
    schemaHead(head: string): string | null;
    ecosystems(names: string): string | null;
    /** `null` where the fact is a code this reader is not shown. */
    readonly facts: {
      readonly drift: string | null;
      readonly credibility: string;
      readonly age: string;
      readonly source: string | null;
      readonly effect: string | null;
    };
  };

  /** The Delivery tab. */
  readonly delivery: {
    readonly heading: string;
    readonly intro: string;
    readonly loading: string;
    failed(tail: string): string;
    /** A badge; `raw` is the class coord sent. */
    badge(outcome: DeliveryOutcome, raw: string | undefined): string;
    /** The answer's first sentence, or `null` for the general one. */
    sentence(outcome: DeliveryOutcome): string | null;
    subclass(raw: string): string | null;
    anchor(kind: DeliveryAnchorKind): string;
    statusLabel(kind: DeliveryAnchorKind): string;
    readonly registered: string;
    cited(count: number): string;
    noneCited(kind: DeliveryAnchorKind): string;
    /** Said for "none cited" when coord could not read the citations. */
    citationsUnread(error: string): string | null;
    readonly noneCitedClause: string;
    unmerged(count: number): string;
    readonly mixed: string;
    retired(count: number): string;
    readonly citationsHeading: string;
    readonly noNumber: string;
    readonly citationState: Readonly<
      Record<"merged" | "retired" | "unmerged", string>
    >;
    readonly retiredTitle: string;
    readonly deployHeading: string;
    /** `reason` is coord's own text, or `null` when it gave none. */
    deployUnread(reason: string | null): string;
    /** Nothing was listed, which never proves that nothing is running. */
    readonly deployNoneListed: string;
    surface(raw: string | null): string;
    /** What a target is called where its own name is withheld. */
    readonly targetKind: string;
    targetState(inSync: boolean | null): string;
    /** Beside a target: coord's class, or what `inSync` says. */
    targetClass(raw: string | null, inSync: boolean | null): string;
  };

  /** The query catalogue at the end of the Completeness tab. */
  readonly catalog: {
    readonly heading: string;
    readonly loading: string;
    failed(tail: string): string;
    /** `error` is coord's own text. */
    unavailable(error: string): string;
    /** Neither read, failed nor in flight: this browser is offline. */
    readonly unread: string;
    readonly empty: string;
    /** The line under the heading; `parts` counts distinct parts. */
    intro(parts: number): string;
  };

  /** What stands in the UI Bridge inspector's place while presenting. */
  readonly uiBridgeWithheld: string;
}
