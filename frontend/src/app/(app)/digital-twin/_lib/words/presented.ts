/**
 * The words a presenting viewer reads (plan
 * `2026-12-24-digital-twin-presented-wording-and-catalogue-names` D3, D6): no
 * codes, no tool names, and no word that sounds healthier than its reading. A
 * part that was not read says so in the status word itself.
 *
 * "Read live" means a reading was made; the expectation is always "meant to be
 * read live". coord is "the coordination service", as on the other lens pages.
 *
 * `page.presented-words.test.tsx` renders the page with these and fails on any
 * internal term, whichever component it came from.
 */

import { presentedPart } from "./parts";
import type { StatusWords, TwinWords } from "./types";

const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`;

const AGE_UNIT = { seconds: "s", minutes: "min", hours: "h" } as const;

/** From two days on, an age in days: nobody reads "201 h" as over a week. */
const age = (value: number, unit: keyof typeof AGE_UNIT): string =>
  unit === "hours" && value >= 48
    ? `${Math.round(value / 24)} days old`
    : `${value} ${AGE_UNIT[unit]} old`;

const failureCause = (status: number): string => {
  if (status === 408 || status === 504) return "it took too long";
  if (status === 401 || status === 403) return "access was refused";
  if (status === 404) return "it was not found";
  if (status === 429) return "it was asked too often";
  return status >= 500
    ? "the service reported an error"
    : "the request was refused";
};

/** ` (HTTP <status>)`, as `failure-text.ts` writes it, as a cause in words. */
const inWords = (tail: string): string =>
  tail.replace(
    / \(HTTP (\d+)\)/g,
    (_, status: string) => ` (${failureCause(Number(status))})`
  );

const AGE_UNSERVED = "the reading came without its age";
const COVERED = "Read live, and the reading covered all of this part.";
const SEES_NOTHING =
  "This part was asked, but gave no data. It may be switched off, not set up, or unable to read its source.";
const UNGRADED =
  "Answered live with a report this page does not score. It says neither that the part is healthy nor that it is broken.";
const NOT_SHARED =
  "This reading is not shared with this workspace. The other parts are unaffected.";

/** One word for every door: this page asked none of them. */
const NOT_ASKED: StatusWords = {
  label: "Built, not read",
  meaning:
    "Built to answer when an operator or an agent asks. This page did not ask, so its state now is not known here.",
};
const ANSWERS_WHEN_ASKED = "Answers when an operator or an agent asks";

const READ_ERROR_CAUSE: Readonly<Record<string, string>> = {
  coord_timeout: "the reading timed out",
  coord_unreachable: "the coordination service could not be reached",
  coord_tool_failed: "the part failed to answer",
  malformed_verdict: "the answer could not be understood",
};

/** Console pages whose own names are internal words. */
const CONSOLE_PAGE: Readonly<Record<string, string>> = {
  "Prompt documents": "Goals and rules",
  "Work units": "Work",
  Gates: "Waiting points",
  CI: "Test runs",
};

/** Plan badges whose console words are internal ones. */
const PLAN_BADGE: Readonly<Record<string, string>> = {
  Vetted: "Reviewed",
  "Vetted (unattested)": "Reviewed, unconfirmed",
  Partial: "Partly done",
  Superseded: "Replaced",
  Obsolete: "Dropped",
  Archived: "Closed",
};

/** The kinds of place a change is deployed to (coord's `surface`). */
const SURFACE: Readonly<Record<string, string>> = {
  ecs: "Cloud service",
  vercel: "Website",
  npm: "Package",
  github_releases: "Installer",
};

export const presentedWords: TwinWords = {
  parts: {
    name: (id) => presentedPart(id).name,
    sentence: (id) => presentedPart(id).sentence,
    // The names carry their own capitals.
    nameClassName: "",
    indexCount: (count) =>
      `All ${count} parts this page lists, by name, with their status.`,
  },

  status: {
    words: {
      implemented: { label: "Live", meaning: COVERED },
      partial: {
        label: "Live, incomplete",
        meaning:
          "Read live, but the reading did not cover all of this part, or did not say how much it covered.",
      },
      served: { label: "Live, ungraded", meaning: UNGRADED },
      blind: { label: "No data seen", meaning: SEES_NOTHING },
      error: {
        label: "Read failed",
        meaning:
          "The live reading failed, or came back without this part. The failure is shown instead of a made-up result.",
      },
      "not-served": {
        label: "No live reading",
        meaning:
          "This page expects a live reading here, but the coordination service does not offer one. Nothing was read.",
      },
      interactive: NOT_ASKED,
      unprobed: {
        label: "Built, unchecked",
        meaning:
          "Listed as built by this page's own list. Nothing here checks that live.",
      },
      planned: { label: "Planned", meaning: "Planned, not built yet." },
      "not-built": {
        label: "Not built",
        meaning: "Known to be missing. Nothing has been built for it yet.",
      },
      restricted: { label: "Not shared", meaning: NOT_SHARED },
      probing: {
        label: "Reading…",
        meaning: "The live reading is being made now.",
      },
      unknown: {
        label: "UNKNOWN",
        meaning:
          "There is no current reading, so the state is not known. That is not a failure of the part itself.",
      },
    },
    interactive: {
      "ask-the-twin": NOT_ASKED,
      "ask-the-twin-system-tenant": NOT_ASKED,
      "delivery-tab": NOT_ASKED,
      "not-on-this-page": NOT_ASKED,
    },
    unknownBecause: (reason) =>
      `${reason}, so there is no current reading and the state is not known. That is not a failure of the part itself.`,
    unknownBesideOwnRead: (reason) =>
      `${reason}, so this page has no status for this part; the Summary above is this panel's own reading.`,
    noReadingHeld: "there is no live reading",
    findings: {
      implemented: COVERED,
      blind: SEES_NOTHING,
      served: UNGRADED,
      restricted: NOT_SHARED,
    },
    partialFinding: (gradesCoverage) =>
      gradesCoverage
        ? "Read live, but the reading did not cover all of this part."
        : "Read live, but the reading did not say how much it covered.",
    errorFinding: (token) => {
      if (token === undefined) {
        return "The live reading came back without this part.";
      }
      const cause = READ_ERROR_CAUSE[token];
      return `The live reading failed${cause ? `: ${cause}` : ""}.`;
    },
    current: (finding) => finding,
    lastAnswer: (httpSuffix, finding) =>
      `The latest live reading failed${inWords(httpSuffix)}, so this is the last answer, not a current status. ${finding}`,
    ownReadPointer: "the Summary above is this panel's own reading.",
    access: {
      // What the page is meant to do, not what the last attempt did.
      live: "Meant to be read live",
      "live-system-tenant": "Meant to be read live",
      "not-served": "No live reading",
      claim: "From this page's own list",
      "ask-the-twin": ANSWERS_WHEN_ASKED,
      "ask-the-twin-system-tenant": ANSWERS_WHEN_ASKED,
      "delivery-tab": "Look up one piece of work in the Delivery tab",
      "not-on-this-page": ANSWERS_WHEN_ASKED,
    },
  },

  reading: {
    age,
    ageUnserved: AGE_UNSERVED,
    ageTitle: "How old the reading was when this page read it.",
    bucketAge: (ageWhenRead) => `one group in it was ${ageWhenRead}`,
    bucketAgeFact: (text) => `${text} (one group in it)`,
    bucketAgeTitle:
      "The age of the group of readings its result comes from. Other groups may be older.",
    coverage: (ratio) =>
      ratio === "—" ? "coverage not stated" : `covers ${ratio}`,
    coverageTitle: "How much of this part the reading covered.",
    trust: (ratio) =>
      ratio === "—" ? "no trust rating" : `trust rating ${ratio}`,
    trustTitle:
      "How far this reading can be relied on, as the coordination service rates it.",
  },

  probe: {
    restricted:
      "the coordination service does not share the twin's live readings with this workspace",
    unread: (httpSuffix) =>
      `the live reading could not be fetched${inWords(httpSuffix)}`,
    latestFailed: (tail) => `the latest live reading failed${inWords(tail)}`,
    notMade: (cause) =>
      `the live reading could not be made${cause ? `: ${cause}` : ""}`,
    notMadeCause: {
      coord_unavailable: "the coordination service could not be reached",
      catalog_unavailable: "its list of live readings could not be fetched",
    },
    unanswered: (online) =>
      online
        ? "no live reading has arrived, and none is under way"
        : "no live reading has arrived: this browser is offline",
    restrictedHeld:
      "the notice below rests on the last answer, not a current reading",
    indexUnread:
      "every part meant to be read live is UNKNOWN below; the others keep their own status",
    indexHeld: "the list below shows the last answer, not a current reading",
    mapHeld: (content) =>
      `${content}, are from the last answer, not a current reading`,
  },

  sources: {
    probe: "the coordination service's live reading",
    selfCheck: "the coordination service's self-check of the twin",
    appRegistry: "the list of apps agents can operate",
    appModels: "the agent program's model of its own interface",
    workUnits: "the coordination service's list of work",
    delivery: "the coordination service's delivery record",
    drawer: "this panel's own live reading",
  },

  selfCheck: {
    title: "What the twin found when it checked itself",
    age,
    reportAge: (text) => `report ${text} when read`,
    observability: "of the parts this check covers could be read",
    blind: (total) =>
      total === null
        ? "parts this check covers could not be read"
        : `of the ${total} parts this check covers could not be read`,
    honesty: "claims stronger than their evidence",
    staleEvidence: "of those, claims resting on out-of-date readings",
    staleAtDecision: "decisions made on out-of-date readings",
    // The report judges coord's sample of decisions as one more row.
    rowName: (id) =>
      id === "decision" ? "recorded decisions" : presentedPart(id).name,
    internal: "the self-check is shared only with Qontinui's own workspace",
    notServed: "the coordination service does not offer this self-check yet",
    failed: (httpSuffix) =>
      `the self-check could not be read${inWords(httpSuffix)}`,
    unread: "the self-check has not been read, and no reading is under way",
    noReport: "the coordination service returned no report",
    // The reason is free text someone upstream wrote.
    notObserved: (reason) =>
      reason === null
        ? "no self-check has been made yet"
        : "the coordination service returned no report",
    noNumber: "No number is shown, because none was measured.",
  },

  matrix: {
    countsLabel: "Parts answering now and parts listed as built",
    live: "read live and answering, in this workspace",
    notReadLive: (count, total) =>
      `; ${count} of ${total} parts are not read live here`,
    built: "parts listed as built (this page's own list, not checked live)",
    outsideCount: (served, restricted) =>
      `Also read live, outside that count: ${served} ungraded · ${restricted} not shared`,
    restrictedMeaning:
      "Not shared: these readings are not shared with this workspace.",
    probing: "reading…",
    notResponding: "Not answering:",
    unlisted: (ids) => ({
      before:
        ids.length === 1
          ? "1 more part can be read live, but this page does not list it yet."
          : `${ids.length} more parts can be read live, but this page does not list them yet.`,
      code: null,
      after: "",
    }),
    tiers: { 1: "Core parts", 2: "Supporting parts", 3: "Specialist parts" },
  },

  lifecycle: {
    intro:
      'Three linked twins follow every stage, from intent to what was learned. Only the "answering live" counts come from a live reading. The "listed as built" counts are this page\'s own list, not checked live.',
    segments: {
      live: "read live, answering",
      served: "read live, ungraded",
      restricted: "not shared",
      pending: "reading…",
      unknown: "meant to be read live, no reading (UNKNOWN)",
      silent: "meant to be read live, not answering",
      claim: "listed as built",
      unbuilt: "planned / not built",
    },
    liveCount: "answering live",
    probing: "reading…",
    twinLive: (live, graded) =>
      `${live} of the ${graded} meant to be read live and scored are answering`,
    twinNoneProbed: "nothing meant to be read live",
    twinServed: (count) => `${count} ungraded`,
    twinRestricted: "none shared",
    claims: (built, unbuilt) =>
      `${built} listed as built · ${unbuilt} planned / not built`,
    stageNoneProbed:
      "Nothing at this stage is meant to be read live. Every status here comes from this page's own list.",
    stageNoneAnswering:
      "No part meant to be read live at this stage is answering.",
    stageRestricted:
      "No live reading at this stage is shared with this workspace.",
    touchpointHeading: "Where a person steps in:",
    touchpoints: {
      intent:
        "The operator writes or approves the goals and rules. When an agent drafts a rule, the operator is told.",
      plan: "The few decisions only the operator may take. Agents write, review and rank the plans.",
      implement:
        "Questions, requests for permission, and sessions waiting for an answer.",
      verify:
        "Evidence an agent cannot gather itself. Automatic checks run without a person.",
      integrate:
        "The operator is told when an agent merges a change directly, which the rules allow only in stated cases. Every change is offered first to the queue that merges them.",
      release:
        "Only what the written rules reserve to the operator. The rollout itself is automatic.",
      operate: "Alarms that email a person. The twin does not read those yet.",
      learn:
        "Marking agents' decisions right or wrong. Those corrections show how well the intent twin matches what the operator wants.",
    },
    consoleHeading: "Where operators work on it:",
    consoleLink: (label) => CONSOLE_PAGE[label] ?? label,
    twins: {
      environment:
        "The system being built and run — code, dependencies, schema, infrastructure, releases and runtime health.",
      process:
        "The work in flight: pieces of work, what they wait for, agent sessions, test runs, the queue that merges changes, findings and the cost of the work.",
      intent:
        "What the operator wants: rules, goals, statements checked against the code, and the moments a person stepped in.",
    },
  },

  figures: {
    labels: {
      observed: "Answering now",
      coverage: "Coverage",
      staleness: "Oldest reading",
      honesty: "Claims beyond the evidence",
    },
    observed: (probed, total) =>
      `of the parts meant to be read live and scored; ${probed} of ${plural(total, "part")} are meant to be read live`,
    coverage: (answering) =>
      `how much each reading covered, on average over ${plural(answering, "answering part")}`,
    allLive: "live when read",
    allLiveDetail: (answering) =>
      answering === 1
        ? "the 1 answering part was read live"
        : `all ${answering} answering parts were read live`,
    oldestOf: (answering) => `the oldest of ${plural(answering, "reading")}`,
    bucketDated: (names, count) =>
      count === 1
        ? `the age of ${names} is that of one group in its reading`
        : `the ages of ${names} are each that of one group in the reading`,
    undated: ({ names, count, others, oldest }) => {
      const whose =
        count === 1
          ? `the reading of ${names} came without its age`
          : `the readings of ${names} came without their ages`;
      if (others === 0) return whose;
      if (oldest === null) {
        return `${whose}; the ${others === 1 ? "other was" : "others were"} read live`;
      }
      return `${whose}; the ${others === 1 ? "other" : "oldest of the others"} was ${oldest}`;
    },
    violations: (count) => (count === 0 ? "none found" : `${count} found`),
    judged: (judged, unjudged) =>
      `in ${plural(judged, "part")} the self-check judged` +
      (unjudged > 0 ? `; ${unjudged} more it could not judge` : ""),
    probeFed: (twins) =>
      `the first three figures of ${twins}, and the statuses of the parts meant to be read live below`,
    notProbed: "nothing in this twin is meant to be read live yet",
    noneAnswering:
      "no part of this twin that is meant to be read live is answering",
    noCoverage: "the parts that answered did not say how much they covered",
    onlyReports:
      "this twin's parts answered with reports this page does not score",
    notShared:
      "the coordination service does not share this twin's live readings with this workspace",
    notSelfChecked: "the self-check does not measure this twin yet",
    modelsNotSelfChecked: "the self-check does not cover interface models yet",
    noRunner:
      "the program that runs the agents is not connected, so this twin cannot be read",
    appRegistry: "the list of apps agents can operate",
    appModel: "the agent program's model of its own interface",
    runnerUnread: (what, httpSuffix) =>
      `${what} could not be read${inWords(httpSuffix)}`,
    runnerUnanswered: (what, online) =>
      online
        ? `${what} has not been read, and no reading is under way`
        : `${what} has not been read: this browser is offline`,
    noAppList: "the answer did not list any apps",
    apps: "apps agents can operate through the UI Bridge",
    noAppModel: "the answer held no model of the interface",
    noAppPages: "no interface pages are modelled yet",
    appPages:
      "pages of the agent program's own interface with a readable model",
    appModelsUndated: "the interface models carry no time they were made",
  },

  plans: {
    reading: "Reading the work the plans belong to…",
    readFrom: (units) =>
      `Plans come from ${plural(units, "piece of work", "pieces of work")} read from the coordination service.`,
    incompleteTitle: (reason) =>
      `The plan counts cover only the work that was read: ${reason}.`,
    movingIt: (count, incomplete) =>
      `${plural(count, "plan")} so far${incomplete ? ", in the work that was read" : ""}`,
    failed: (status) =>
      status === null
        ? "the list of work gave no readable answer"
        : `the list of work could not be read (${failureCause(status)})`,
    stoppedAnswering: (pages) =>
      `the list of work stopped answering after ${pages}`,
    pageCap: (pages) =>
      `the reading stopped at its limit of ${pages}, before the end of the list`,
    stalled: "the list repeated a page, so the reading stopped early",
    onePage: "only the first page could be read, so later work is missing",
    unread: "the list of work has not been read, and no reading is under way",
    badge: (label) => PLAN_BADGE[label] ?? label,
    noUnit: "No work recorded",
    noUnitTitle: "The list of work has no entry for this plan.",
    unitUnreadTitle:
      "This plan was not in the work that was read, and that reading was incomplete, so its status is unknown.",
    noneTied: "No plan is tied to these parts.",
    noneFound:
      "No plan was found in the work that was read — the read was incomplete, so plans may be missing.",
    noneUnfinishedFound:
      "No unfinished plan was found in the work that was read — the read was incomplete, so some may be missing.",
  },

  drawer: {
    liveEnvelope: "About this reading",
    retainedEnvelope: "About this reading, as last made",
    report: "This part answered with a report this page does not score.",
    // The report itself is the operator's alone.
    reportBelow: "",
    ownFailed: (_noun, tail) =>
      `This panel's own reading failed${inWords(tail)}. The status below comes from another reading.`,
    ownUnanswered: (online) =>
      online
        ? "This panel's own reading has not arrived, and none is under way."
        : "This panel's own reading has not been made: this browser is offline.",
    ownInFlight: "This panel's own reading is being made…",
    ownEmpty: () => "This panel's own reading came back empty.",
    probeFailed: (httpSuffix) =>
      `The latest live reading failed${inWords(httpSuffix)}.`,
    noEnvelope: (held) =>
      held
        ? "The last answer did not say how far it can be relied on."
        : "The live reading did not say how far it can be relied on.",
    plannedIn: "The plan behind it",
  },

  verdict: {
    // Each follows "{Name}: ", so none holds a colon of its own.
    drift: (driftClass) => {
      switch (driftClass) {
        case "none":
        case "ok":
        case "in_sync":
          return "in step, what is there matches what was declared";
        case "pending":
        case "in_flight":
          return "a change is under way";
        case "divergent":
          return "in conflict, the records of it contradict each other";
        case "in_place":
        case "in_place_change":
          return "changed directly, not through its declared source";
        case "active_negation":
          return "at risk, applying what was declared would remove settings in use";
        case "benign_add":
          return "something extra is there, and it conflicts with nothing";
        // The outside services' allowance of requests.
        case "nominal":
          return "within its limit";
        case "burning":
          return "on course to use up its limit";
        case "cooling_down":
          return "paused for now, an outside service asked it to slow down";
        case "exhausted":
          return "its limit is used up, or almost";
        case "stale":
          return "behind, an older version is running";
        case "rolled_back":
          return "moved back from the declared version";
        case "degraded":
          return "below its target, but still working";
        case "unavailable":
          return "down, something it needs is gone";
        case "unknown":
          return "unknown, it could not be read for this workspace";
        default:
          return "in a state this page has no plain words for yet";
      }
    },
    headline: (name, drift) => `${name}: ${drift}.`,
    trust: ({ coverage, credibility, age: readAge, bucket }) => {
      const covered =
        coverage === null
          ? "did not say how much it covered"
          : `covered ${coverage} of it`;
      const trusted =
        credibility === null
          ? "came without a trust rating"
          : `with a trust rating of ${credibility}`;
      const reading = `The reading ${covered}, ${trusted}`;
      if (readAge === null) {
        return `${reading}; ${AGE_UNSERVED}, so its age is UNKNOWN.`;
      }
      return `${reading}, and ${bucket ? "one group in it was" : "was"} ${readAge} when read.`;
    },
    release: (_target, inSync) =>
      inSync
        ? "The declared version is running."
        : "The declared version is not running.",
    schemaHead: () => null,
    ecosystems: () => null,
    facts: {
      drift: null,
      credibility: "Trust rating",
      age: "Age when read",
      source: null,
      effect: null,
    },
  },

  delivery: {
    heading: "Has it landed?",
    intro:
      "Enter the recorded name of a piece of work, written with hyphens and no spaces, to see whether it landed: its status, each pull request made for it, and where it is running. An agent gets the same answer, with its age.",
    loading: "Looking it up…",
    failed: (tail) => `The delivery record could not be read${inWords(tail)}.`,
    badge: (outcome) => {
      switch (outcome) {
        case "closed":
          return "Closed";
        case "landed":
          return "Landed";
        case "not-landed":
          return "Not landed";
        case "landed-not-recorded":
          return "Landed, not recorded";
        case "in-flight":
          return "In flight";
        case "disagreement":
        case "diverged":
          return "Records disagree";
        case "unknown":
          return "Unknown";
        case "unclassified":
          return "Not classified";
      }
    },
    sentence: (outcome) => {
      switch (outcome) {
        case "closed":
          return "This work was replaced or dropped.";
        case "landed":
          return "It has landed.";
        case "not-landed":
          return "Not everything has landed, and the record does not claim it has.";
        case "landed-not-recorded":
          return "The changes have landed; the record does not say so yet.";
        case "in-flight":
          return "Work is under way.";
        case "disagreement":
        case "diverged":
          return "The record says it shipped, but its pull requests do not show that.";
        case "unknown":
          return "Whether it landed is not known.";
        case "unclassified":
          return "The record is in a state this page has no plain words for yet.";
      }
    },
    subclass: () => null,
    anchor: () => "Work",
    statusLabel: () => "Status",
    registered: "On record",
    cited: (count) => plural(count, "pull request"),
    noneCited: () => "No pull request found.",
    citationsUnread: "The pull requests could not be read.",
    noneCitedClause: "no pull request found",
    unmerged: (count) => `${count} not merged yet`,
    mixed: "some merged and some not",
    retired: (count) => `${count} closed without merging`,
    citationsHeading: "Pull requests",
    noNumber: "(no number)",
    citationState: {
      merged: "merged",
      retired: "closed without merging",
      unmerged: "not merged",
    },
    retiredTitle:
      "Closed without merging. This piece of work no longer waits for it.",
    deployHeading: "Where it is running",
    surface: (raw) => SURFACE[raw ?? ""] ?? "Other place",
    targetKind: "Place it runs",
    targetState: (inSync) => {
      if (inSync === null) return "not known";
      return inSync ? "declared version running" : "different version running";
    },
    targetClass: (_raw, inSync) => {
      if (inSync === null) return "not known";
      return inSync
        ? "the declared version is running"
        : "a different version is running";
    },
  },

  catalog: {
    heading: "What an agent can ask",
    loading: "Reading the list…",
    failed: (tail) => `The list could not be read${inWords(tail)}.`,
    unavailable: () =>
      "The coordination service is unavailable, so the list cannot be read right now.",
    empty: "No part was reported as one an agent can ask.",
    intro: (parts) =>
      `An agent can ask ${parts} of these parts for a reading itself. Operators see the list of tools here.`,
  },

  uiBridgeWithheld:
    "Operators inspect the interface models behind the UI Bridge app twin here. The app names, page names and live window pictures it shows are not shown in presentation mode; the Twin map carries the app twin's summary.",
};
