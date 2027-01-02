/**
 * The first line of the Rules page: is something held up until you act, what
 * changed, and do the runs follow the rules as the page shows them. Pure.
 *
 * Red means that a change you asked for is held up, and only that. Amber means that
 * the page cannot know, or that runs read an older text; the bright part says why.
 */

import type { HealthStripLevel } from "@/components/console";
import type {
  NoRuleCase,
  OverlordActivity,
} from "@/lib/api/operations/overlordActivity";
import { WINDOW_WORDS } from "../../_lib/stateLine";
import {
  ago,
  clock,
  counted,
  onDay,
  shortened,
  sinceWords,
  timeOf,
} from "../../_lib/words";
import type { ChangesSince } from "../../_rules/_hooks/useChangesSince";
import type { NotReadYet } from "../../_rules/_hooks/useNotReadYet";
import type { DocumentView } from "../../_rules/_hooks/useOverlordDocument";
import { dateInWords } from "../../_rules/_lib/dates";
import { lastVersionRead } from "../../_rules/_lib/readByRuns";
import type { Entry } from "../../_rules/_lib/ruleModel";
import { wasRejected, wentIntoRule } from "../../_rules/_lib/suggestions";
import { atTime } from "../../_shared/atTime";
import type { ActivityView } from "../../_shared/useActivity";

export interface StateLine {
  level: HealthStripLevel;
  /** The bright part, in whole sentences. */
  headline: string;
  /** The rest of them. */
  detail: string[];
}

const READING = "Reading what the runs read…";

/** One sentence of the line. */
interface Said {
  words: string;
  /** Something that the page cannot know, or that is not as it should be. */
  doubt?: boolean;
  news?: boolean;
}

/** What the page knows: each part as the page itself has it. */
export interface Known {
  rules: Pick<
    DocumentView,
    "state" | "error" | "entries" | "changedAt" | "readAt"
  >;
  /** The rules for which you asked for a change that no session has taken. */
  waiting: readonly Entry[];
  /** Where the session of such a request stands could not be read. */
  requestsUnknown: boolean;
  /** What the runs did; `failed` when the newest read of it did. */
  use: Pick<ActivityView, "activity" | "failed">;
  notRead: Pick<NotReadYet, "state" | "ids">;
  cases: readonly NoRuleCase[];
  changes: Pick<ChangesSince, "state" | "changes" | "writtenDown">;
  /** The end of the last visit. */
  since: string | null;
}

/** The server lists so many runs, and so many cases. */
const MOST = 200;

/** Stands behind what would be another number if a record is missing. */
export const inWhatWasRead = ({ complete }: OverlordActivity): string =>
  complete ? "" : ", in what could be read";

/** Did any run record whether it met a case without a rule? */
function casesKnown({ runs, no_rule }: OverlordActivity): boolean {
  return no_rule.length > 0 || lastVersionRead(runs, "rule") !== null;
}

/** Since when a change counts as news: your last visit, unless the rules are younger. */
export function sinceWhen(
  { writtenDown }: Pick<ChangesSince, "writtenDown">,
  since: string,
  now: number
): string {
  return writtenDown
    ? `the rules were written down ${onDay(writtenDown, now)}`
    : sinceWords(since, now);
}

/** The day on which a rule was last written, changed or deleted; "": nothing says. */
function lastChangedOn(entries: readonly Entry[]): string {
  const days = entries
    .filter(
      (e) => e.state !== "suggested" && !wasRejected(e) && !wentIntoRule(e)
    )
    .map(({ changed, date }) => changed?.date || date);
  return days.sort().at(-1) ?? "";
}

