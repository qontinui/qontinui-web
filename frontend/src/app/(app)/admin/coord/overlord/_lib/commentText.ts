/**
 * The comment that an answer becomes: every later run reads it. In the text "you"
 * would be that run, so the person is always "the operator".
 */

import type { FollowUpResult } from "@/lib/api/operations/overlordActivity";
import type { Entry, NewComment } from "../_rules/_lib/ruleModel";
import { ANSWERS, type AnswerId } from "./correction";
import { shortId } from "./lineWords";
import { forYou, type Line } from "./lists";
import { shortened } from "./words";

const LONGEST_NAME = 70;
const LONGEST_OPENING = 100;

/** The session as the comment names it: by what it was about. */
function sessionInWords({ session: { title, id, coord_id } }: Line): string {
  if (title) return `“${shortened(title, LONGEST_NAME)}”`;
  const known = id ?? coord_id;
  return known ? `Session ${shortId(known)}` : "A session";
}

const FOLLOW_UP: Record<FollowUpResult, string> = {
  done: "had a follow-up, which the overlord did",
  handed_on: "had a follow-up, which the overlord handed on",
  open: "had a follow-up, which stayed open",
  already_done: "had a follow-up, which was done already",
  unreadable: "had a follow-up, which could not be read",
  not_recorded: "had a follow-up; what became of it was not recorded",
};

/** What the overlord had said about the session. */
function wasJudged({ answer, finish, result }: Line): string {
  if (result !== null) return FOLLOW_UP[result];
  switch (answer) {
    case "E":
      return finish === "done"
        ? "was marked finished"
        : "was judged to have nothing left to do";
    case "A":
      return "was judged to have work left";
    case "B":
      return "was left to the operator";
    case "U":
      return "was called unreadable";
  }
}

/** What it did and what is right, in the one sentence that stands for the comment. */
function titleOf(line: Line, answer: AnswerId, words: string): string {
  const session = sessionInWords(line);
  const judged = `${session} ${wasJudged(line)}`;
  switch (answer) {
    case "work_left":
      return `${judged}, but it still had work to do.`;
    case "needs_you":
      return `${judged}, but it needed a decision from the operator.`;
    case "finished":
      return `${judged}, but it was finished.`;
    case "decides_itself":
      return `${judged}, but it could have decided this itself.`;
    case "readable":
      return `${judged}, but it could have been read.`;
    case "message_wrong":
      return `${session} got a message that was wrong.`;
    case "message_unwanted":
      return `${session} got a message, but should not have got one.`;
    case "next_step_wrong":
      return `${judged}. That was right, but what the overlord did next was wrong.`;
    case "something_else":
      return `${session}: ${shortened(words, LONGEST_OPENING)}`;
  }
}

/** Its title only repeats the words, so it changes with them. */
export function quotesWords({ kind, title, words }: Entry): boolean {
  const said = words[0]?.text;
  return (
    kind === "general" &&
    !!said &&
    title.endsWith(`: ${shortened(said, LONGEST_OPENING)}`)
  );
}

/** The page's words about the line, said to a run instead of to the operator. */
function toldToARun(sentence: string): string {
  return sentence
    .replace(/\byours?\b/gi, "the operator's")
    .replace(/\byou\b/gi, "the operator");
}

/** What the line said. A question to the operator stands there as it was put. */
function saidOf(line: Line): string {
  const asked = forYou(line)
    ? line.questions.flatMap(({ text }) => (text ? [`“${text}”`] : []))
    : [];
  return asked.length > 0 ? asked.join(" ") : toldToARun(line.sentence);
}

/** What happened, for a run that reads the comment later. */
function happened(line: Line): string {
  const session = line.session.title
    ? `the session ${sessionInWords(line)}`
    : sessionInWords(line);
  const judged = `The overlord looked at ${session}. It ${wasJudged(line)}: ${saidOf(line)}`;
  return line.message?.text
    ? `${judged}\nIt wrote to the session, in short: ${line.message.text}`
    : judged;
}

/** The comment that tells every later run how to decide such a case. */
export function commentFor(
  line: Line,
  answer: AnswerId,
  /** What the operator wrote, word for word; "" when they wrote nothing. */
  words: string,
  /** The rules that decided, where the run wrote them down. */
  rules: string[]
): NewComment {
  return {
    kind: ANSWERS[answer].kind,
    words,
    title: titleOf(line, answer, words),
    happened: happened(line),
    right: ANSWERS[answer].lesson,
    rules,
    session: line.session.id,
    decision: line.id,
  };
}
