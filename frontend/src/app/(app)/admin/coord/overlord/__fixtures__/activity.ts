/** Made-up answers of the activity read, for the tests of these pages and for the crawl. */

import { leftAQuestion } from "../_lib/lists";
import type {
  ActivityCheck,
  ActivityGroup,
  ActivityLine,
  ActivityPart,
  ActivityQuestion,
  ActivityUse,
  FollowUpResult,
  OverlordActivity,
  WrongFinish,
} from "@/lib/api/operations/overlordActivity";

/** Monday, 4 January 2027, 14:05 on the clock of whoever runs the test. */
export const NOW = new Date(2027, 0, 4, 14, 5).getTime();

const numbered = (start: string) => (n: number) =>
  `${start}-${String(n).padStart(12, "0")}`;
export const sessionId = numbered("0190aaaa-0000-7000-8000");
export const decisionId = numbered("c1a0de00-0000-4000-8000");
export const questionId = numbered("9a000000-0000-4000-8000");

/** Line number `n` is the newest look at session `n`; `over` changes some of it. */
type MakeLine = (n: number, over?: Partial<ActivityLine>) => ActivityLine;

/** Lines and answers as they stand at the time `now`, in milliseconds. */
export function madeUp(now: number) {
  const minutesAgo = (minutes: number): string =>
    new Date(now - minutes * 60_000).toISOString();

  /** A finish, `n` minutes ago. */
  const activityLine: MakeLine = (n, over = {}) => ({
    id: decisionId(n),
    session: { id: sessionId(n), coord_id: null, title: `Made-up work ${n}` },
    computer: "workbench",
    at: minutesAgo(n),
    answer: "E",
    work: "tab",
    group: "finished",
    sentence: "Done: the price list, the order form (and 2 more)",
    result: null,
    finish: "done",
    tab: null,
    moves: null,
    message: null,
    own_work: null,
    questions: [],
    verdict: null,
    check: null,
    ...over,
  });

  const question = (
    n: number,
    over: Partial<ActivityQuestion> = {}
  ): ActivityQuestion => ({
    id: questionId(n),
    text: "Which account pays for the new server?",
    recommendation: "The shared one.",
    since: minutesAgo(n),
    ...over,
  });

  const needsYouLine: MakeLine = (n, over = {}) =>
    activityLine(n, {
      answer: "B",
      group: "needs_you",
      finish: null,
      sentence: "Waiting for you: which account pays",
      questions: [question(n)],
      ...over,
    });

  /** It names no question, and the look is `n` days old. */
  const mayNeedYouLine: MakeLine = (n, over = {}) =>
    needsYouLine(n, {
      at: minutesAgo(n * 24 * 60),
      sentence: "Waiting for you: whether the old server may go",
      questions: [],
      ...over,
    });

  const messageLine: MakeLine = (n, over = {}) =>
    activityLine(n, {
      answer: "A",
      group: "messages",
      finish: null,
      sentence: "Still to do: push the branch",
      message: { text: "The branch is not pushed yet.", came_of_it: "went_on" },
      ...over,
    });

  const wentOnLine: MakeLine = (n, over = {}) =>
    activityLine(n, {
      answer: "A",
      group: "went_on",
      finish: null,
      sentence: "Worked on: the order form (and 3 more)",
      own_work: { done: 2, watched: 0, open: 2 },
      ...over,
    });

  const workLeftLine = (
    n: number,
    moves: ActivityLine["moves"],
    over: Partial<ActivityLine> = {}
  ): ActivityLine =>
    activityLine(n, {
      answer: "A",
      work: "closed",
      group: "work_left",
      finish: null,
      sentence: "Still to do: write the migration (and 2 more)",
      moves,
      ...over,
    });

  const unreadableLine: MakeLine = (n, over = {}) =>
    activityLine(n, {
      answer: "U",
      group: "unreadable",
      finish: null,
      sentence: "Could not read the session: no transcript",
      ...over,
    });

  const followUpLine = (
    n: number,
    result: FollowUpResult,
    over: Partial<ActivityLine> = {}
  ): ActivityLine =>
    activityLine(n, {
      answer:
        result === "already_done" ? "E" : result === "unreadable" ? "U" : "A",
      work: "follow_up",
      group: "follow_ups",
      finish: null,
      sentence: "Still to do: send the newsletter",
      result,
      ...over,
    });

  /** What the daily check found out about a finish: right, and sure of it. */
  const finishCheck = (over: Partial<ActivityCheck> = {}): ActivityCheck => ({
    wrong: false,
    missed: null,
    items: 4,
    unverified: 0,
    at: minutesAgo(600),
    ...over,
  });

  /** The daily check found finish `n` wrong, and nobody has done anything since. */
  const wrongFinish = (
    n: number,
    over: Partial<WrongFinish> = {}
  ): WrongFinish => ({
    id: decisionId(n),
    session: activityLine(n).session,
    finished_at: minutesAgo(10 * 24 * 60),
    found_at: minutesAgo(5 * 24 * 60),
    found_by: "check",
    missed: "It had overlooked work that was still open: sign the release",
    right_answer: null,
    said_right: false,
    looked_again_at: null,
    ...over,
  });

  /** How often a rule or a comment decided. */
  const ruleUse = (over: Partial<ActivityUse> = {}): ActivityUse => ({
    decided: 3,
    finished: 1,
    kept_open: 2,
    follow_ups: 0,
    wrong: 0,
    wrong_ones: [],
    last_at: minutesAgo(5),
    last: { id: decisionId(5), session: sessionId(5) },
    ...over,
  });

  const parts: ActivityPart[] = [
    { part: "open_tabs", last_at: minutesAgo(200), state: "fine" },
    { part: "closed_sessions", last_at: minutesAgo(20), state: "fine" },
    { part: "follow_ups", last_at: minutesAgo(30), state: "fine" },
    { part: "daily_check", last_at: minutesAgo(600), state: "fine" },
    { part: "single_runs", last_at: minutesAgo(90), state: "fine" },
  ];
  /** All parts ran in time, but for this one. */
  const part = (
    name: ActivityPart["part"],
    over: Partial<ActivityPart>
  ): ActivityPart[] =>
    parts.map((p) => (p.part === name ? { ...p, ...over } : p));

  /** An answer that holds `lines`, and counts them. */
  const activityOf = (
    lines: ActivityLine[],
    over: Partial<OverlordActivity> = {}
  ): OverlordActivity => {
    const inGroup = (group: ActivityGroup) =>
      lines.filter((line) => line.group === group).length;
    const withResult = (result: FollowUpResult) =>
      lines.filter((line) => line.result === result).length;
    return {
      read_at: minutesAgo(3),
      hours: 24,
      since: minutesAgo(24 * 60),
      complete: true,
      gap: null,
      longest: 720,
      counts: {
        needs_you: inGroup("needs_you"),
        messages: inGroup("messages"),
        went_on: inGroup("went_on"),
        work_left: inGroup("work_left"),
        unreadable: inGroup("unreadable"),
        finished: inGroup("finished"),
        follow_ups: inGroup("follow_ups"),
      },
      follow_ups: {
        done: withResult("done"),
        handed_on: withResult("handed_on"),
        open: withResult("open"),
        already_done: withResult("already_done"),
        unreadable: withResult("unreadable"),
        not_recorded: withResult("not_recorded"),
      },
      follow_ups_asking: lines.filter(leftAQuestion).length,
      lines,
      may_need_you: [],
      verdicts: { given: 0, agreed: 0 },
      checks: {
        checked: 256,
        wrong: 7,
        unchecked: 650,
        due_after_hours: 72,
        last_at: minutesAgo(600),
        wrong_ones: [],
      },
      parts,
      could_not_start: { count: 0, since: minutesAgo(24 * 60) },
      runs: [],
      rules_used: {},
      comments_used: {},
      no_rule: [],
      overruled: [],
      ...over,
    };
  };

  return {
    minutesAgo,
    activityLine,
    question,
    needsYouLine,
    mayNeedYouLine,
    messageLine,
    wentOnLine,
    workLeftLine,
    unreadableLine,
    followUpLine,
    finishCheck,
    wrongFinish,
    ruleUse,
    part,
    activityOf,
  };
}

export const {
  minutesAgo,
  activityLine,
  question,
  needsYouLine,
  mayNeedYouLine,
  messageLine,
  wentOnLine,
  workLeftLine,
  unreadableLine,
  followUpLine,
  finishCheck,
  wrongFinish,
  ruleUse,
  part,
  activityOf,
} = madeUp(NOW);