/** What changed since the last visit, or on the first one when a rule last did. */
function changesSay(
  { changes: { state, changes, writtenDown }, since, rules }: Known,
  now: number
): Said[] {
  if (since === null) {
    const day = lastChangedOn(rules.entries);
    const on = day && dateInWords(day, new Date(now));
    return on ? [{ words: `The rules last changed on ${on}.` }] : [];
  }
  if (state === "idle" || state === "loading") return [];
  const when = sinceWhen({ writtenDown }, since, now);
  if (state === "failed") {
    return [{ words: `What changed since ${when} is not known.`, doubt: true }];
  }
  if (changes.length === 0)
    return [{ words: `No rule changed since ${when}.` }];
  const agents = changes.filter((c) => c.byAgent).length;
  const share =
    agents < changes.length ? `${agents} ` : agents > 1 ? "all " : "";
  const by =
    agents === 0 ? "" : `, ${share}by ${agents === 1 ? "an agent" : "agents"}`;
  const changed = counted(changes.length, "rule", "rules");
  return [{ words: `${changed} changed since ${when}${by}.`, news: true }];
}

/** Why it is not known whether runs follow the rules: none recorded what it read. */
function notRecorded(activity: OverlordActivity): string {
  const readable = inWhatWasRead(activity);
  if (activity.runs.length === 0) {
    return `Not known whether runs follow these rules: there was no run in the last ${WINDOW_WORDS[activity.hours]}${readable}.`;
  }
  return casesKnown(activity)
    ? `Not known yet whether runs follow these rules: no run has recorded it so far${readable}.`
    : `Not known yet: whether runs follow these rules, and which cases had no rule. No run has recorded it so far${readable}.`;
}

/** Do the runs follow the rules as the page shows them? */
function runsSay(
  activity: OverlordActivity,
  { state, ids }: Pick<NotReadYet, "state" | "ids">,
  changedAt: string | null
): Said {
  const { runs, complete } = activity;
  const readable = inWhatWasRead(activity);
  const doubt = (words: string): Said => ({ words, doubt: true });

  if (state === "none") return doubt(notRecorded(activity));
  if (state === "failed") {
    return doubt(
      "Not known whether runs follow these rules: the version that they read could not be read."
    );
  }
  if (state !== "ready") return doubt(READING);

  if (ids.size > 0) {
    const changed = timeOf(changedAt) ?? 0;
    const since = runs.filter(
      ({ at, rules }) => rules !== null && (timeOf(at) ?? 0) > changed
    ).length;
    const what = `${counted(ids.size, "change is", "changes are")} not in use yet${readable}`;
    if (since === 0) {
      const them = ids.size > 1 ? "them" : "it";
      return {
        words: `${what}: the next run reads ${them}.`,
        doubt: !complete,
      };
    }
    const those = since === 1 ? "the one run" : `the ${since} runs`;
    return doubt(`${what}: ${those} since then read an older text.`);
  }

  // From the first run on that read the rules as they stand now.
  const newest = lastVersionRead(runs, "rule");
  const since = runs.slice(
    0,
    runs.findLastIndex((r) => r.rules === newest) + 1
  );
  const n = since.length;
  const silent = since.filter(({ rules }) => rules === null).length;
  const older = since.filter(({ rules }) => rules !== newest).length - silent;
  const when = `since the last change${readable}`;
  if (older > 0)
    return doubt(`${older} of ${n} runs ${when} read an older text.`);
  if (silent > 0) {
    const others = silent === 1 ? "the other" : "the others";
    return doubt(
      `Followed by ${n - silent} of ${n} runs ${when}; ${others} did not record it.`
    );
  }
  const all =
    n === 1
      ? "the one run"
      : n === 2
        ? "both runs"
        : n >= MOST
          ? `each of the newest ${n} runs`
          : `all ${n} runs`;
  return { words: `Followed by ${all} ${when}.`, doubt: !complete };
}

/** No case, where at least one run recorded whether it met any. */
const noCase = (activity: OverlordActivity): string =>
  `No case is left without a rule${inWhatWasRead(activity)}.`;

/** What stands above the list of the cases without a rule. */
export function casesSentence(
  cases: readonly NoRuleCase[],
  { activity, failed }: Pick<ActivityView, "activity" | "failed">
): string {
  if (activity === null) {
    return failed
      ? "The cases without a rule could not be read."
      : "Reading the cases without a rule…";
  }
  if (cases.length === 0) {
    return casesKnown(activity)
      ? noCase(activity)
      : `Not known yet: no run has recorded so far whether a case had no rule${inWhatWasRead(activity)}.`;
  }
  return [
    "No rule fitted these cases, so a run decided them by its own judgement.",
    activity.complete ||
      "Some of the records could not be read: there may be more.",
    activity.no_rule.length < MOST || `Only the newest ${MOST} are known.`,
  ]
    .filter((words) => words !== true)
    .join(" ");
}

