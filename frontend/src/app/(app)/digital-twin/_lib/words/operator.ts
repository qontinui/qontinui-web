/**
 * The words the operator reads: coord's, the manifest's and the agents' tools'
 * own, so what is on screen can be searched for in any of them. See `types.ts`
 * for what each one says, and `presented.ts` for its counterpart.
 */

import type { SurfaceName } from "../types";
import type { StatusWords, TwinWords } from "./types";

const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`;

const AGE_UNIT = { seconds: "s", minutes: "m", hours: "h" } as const;

const WORK_UNIT_LIST = "coord's work-unit list";

/** The bucket an envelope door's age dates (`status-presentation.ts`). */
export const WORST_BUCKET = "worst bucket";

/** A place by coord's own name for it, and its target where it has one. */
const surfaceName = ({ surface, target }: SurfaceName): string =>
  [surface ?? "an unnamed surface", target].filter(Boolean).join(" · ");

/**
 * The same bucket named by what makes it the one, where "worst" would read as
 * "oldest": the Twin map's Staleness, whose detail begins "the oldest of N
 * answering readings". Coord orders the buckets by drift severity, then by the
 * share of budget left, never by age (`outbound_budget_read.rs`), so another
 * bucket of the same answer may be older than this one.
 */
export const CLASS_BUCKET = "the bucket its drift class comes from";

/**
 * Where Ask the Twin answers a row whose `ask_scope` is `system-tenant`: coord
 * grants its tool only to a device of the system tenant, and Ask the Twin runs
 * the question on the user's connected runner, so that runner's tenant decides.
 * Said of the row, never of the viewer: the page does not see that runner's
 * tenant, which is not the workspace the page shows (`types.ts` `ask_scope`).
 */
const QONTINUI_TENANT_RUNNER_ONLY =
  "only from a runner registered to Qontinui's own tenant";

const SCOPED_ASK_THE_TWIN = `Ask the Twin (Completeness tab), ${QONTINUI_TENANT_RUNNER_ONLY}`;

/** A row Ask the Twin answers. */
const ASK_IT: StatusWords = {
  label: "Built · ask it",
  meaning:
    "Built — a coord tool answers it; ask it in Ask the Twin (Completeness tab). Not probed on this page.",
};

/**
 * What each token the backend gives a failed probe read means, in words
 * (`digital_twin.py` `_probe_subspace`).
 */
const PROBE_ERROR_CAUSE: Readonly<Record<string, string>> = {
  coord_timeout: "the read timed out",
  coord_unreachable: "coord could not be reached",
  coord_tool_failed: "coord's observer failed to answer",
  malformed_verdict: "coord's answer was malformed",
};

export const operatorWords: TwinWords = {
  parts: {
    name: (id) => id.replace(/_/g, " "),
    sentence: (_id, description) => description,
    nameClassName: "capitalize",
    indexCount: (count) =>
      `All ${count} parts this page lists, its sub-spaces, by name.`,
  },

  status: {
    words: {
      implemented: {
        label: "Live",
        meaning: "Observer answering live with full coverage for this tenant.",
      },
      partial: {
        label: "Partial",
        // Two answers (`partialFinding`); a row's own says which.
        meaning:
          "Observer answering below full coverage, or with no coverage in its answer to grade.",
      },
      blind: {
        label: "Blind",
        // Three answers to the backend (`digital_twin.py` `_classify`): an
        // unconfigured observer, a class of `unknown`, and a coverage of none.
        meaning:
          "Observer answered but could not determine the state: disabled, unconfigured, out of date, or unable to read or judge its source.",
      },
      served: {
        label: "Served",
        // No "open the drawer for the report": the drawer shows the report
        // only once its own read of it has answered.
        meaning:
          "coord answered live, with its own report rather than a verdict — served, not graded: neither healthy nor broken.",
      },
      "not-served": {
        label: "Not served by coord",
        meaning:
          "This page's manifest expects a live probe here, but coord's catalog does not declare one — the manifest and coord have drifted. Nothing was probed.",
      },
      interactive: ASK_IT,
      unprobed: {
        label: "Built · unprobed",
        meaning:
          "The manifest claims this observer is built; this page's twin probe does not cover it — a claim, not a live verdict.",
      },
      planned: {
        label: "Planned",
        meaning: "On the research roadmap; not yet implemented in coord.",
      },
      "not-built": {
        label: "Not built",
        meaning: "Enumerated in the taxonomy but no observer exists yet.",
      },
      restricted: {
        label: "Restricted",
        meaning:
          "coord refused this sub-space to you: it is Qontinui-internal (readable only by Qontinui's own operators), or, for the outbound budget, admin-only. Your other sub-spaces are unaffected.",
      },
      error: {
        label: "Error",
        // Two answers (`errorFinding`); a row's own says which.
        meaning:
          "Coord's live probe could not read this observer, or returned no reading of it — an honest error, never a fabricated ok.",
      },
      probing: { label: "Probing…", meaning: "Live probe in flight." },
      unknown: {
        label: "UNKNOWN",
        meaning:
          "No current reading: coord's live probe could not be made or read, so this observer's status is unknown — not a failure of the observer.",
      },
    },
    interactive: {
      "ask-the-twin": ASK_IT,
      // coord's device floor drops every `SystemTenant`-class tool for a
      // device of any other tenant (qontinui-coord `mcp/allow_sets.rs`
      // `device_floor_for`). The label stays "Built · ask it", and the drawer
      // keeps its Ask button: from such a runner both are true.
      "ask-the-twin-system-tenant": {
        label: ASK_IT.label,
        meaning: `Built — a coord tool answers it; ask it in Ask the Twin (Completeness tab), ${QONTINUI_TENANT_RUNNER_ONLY}. Ask the Twin runs on your connected runner's device session, and coord withholds that tool from the devices of every other tenant. Not probed on this page.`,
      },
      "delivery-tab": {
        label: ASK_IT.label,
        meaning:
          "Built — a coord tool answers it; look it up in the Delivery tab. Not probed on this page.",
      },
      "not-on-this-page": {
        label: "Built · not askable here",
        meaning:
          "Built — a coord tool answers it, but coord withholds that tool from the device session Ask the Twin runs on, so nothing on this page can ask it.",
      },
    },
    unknownBecause: (reason) =>
      `${reason}, so there is no current reading of this observer — its status is unknown, not a failure of the observer.`,
    unknownBesideOwnRead: (reason) =>
      `${reason}, so this page has no status for this observer; the Summary above is this drawer's own read of it.`,
    noReadingHeld: "coord's live probe holds no reading",
    // Predicates of the probe, in the past tense, so each reads the same
    // after "Coord's live probe" and after "it".
    findings: {
      // `implemented` is coverage at or above the backend's full-coverage line.
      implemented:
        "found this observer answering with full coverage for this tenant",
      // The three answers named at `words.blind`.
      blind:
        "found this observer answering but unable to determine the state: disabled, unconfigured, out of date, or unable to read or judge its source",
      served:
        "was answered with coord's own report rather than a verdict — served, not graded: neither healthy nor broken",
      restricted:
        "was refused this sub-space, which is Qontinui-internal (readable only by Qontinui's own operators) or, for the outbound budget, admin-only; your other sub-spaces are unaffected",
    },
    partialFinding: (gradesCoverage) =>
      gradesCoverage
        ? "found this observer answering, but from an incomplete or older reading (coverage below 100%)"
        : "found this observer answering, with no coverage in its answer to grade",
    errorFinding: (token) => {
      if (token === undefined) {
        return "returned no reading of this observer: coord's door for it did not answer, or the probe's answer had no result for it — an honest error, never a fabricated ok";
      }
      const cause = PROBE_ERROR_CAUSE[token];
      return `could not read this observer${cause ? ` (${cause})` : ""} — an honest error, never a fabricated ok`;
    },
    current: (finding) => `Coord's live probe ${finding}.`,
    lastAnswer: (httpSuffix, finding) =>
      `Coord's live probe's latest read failed${httpSuffix}, so this is its last answer, not a current status: it ${finding}.`,
    ownReadPointer: "the Summary above is this drawer's own read of it.",
    access: {
      live: "Live-probed",
      "live-system-tenant": `Live-probed; ${SCOPED_ASK_THE_TWIN}`,
      "not-served": "Not served by coord",
      claim: "Manifest claim (no coord tool)",
      "ask-the-twin": "Ask the Twin (Completeness tab)",
      "ask-the-twin-system-tenant": SCOPED_ASK_THE_TWIN,
      "delivery-tab": "Delivery tab",
      "not-on-this-page": "Not askable here",
    },
  },

  reading: {
    age: (value, unit) => `${value}${AGE_UNIT[unit]} stale`,
    // True whichever half deploys first: a backend that predates carrying the
    // envelope door's age serves none, and so does one over an answer with no
    // bucket.
    ageUnserved: "no age was served for this reading",
    ageTitle: "staleness when read",
    partAge: {
      bucket: {
        tile: (ageWhenRead) => `${WORST_BUCKET} ${ageWhenRead}`,
        fact: (age) => `${age} (${WORST_BUCKET})`,
        title:
          "staleness when read of the worst bucket, the one its drift class comes from",
      },
      oldest: {
        tile: (ageWhenRead) => `oldest surface ${ageWhenRead}`,
        fact: (age) => `${age} (oldest surface)`,
        title: "staleness when read of the oldest surface in the answer",
      },
      secrets: {
        tile: (ageWhenRead) => `secrets ${ageWhenRead}`,
        fact: (age) => `${age} (secrets only)`,
        title:
          "staleness when read of the secrets; the flags and environment keys were read live",
      },
    },
    pastLimit: (value, unit) =>
      `older than the self-check's limit of ${value}${AGE_UNIT[unit]}`,
    ageFact: (text) => text,
    surfaces: ({ driftClass, subclass, unread, total }) =>
      `drift ${subclass ?? driftClass ?? "—"}` +
      (unread > 0 ? `, ${unread}/${total} surfaces not settled` : ""),
    coverage: (ratio) => `cov ${ratio}`,
    coverageTitle: "coverage",
    trust: (ratio) => `cred ${ratio}`,
    trustFact: (ratio) => ratio,
    trustTitle: "credibility",
  },

  probe: {
    restricted:
      "coord does not share the twin's live readings with this workspace",
    unread: (httpSuffix) => `coord's live probe could not be read${httpSuffix}`,
    latestFailed: (tail) => `coord's live probe's latest read failed${tail}`,
    notMade: (cause) =>
      `coord's live probe could not be made${cause ? `: ${cause}` : ""}`,
    notMadeCause: {
      coord_unavailable: "coord could not be reached",
      catalog_unavailable: "coord's catalog of live probes could not be read",
    },
    unanswered: (online) =>
      online
        ? "coord's live probe has not answered, and no read of it is in flight"
        : "coord's live probe has not answered: this browser is offline",
    restrictedHeld:
      "the notice below rests on its last answer, not a current reading",
    indexUnread:
      "every live-probed part below is UNKNOWN; the other parts keep their own status",
    indexHeld: "the list below rests on its last answer, not a current reading",
    mapHeld: (content) =>
      `${content}, are its last answer, not a current reading`,
  },

  sources: {
    probe: "coord's live twin probe",
    undatedStatuses:
      "Statuses of rows the probe does not read are the manifest's, which carries no date.",
    selfCheck: "coord's twin self-check",
    appRegistry: "the runner's app registry",
    appModels: "the runner's interface models",
    workUnits: WORK_UNIT_LIST,
    delivery: "coord's delivery verdict",
    drawer: "this drawer's own read of coord",
  },

  selfCheck: {
    title: "Twin self-fidelity",
    age: (value, unit) => `${value}${AGE_UNIT[unit]} old`,
    reportAge: (age, source) =>
      `report ${age} as of its read (${source === "served" ? "age served by coord" : "from its computed_at"})`,
    observability: "observability rate",
    blind: (total) =>
      total === null
        ? "blind in the self-check"
        : `blind, of ${total} self-checked`,
    honesty: "honesty violations",
    staleEvidence: "stale-evidence violations",
    staleAtDecision: "stale-at-decision violations",
    rowName: (id) => operatorWords.parts.name(id),
    internal:
      "coord shares its twin self-check only with Qontinui's own workspace",
    notServed: "coord serves no twin-fidelity read on the twin door yet",
    failed: (httpSuffix) => `the twin-fidelity read failed${httpSuffix}`,
    unread:
      "no read of coord's twin-fidelity report has answered, and none is in flight",
    noReport: "coord returned no report",
    notObserved: (reason) =>
      reason ?? "no fidelity report has been computed yet",
    noNumber: "No number is shown rather than a zero that was never measured.",
  },

  matrix: {
    countsLabel: "Live and built counts",
    live: "live observers responding (this tenant)",
    // The operator knows which rows are live-probed; an outsider would read
    // the live count as the whole twin's.
    notReadLive: () => "",
    built: "sub-spaces built (manifest claim)",
    outsideCount: (served, restricted) =>
      `Also probed, outside the live count: ${served} served (a report, not graded) · ${restricted} restricted (not yours to read)`,
    restrictedMeaning:
      "coord refused these sub-spaces for this tenant — access decisions, not silent or failed observers. They are left out of the live denominator.",
    probing: "probing…",
    notResponding: "Not responding:",
    unlisted: (ids) => ({
      before: "Declared by coord, not in this page's taxonomy: ",
      code: ids.join(", "),
      after: ` — probed by coord's declaration, but the manifest has no row to show ${ids.length === 1 ? "it" : "them"} in.`,
    }),
    tiers: {
      1: "Tier 1 — minimum working set + high-leverage",
      2: "Tier 2 — situational",
      3: "Tier 3 — niche / deferred",
    },
  },

  lifecycle: {
    intro:
      "Three coupled twins observe every stage, from intent to what was learned. Only the live-probed counts come from a probe this page runs; built (claim) counts are what the manifest says is built — claims, not live verdicts.",
    segments: {
      live: "live-probed, answering",
      served: "live-probed, a report (not graded)",
      restricted: "restricted (not yours to read)",
      pending: "probing…",
      unknown: "live-probed, no reading (UNKNOWN)",
      silent: "probed, not answering",
      claim: "built (claim)",
      unbuilt: "planned / not built",
    },
    liveCount: "live-probed",
    liveCountUnknown: "live-probed",
    probing: "probing…",
    twinLive: (live, graded) => `${live}/${graded} live-probed`,
    twinNoneProbed: "no live probe",
    twinServed: (count) => `${count} served (not graded)`,
    twinRestricted: "all restricted for you",
    claims: (built, unbuilt) =>
      `${built} built (claim) · ${unbuilt} planned / not built`,
    stageNoneProbed:
      "No live probe at this stage — every status here is a manifest claim.",
    stageNoneAnswering: "No live probe answering at this stage.",
    stageRestricted: "Every live probe at this stage is restricted for you.",
    touchpointHeading: "Human touchpoint:",
    touchpoints: {
      intent:
        "The operator authors or ratifies intent documents and rulings; an agent-drafted clause notifies the operator.",
      plan: "Operator-only calls a plan cannot settle itself (closed-list escalations); agents author, vet and rank plans.",
      implement:
        "Questions, permission prompts and sessions idle at a prompt — the touches coord's operator-touch write door records.",
      verify:
        "Evidence an agent cannot gather itself; CI, gates and page-spec checks run without a human.",
      integrate:
        "A notification when an agent merges a PR directly, which policy allows only in stated cases; every PR is offered to the merge train first.",
      release:
        "Only what a served policy clause reserves to the operator; the rollout itself is automated.",
      operate:
        "Alarms that email a human (CloudWatch alarms go to SNS email); the twin reads none of them yet.",
      learn:
        "Labelling agent decisions — the operator's corrections are what measure the intent twin's fidelity.",
    },
    consoleHeading: "Console:",
    consoleLink: (label) => label,
    twins: {
      environment:
        "The system being built and run — code, dependencies, schema, infrastructure, releases and runtime health.",
      process:
        "The work in flight — work units, gates, sessions, CI runs, the merge train, findings and the cost of the work.",
      intent:
        "What the operator wants — policy, intent documents, spec claims and operator touches.",
    },
  },

  figures: {
    labels: {
      observed: "Observed",
      coverage: "Coverage",
      staleness: "Staleness",
      honesty: "Honesty",
    },
    observed: (probed, total) =>
      `live probes answering; ${probed} of ${plural(total, "part")} probed live`,
    coverage: (answering) =>
      `average over ${plural(answering, "answering probe")}`,
    allLive: "read live",
    allLiveDetail: (answering) =>
      `all ${plural(answering, "answering probe")} read live`,
    oldestOf: (answering) =>
      `the oldest of ${plural(answering, "answering reading")}`,
    bucketDated: (names, count) =>
      count === 1
        ? `${names}'s reading is dated by ${CLASS_BUCKET}`
        : `the readings of ${names} are each dated by ${CLASS_BUCKET}`,
    secretsDated: (names) => `${names}'s reading is dated by its secrets alone`,
    undated: ({ names, count, others, oldest }) => {
      const whose =
        count === 1 ? `${names}'s reading` : `the readings of ${names}`;
      let rest = "";
      if (others === 1) {
        rest =
          oldest === null
            ? "; the other answering probe read live"
            : `; the other answering reading was ${oldest}`;
      } else if (others > 1) {
        rest =
          oldest === null
            ? `; the other ${others} answering probes read live`
            : `; the oldest of the other ${others} answering readings was ${oldest}`;
      }
      return `no age was served for ${whose}${rest}`;
    },
    violations: (count) =>
      count === 0 ? "no violations" : plural(count, "violation"),
    judged: (judged, unjudged) =>
      `over ${plural(judged, "part")} the self-check judged` +
      (unjudged > 0 ? `; ${unjudged} more it could not judge` : ""),
    probeFed: (twins) =>
      `the Observed, Coverage and Staleness figures of ${twins}, and the statuses of the live-probed parts below`,
    notProbed:
      "nothing in this twin is probed live yet; its parts answer only when asked",
    noneAnswering: "no live probe in this twin is answering",
    noCoverage: "the answering probes report no coverage",
    onlyReports:
      "coord answered this twin's probes with reports rather than verdicts",
    notShared:
      "coord does not share this twin's live readings with this workspace",
    notSelfChecked: "coord's twin self-check does not measure this twin yet",
    modelsNotSelfChecked:
      "coord's twin self-check does not cover interface models yet",
    noRunner: "no runner is connected, so the app twin cannot be read",
    appRegistry: "the runner's app registry",
    appModel: "the runner's model of its own interface",
    runnerUnread: (what, httpSuffix) =>
      `${what} could not be read${httpSuffix}`,
    runnerUnanswered: (what, online) =>
      online
        ? `no read of ${what} has answered, and none is in flight`
        : `no read of ${what} has answered: this browser is offline`,
    noAppList: "the runner answered without listing its apps",
    apps: "registered with the runner's UI Bridge",
    noAppModel: "the runner answered without a model of its own interface",
    noAppPages: "the runner has no interface pages modelled yet",
    appPages: "pages of the runner's own interface with a readable model",
    appModelsUndated:
      "the runner's interface models carry no time they were made",
  },

  plans: {
    reading: "Reading the work units that carry the plans…",
    readFrom: (units) =>
      `Plans come from ${plural(units, "work unit")} read from coord.`,
    incompleteTitle: (reason) =>
      `The plan counts cover only the work units read: ${reason}.`,
    movingIt: (count, incomplete) =>
      `${plural(count, "plan")} moving it${incomplete ? " among the work units read" : ""}`,
    failed: (status) =>
      status === null
        ? `${WORK_UNIT_LIST} gave no readable answer`
        : `${WORK_UNIT_LIST} answered HTTP ${status}`,
    stoppedAnswering: (pages) =>
      `${WORK_UNIT_LIST} stopped answering after ${pages}`,
    pageCap: (pages) =>
      `the read stopped at its ${pages} bound before the end of coord's list`,
    stalled:
      "coord repeated a page of its work-unit list, so the read stopped early",
    onePage:
      "coord answered one full page and cannot be walked further, so later units were not read",
    unread: `no read of ${WORK_UNIT_LIST} has answered, and none is in flight`,
    badge: (label) => label,
    noUnit: "Not a work unit",
    noUnitTitle: `${WORK_UNIT_LIST} holds no unit with this slug.`,
    unitUnreadTitle:
      "This plan was not among the work units read, and the read was incomplete, so its status is unknown.",
    noneTied:
      "No plan is tied to these parts: none names them, and no work unit carries an area mapped to them.",
    noneFound:
      "No plan was found among the work units read — the read was incomplete, so plans may be missing.",
    noneUnfinishedFound:
      "No unfinished plan was found among the work units read — the read was incomplete, so some may be missing.",
  },

  drawer: {
    liveEnvelope: "Live credibility envelope",
    retainedEnvelope: "Credibility envelope, as last read",
    report:
      "coord answers this sub-space with its own report, not a verdict — served, not graded.",
    reportBelow: " The raw data below is the report.",
    // Named as the drawer's own read, so beside the probe's Status it is
    // never left to guess which read failed.
    ownFailed: (noun, tail) =>
      `This drawer's own read of the live ${noun} failed${tail}.`,
    ownUnanswered: (online) =>
      online
        ? "This drawer's own read of the observer has not answered, and none is in flight."
        : "This drawer's own read of the observer has not been made: this browser is offline.",
    ownInFlight: "This drawer's own read of the observer is in flight…",
    ownEmpty: (noun) =>
      `This drawer's own read of the observer answered with no ${noun}.`,
    probeFailed: (httpSuffix) =>
      `Coord's live probe's latest read failed${httpSuffix}.`,
    noEnvelope: (held) =>
      held
        ? "Its last answer carried no credibility envelope."
        : "The probe returned no credibility envelope.",
    plannedIn: "Planned in",
  },

  verdict: {
    drift: (driftClass) => {
      switch (driftClass) {
        case "none":
        case "ok":
        case "in_sync":
          return "in sync — declared matches actual";
        case "pending":
        case "in_flight":
          return "a change is in flight (declared moved, actual catching up)";
        case "divergent":
          return "diverged — declared and actual disagree";
        case "in_place":
        case "in_place_change":
          return "changed in place outside the declared source";
        case "active_negation":
          return "an active negation — applying the declared state would strip live config";
        case "benign_add":
          return "a benign addition (extra live state, not a conflict)";
        case "stale":
          return "stale — the deployed artifact is behind";
        case "rolled_back":
          return "rolled back from the declared artifact";
        case "degraded":
          return "degraded — a soft SLO breach, still serving";
        case "unavailable":
          return "unavailable — a live serving element is gone";
        case "unknown":
          return "unknown — the observer gave no usable verdict for your tenant";
        default:
          return driftClass ? `classified “${driftClass}”` : "unclassified";
      }
    },
    nothingRead:
      "unknown — the observer reports no drift, but at least one part was not read or did not settle",
    headline: (name, drift) => `${name} is ${drift}.`,
    trust: ({ coverage, credibility, age, dates, provenance }) => {
      const trust = `Coverage ${coverage ?? "—"}, credibility ${credibility ?? "—"}`;
      if (age === null) {
        return `${trust}, from ${provenance}; no age was served for this reading, so its freshness when read is UNKNOWN.`;
      }
      const whose = {
        reading: "its data",
        bucket: `its ${WORST_BUCKET}'s data`,
        oldest: "its oldest surface's data",
        secrets: "its secrets' data",
      }[dates];
      return `${trust}; ${whose} was ${age} when read, from ${provenance}.`;
    },
    surfaces: ({ total, unread, worst, oldest, reason }) => {
      const why = reason === null ? "" : ` (${reason})`;
      if (total === 0) return [`coord returned no reading${why}.`];
      return [
        ...(reason === null
          ? []
          : [`No live read was made${why}: these are the last stored ones.`]),
        ...(unread === 0
          ? []
          : [`${unread} of ${total} readings did not settle the state.`]),
        ...(worst === null ? [] : [`Worst surface: ${surfaceName(worst)}.`]),
        ...(oldest === null ? [] : [`Oldest surface: ${surfaceName(oldest)}.`]),
      ];
    },
    schemaHead: (head) => `Stamped alembic head: ${head}.`,
    ecosystems: (names) => `Ecosystems observed: ${names}.`,
    facts: {
      drift: "Drift",
      credibility: "Credibility",
      age: "Freshness when read",
      // "Data source", not "Source": beside a provenance chip, whose own
      // "source:" names who read it, one label names one thing.
      source: "Data source",
      effect: "Effect outcome",
    },
  },

  delivery: {
    heading: "Has it landed? — delivery verdict",
    intro:
      "Enter a work-unit slug to get the same authoritative answer an AI agent gets: the unit's status joined with each cited PR's merge state and best-effort deploy state — with provenance and staleness, so a stale answer is visibly stale. No local working tree required.",
    loading: "Reading the delivery verdict…",
    failed: (tail) => `Could not read the delivery verdict${tail}.`,
    badge: (outcome, raw) => {
      switch (outcome) {
        case "closed":
          return "Closed";
        case "landed":
          return "Landed";
        case "not-landed":
          return "Not landed";
        case "landed-not-recorded":
        case "in-flight":
          return "In flight";
        case "disagreement":
          return "Disagreement";
        case "diverged":
          return "Diverged";
        case "unknown":
        case "not-on-record":
          return "Unknown";
        case "unclassified":
          return raw ?? "—";
      }
    },
    // The general sentence names the drift class, which the operator reads;
    // these are the outcomes a class of `none` would call "in sync".
    sentence: (outcome) => {
      switch (outcome) {
        case "closed":
          return "This work was superseded or dropped.";
        case "not-landed":
          return "This work has not landed, and its status does not claim it has.";
        case "unknown":
        case "not-on-record":
          return "Whether this work landed is unknown.";
        default:
          return null;
      }
    },
    subclass: (raw) => raw,
    // Generic over plan and work unit: coord says which one it anchored to.
    anchor: (kind) => {
      switch (kind) {
        case "work_unit":
          return "Work unit";
        case "none":
          return "Work";
        case "plan":
          return "Plan";
      }
    },
    statusLabel: (kind) => {
      switch (kind) {
        case "work_unit":
          return "Unit status";
        case "none":
          return "Status";
        case "plan":
          return "Plan status";
      }
    },
    registered: "Registered",
    cited: (count) => `${count} cited PR${count === 1 ? "" : "s"}`,
    noneCited: (kind) =>
      `No cited PRs found for this ${kind === "work_unit" ? "work unit" : "plan"}.`,
    citationsUnread: (error) => `The cited PRs could not be read (${error}).`,
    noneCitedClause: "no cited PRs found",
    unmerged: (count) => `${count} still unmerged`,
    mixed: "merge state mixed",
    retired: (count) => `${count} closed without landing`,
    citationsHeading: "Cited PRs",
    noNumber: "(no PR #)",
    citationState: {
      merged: "merged",
      retired: "closed, never landed",
      unmerged: "unmerged",
    },
    retiredTitle:
      "Closed without landing — retired from the delivery predicate, so it does not block this plan.",
    deployHeading: "Deploy / serving",
    deployUnread: (reason) =>
      `Where it is running could not be read${reason === null ? "" : ` (${reason})`}.`,
    deployNoneListed:
      "coord listed no place this runs. That does not show whether it is running.",
    surface: (raw) => raw ?? "?",
    targetKind: "Deploy target",
    targetState: (inSync) => {
      if (inSync === null) return "sync unknown";
      return inSync ? "in sync" : "not in sync";
    },
    targetClass: (raw) => raw ?? "—",
  },

  catalog: {
    heading: "Queryable surface (coord-served)",
    loading: "Loading catalog…",
    failed: (tail) => `Couldn't load the catalog${tail}.`,
    unavailable: (error) =>
      `Coord is unavailable — catalog can't be read right now (${error}).`,
    unread: "The catalog has not been read, and no read is in flight.",
    empty: "No queryable surfaces reported.",
    intro: () =>
      "The authoritative index of the fleet-wide twin observers an agent (or the decision-delegation meta-answer) can query. Served by coord.",
  },

  uiBridgeWithheld:
    "Operators inspect the interface models behind the UI Bridge app twin here. The app names, page ids and live window captures it shows are not shown in presentation mode; the Twin map carries the app twin's summary.",
};
