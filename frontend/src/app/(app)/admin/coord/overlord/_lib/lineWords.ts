/** What one line of the Activity page says. */

import type {
  ActivityCheck,
  ActivityLine,
  ActivityMessage,
  ActivityOwnWork,
  ActivityQuestion,
  ActivitySession,
  FollowUpResult,
} from "@/lib/api/operations/overlordActivity";
import { sessionHref as hrefOfId } from "../_shared/links";
import type { Look } from "./decisionRecord";
import { forYou, isUnasked, leftAQuestion, type Line } from "./lists";
import { NOT_KNOWN, clock, counted, onDay, upperFirst } from "./words";

/** The first characters of an id: enough to tell sessions apart. */
export function shortId(id: string): string {
  return id.slice(0, 8);
}

export function sessionName(session: ActivitySession): string {
  const id = session.id ?? session.coord_id;
  return session.title ?? (id ? `Session ${shortId(id)}` : "Session not known");
}

/** The page that opens the session, or null when the record names none. */
export function sessionHref(session: ActivitySession): string | null {
  const id = session.id ?? session.coord_id;
  return id && hrefOfId(id);
}

/** The question to you that a line shows: the first one that could be read. */
export function firstQuestion(line: Line): ActivityQuestion | null {
  if (!forYou(line) && !leftAQuestion(line)) return null;
  return (
    line.questions.find((q) => q.text !== null) ?? line.questions[0] ?? null
  );
}

/** What was asked, written to the session or decided, in one sentence. */
export function lineSentence(line: Line): string {
  const question = firstQuestion(line)?.text;
  if (question) {
    const others = line.questions.length - 1;
    return others > 0 ? `${question} (and ${others} more)` : question;
  }
  const message = line.group === "messages" && line.message?.text;
  return message ? `Wrote: ${message}` : line.sentence;
}

const CAME_OF_IT: Record<ActivityMessage["came_of_it"], string> = {
  went_on: "went on",
  no_change: "no change",
  queued: "not delivered yet",
  waiting: "waiting for its answer",
  not_recorded: "what followed is not recorded",
};

/** How the work stands that the run did in the session itself. */
function ownWorkWords(work: ActivityOwnWork | null): string {
  if (work === null) return "the record does not say what is left";
  if (work.open > 0) return `${work.open} still open`;
  return work.watched > 0 ? `${work.watched} handed on` : "all settled";
}

const ONLY_A_NOTE = "only a note: nobody moves it";

const MOVED_BY: Record<NonNullable<ActivityLine["moves"]>, string> = {
  gate: "a gate starts it",
  note: ONLY_A_NOTE,
  nobody: "nobody moves it",
  answer: "no longer waits for you",
};

const FINISH: Record<NonNullable<ActivityLine["finish"]>, string> = {
  done: "marked finished",
  held_back: "not marked finished: the closing check held it back",
  unread: "not marked finished: not everything could be read",
  already: "was marked before",
  changed: "not marked finished: the session had changed",
  not_marked: "not marked finished",
};

const FOLLOW_UP_WORDS: Record<FollowUpResult, string> = {
  done: "done",
  handed_on: "handed on",
  open: "still open",
  already_done: "nothing was left to do",
  unreadable: "could not be read",
  not_recorded: "the record does not say",
};

/** Since when it waits for you, or why that is not known. */
function waitsWords(line: Line, now: number): string {
  if (isUnasked(line)) return "no question on record";
  const question = firstQuestion(line);
  if (!question?.text) return "the question could not be read";
  return question.since
    ? `waits since ${clock(question.since, now)}`
    : "waits for you";
}

/** What came of it; null when the heading of the list says it already. */
export function outcomeWords(line: Line, now: number): string | null {
  switch (line.group) {
    case "needs_you":
    case "may_need_you":
      return waitsWords(line, now);
    case "messages":
      return CAME_OF_IT[line.message?.came_of_it ?? "not_recorded"];
    case "went_on":
      return ownWorkWords(line.own_work);
    case "work_left":
      return line.moves ? MOVED_BY[line.moves] : "not known who moves it";
    case "finished":
      return FINISH[line.finish ?? "not_marked"];
    case "follow_ups":
      if (leftAQuestion(line)) return waitsWords(line, now);
      return line.result === "open" && line.moves === "note"
        ? ONLY_A_NOTE
        : FOLLOW_UP_WORDS[line.result ?? "not_recorded"];
    case "unreadable":
      return null;
  }
}

/** What a look answered and did, for the list of earlier looks. */
export function lookWords(look: Look): string {
  const { answer, followUp, finish } = look;
  if (answer === "B") return "needed you";
  if (followUp !== null) return `follow-up, ${FOLLOW_UP_WORDS[followUp]}`;
  switch (answer) {
    case "E":
      return finish === null ? "nothing left" : FINISH[finish];
    case "A":
      if (look.wentOn) return "work left, and it went on by itself";
      return look.told
        ? "work left, and it told the session to go on"
        : "work left";
    case "U":
      return "could not be read";
    case null:
      return `answer ${NOT_KNOWN}`;
  }
}

/** "Marked finished. Last look 13:59." */
export function outcomeAndTime(line: Line, now: number): string {
  const outcome = outcomeWords(line, now);
  const looked = `Last look ${clock(line.at, now)}.`;
  return outcome ? `${upperFirst(outcome)}. ${looked}` : looked;
}

const TAB = {
  closed: "Its tab was closed already.",
  open: "Its tab was open when it was judged.",
};

/** Where the session was judged and where it worked, as far as it is recorded. */
export function whereWords(
  { computer, tab }: Line,
  repositories: readonly string[]
): string | null {
  const words = [
    computer && `Judged on the computer ${computer}.`,
    repositories.length > 0 && `It worked in ${repositories.join(", ")}.`,
    tab && TAB[tab],
  ];
  return words.filter(Boolean).join(" ") || null;
}

/** What the daily check found out about the finish, and how sure that is. */
export function checkWords(check: ActivityCheck, now: number): string {
  const { wrong, missed, items, unverified } = check;
  const when = onDay(check.at, now);
  if (!wrong && items > 0 && unverified === items) {
    return `${upperFirst(when)} the daily check could not find out whether it was right: it could verify nothing.`;
  }
  const unsure =
    unverified > 0
      ? `; ${unverified} of ${counted(items, "item", "items")} could not be verified`
      : "";
  return wrong
    ? `Found wrong ${when}${unsure}. ${missed ?? "What it had overlooked is not recorded."}`
    : `Checked and found right ${when}${unsure}.`;
}