/** The cases without a rule; nothing where no run has recorded any. */
function casesSay(
  activity: OverlordActivity,
  cases: readonly NoRuleCase[]
): Said[] {
  const { complete, no_rule } = activity;
  const [newest] = cases;
  if (newest === undefined) {
    return casesKnown(activity) ? [{ words: noCase(activity) }] : [];
  }
  const least = complete && no_rule.length < MOST ? "" : "At least ";
  const which = cases.length > 1 ? ", the newest" : "";
  const what = counted(cases.length, "case", "cases");
  const missing = shortened(newest.missing, 120);
  return [{ words: `${least}${what} had no rule${which}: “${missing}”` }];
}

/** What the records say about the rules. */
function recordsSay(
  { rules, use, notRead, cases }: Known,
  now: number
): Said[] {
  const { activity, failed } = use;
  if (activity === null) {
    return [
      {
        words: failed
          ? "Not known whether runs follow these rules, or which cases had no rule: the records could not be read."
          : READING,
        doubt: true,
      },
    ];
  }
  const said = [
    runsSay(activity, notRead, rules.changedAt),
    ...casesSay(activity, cases),
  ];
  const [last] = activity.runs;
  if (last) said.push({ words: `Last run ${ago(last.at, now)}.` });
  if (!activity.complete) {
    said.push({
      words: activity.gap ?? "Some of the records could not be read.",
    });
  }
  if (failed) {
    const time = clock(activity.read_at, now);
    const words = `What the runs did could not be read again since ${time}.`;
    said.push({ words, doubt: true });
  }
  return said;
}

const UNREAD: Record<Exclude<DocumentView["state"], "ready">, string> = {
  loading: "Reading the rules…",
  failed: "Not known whether something is held up.",
  absent: "This project has no rules for the overlord.",
};

function heldUp({ rules, waiting }: Known, now: number): string {
  const n = waiting.length;
  if (n > 0) {
    const change = n === 1 ? "the change" : "the changes";
    return `${counted(n, "rule waits", "rules wait")} for you: no session has taken ${change} you asked for yet.`;
  }
  return rules.error === null
    ? "Nothing is held up."
    : `Not known since ${clock(rules.readAt, now)}. Nothing was held up then.`;
}

function suggestionsWait(entries: readonly Entry[]): string {
  const n = entries.filter((e) => e.state === "suggested").length;
  return n === 0
    ? ""
    : `${counted(n, "suggestion waits", "suggestions wait")} for your yes or no; until then today's rules hold.`;
}

export function stateLine(known: Known, now: number): StateLine {
  const { rules, waiting, requestsUnknown } = known;
  if (rules.state !== "ready") {
    return { level: "amber", headline: UNREAD[rules.state], detail: [] };
  }
  const stale = rules.error !== null;
  const said = [...changesSay(known, now), ...recordsSay(known, now)];
  if (requestsUnknown) {
    const words =
      "Not known whether a session has taken the change you asked for.";
    said.unshift({ words, doubt: true });
  }
  if (stale) {
    const words = `The last refresh failed: this is how the rules stood ${atTime(rules.readAt, now)}.`;
    said.unshift({ words });
  }
  const red = waiting.length > 0;
  // When the line is red, why it would be amber is not what you look for first.
  const bright = ({ doubt, news }: Said) => news || (doubt && !red);
  const wordsOf = (some: readonly Said[]) => some.map(({ words }) => words);
  return {
    level: red
      ? "red"
      : stale || said.some(({ doubt }) => doubt)
        ? "amber"
        : "green",
    headline: [
      heldUp(known, now),
      suggestionsWait(rules.entries),
      ...wordsOf(said.filter(bright)),
    ]
      .filter(Boolean)
      .join(" "),
    detail: wordsOf(said.filter((s) => !bright(s))),
  };
}
