/**
 * What the overlord did in a window, as one short record per session: the read
 * behind `/admin/coord/overlord`, and the source of the "decided 41 sessions"
 * lines on its Rules and Training pages.
 *
 * Plan `2027-01-01-overlord-activity-rules-and-training-in-web`, decision D9. The
 * backend (`backend/app/api/v1/endpoints/overlord_activity.py`) reads coord's ledger
 * for the window, reduces each decision, and keeps the answer for one minute. The
 * full record of a decision comes from `listOverlordInterventions`, by session.
 */

import type { components } from "@/lib/api-client/generated-types";
import { pinned, type TenantPin } from "@/services/http-client";
import { httpClient } from "@/services/service-factory";
import { readJson } from "./base";

/** The windows the page offers: a day, a week, thirty days. */
export const ACTIVITY_WINDOWS = [24, 168, 720] as const;
export type ActivityHours = (typeof ACTIVITY_WINDOWS)[number];

/** A (work left), B (needs the operator), E (finished), U (could not be read). */
export type ActivityAnswer = "A" | "B" | "E" | "U";

/**
 * `tab`: a session in an open tab. `closed`: a closed session with work left.
 * `follow_up`: work that a gate should have started and did not.
 */
export type ActivityWork = "tab" | "closed" | "follow_up";

/**
 * `messages`: it told the session to go on. `went_on`: it ran in the session itself
 * and went on with the work there. `follow_ups`: lines whose `work` is `follow_up`,
 * except those that need the operator.
 */
export type ActivityGroup =
  | "needs_you"
  | "messages"
  | "went_on"
  | "work_left"
  | "unreadable"
  | "finished"
  | "follow_ups";

/**
 * What became of work that a gate should have started. `already_done`: nothing was
 * left to do. `open`: something is still to be done or could not be proven.
 */
export type FollowUpResult =
  | "done"
  | "handed_on"
  | "open"
  | "already_done"
  | "unreadable"
  | "not_recorded";

export interface ActivitySession {
  /** The Claude Code session, which `/sessions/<id>` opens. */
  id: string | null;
  /** Coord's own row of the session. */
  coord_id: string | null;
  /** What the session is about. Without one the page shows the short id. */
  title: string | null;
}

/** A question to the operator. Only its `id` is known when it could not be read. */
export interface ActivityQuestion {
  id: string;
  /** What is to be decided, in one sentence. */
  text: string | null;
  recommendation: string | null;
  since: string | null;
}

/** How the work stands that a run did in the session it was called in. */
export interface ActivityOwnWork {
  /** Also what it wrote down for later. */
  done: number;
  watched: number;
  open: number;
}

/** A message by which the overlord told the session to go on. */
export interface ActivityMessage {
  /** Its first words, with ids cut short. Null: the record does not hold them. */
  text: string | null;
  /**
   * `queued`: not delivered yet. `waiting`: delivered, no answer yet.
   * `not_recorded`: nobody wrote down what followed.
   */
  came_of_it: "went_on" | "no_change" | "queued" | "waiting" | "not_recorded";
}

/** What the operator said about a decision. */
export interface ActivityVerdict {
  /**
   * They named the same answer, and blamed no finish. With a `comment`, something
   * else was wrong.
   */
  agreed: boolean;
  /** The answer they say was right; null when they named none. */
  right_answer: "A" | "B" | "E" | null;
  /** They said that the finish was wrong. */
  false_finish: boolean;
  /** The overlord's own answer was stored by one of these buttons: no agreement. */
  meaning: "settled" | "taken_back" | null;
  comment: string | null;
  at: string;
}

/** What the daily check found about a finish. */
export interface ActivityCheck {
  wrong: boolean;
  /** What the overlord had missed, in one sentence. */
  missed: string | null;
  /** What it looked at once more. */
  items: number;
  /** Those of the `items` of which it could not find out whether they were right. */
  unverified: number;
  at: string;
}

/**
 * The newest look at one session. A follow-up has a line of its own, one per gate.
 * A line that waits for the operator can be older than the window.
 */
export interface ActivityLine {
  /** The decision, as the verdict route and the ledger name it. */
  id: string;
  session: ActivitySession;
  /**
   * The computer that judged the session: its name, or the start of its id when
   * coord has no name for it. Null: not known.
   */
  computer: string | null;
  at: string;
  answer: ActivityAnswer;
  work: ActivityWork;
  group: ActivityGroup;
  /** Why, in at most 100 characters. */
  sentence: string;
  /** What became of a follow-up. Null outside the group `follow_ups`. */
  result: FollowUpResult | null;
  /**
   * What became of marking the session finished. `held_back`: the closing check did
   * not let it through. `unread`: the overlord could not read all it has to read
   * before that. `already`: it was marked before. `changed`: the session had
   * changed meanwhile. `not_marked`: for another reason, or for none that was
   * recorded. Null: it was not tried.
   */
  finish:
    | "done"
    | "held_back"
    | "unread"
    | "already"
    | "changed"
    | "not_marked"
    | null;
  /** What the record says about the session's tab, when it says anything. */
  tab: "closed" | "open" | null;
  /**
   * What moves the work that is left. `note`: it is only written down. `answer`: it
   * waited for the operator and does so no more. Null: not known, or nothing is left.
   */
  moves: "gate" | "note" | "answer" | "nobody" | null;
  /** Null: no message was sent. */
  message: ActivityMessage | null;
  /** Null: not in the group `went_on`, or the record does not list the work. */
  own_work: ActivityOwnWork | null;
  /**
   * The questions of this decision that wait for the operator, or of which it is not
   * known whether they do. Empty: it asked none, or none waits any more.
   */
  questions: ActivityQuestion[];
  /** Null: they said nothing about it. */
  verdict: ActivityVerdict | null;
  /** Null: it was not checked. */
  check: ActivityCheck | null;
}

/** A finish that turned out wrong, whenever it was made. */
export interface WrongFinish {
  id: string;
  session: ActivitySession;
  /** Null: not known. */
  finished_at: string | null;
  found_at: string;
  found_by: "check" | "operator";
  /** What the overlord had missed; null when the operator wrote no comment. */
  missed: string | null;
  /** The answer the operator says was right; null when they named none. */
  right_answer: "A" | "B" | null;
  /** The operator said afterwards that the finish was right. */
  said_right: boolean;
  /** When the overlord looked at the session again after that; null: it did not. */
  looked_again_at: string | null;
}

/** How many of all finishes ever made somebody checked. */
export interface ActivityChecks {
  checked: number;
  wrong: number;
  /** Older than `due_after_hours` and never checked. */
  unchecked: number;
  due_after_hours: number;
  /** Null: there was no check yet. */
  last_at: string | null;
  /** Newest first, at most 50. Null: this list could not be read. */
  wrong_ones: WrongFinish[] | null;
}

/** The parts of the overlord that start by themselves or on order. */
export type ActivityPartName =
  | "open_tabs"
  | "closed_sessions"
  | "follow_ups"
  | "daily_check"
  | "single_runs";

export interface ActivityPart {
  part: ActivityPartName;
  /** The newest run. Null: none in the window, or not known. */
  last_at: string | null;
  /**
   * `late`: it starts by itself and is overdue. `none`: no run inside the window.
   * `unknown`: its record could not be read.
   */
  state: "fine" | "late" | "none" | "unknown";
}

/** A decision, and the session it judged: an older one is found by that. */
export interface DecisionRef {
  id: string;
  session: string | null;
}

/** How often a rule or a comment decided, in the window. */
export interface ActivityUse {
  /** All decisions. `finished`, `kept_open` and `follow_ups` are parts of it. */
  decided: number;
  finished: number;
  kept_open: number;
  follow_ups: number;
  /** Found wrong by the operator, or by the daily check when they said nothing. */
  wrong: number;
  /** The newest wrong ones, newest first, at most five. */
  wrong_ones: DecisionRef[];
  last_at: string;
  last: DecisionRef;
}

/** A decision for which no rule fitted. */
export interface NoRuleCase {
  id: string;
  session: ActivitySession;
  at: string;
  /** What was missing, in the run's words. */
  missing: string;
}

/** A comment of the operator that decided against a rule. */
export interface OverruledRule {
  decision: DecisionRef;
  rule: string;
  comment: string;
  at: string;
}

/** Which versions of the two documents one run had read; null: it recorded none. */
export interface ActivityRun {
  at: string;
  rules: number | null;
  comments: number | null;
}

export interface OverlordActivity {
  /** When coord was read: up to a minute before the request. */
  read_at: string;
  /** The window of this answer: shorter than asked when `longest` is. */
  hours: ActivityHours;
  /** Start of the window. */
  since: string;
  /** False: part of the window could not be read, so every count is "at least". */
  complete: boolean;
  /** What could not be read, in whole sentences; null when nothing is missing. */
  gap: string | null;
  /** The longest window this coord can answer. */
  longest: ActivityHours;
  /** Lines per group. Follow-ups are counted here and listed on request. */
  counts: Record<ActivityGroup, number>;
  /** The group `follow_ups` by what became of each. */
  follow_ups: Record<FollowUpResult, number>;
  /** Those of them that left a question for the operator which still waits. */
  follow_ups_asking: number;
  /** Newest first. Empty with `lines=false`; without the follow-ups unless asked for. */
  lines: ActivityLine[];
  /**
   * It said that something needs the operator, and whether that is still open is not
   * known: the decision names no question and the look is older than a day, or the question could
   * not be read. `counts` leaves these out. The same in every window, newest first.
   * Empty with `lines=false`.
   */
  may_need_you: ActivityLine[];
  /** What the operator said about all looks of the window, follow-ups too. */
  verdicts: { given: number; agreed: number };
  /** Null: this coord cannot count them yet. */
  checks: ActivityChecks | null;
  parts: ActivityPart[];
  /**
   * Runs that could not read their rules and so judged nothing. Coord keeps their
   * notes for 14 days, so `since` can be later than the start of the window. Null:
   * not known.
   */
  could_not_start: { count: number; since: string } | null;
  /** The newest runs, newest first, at most 200. */
  runs: ActivityRun[];
  rules_used: Record<string, ActivityUse>;
  comments_used: Record<string, ActivityUse>;
  /** Newest first, at most 200. */
  no_rule: NoRuleCase[];
  /** Newest first, at most 200. */
  overruled: OverruledRule[];
}

// Compile-time proof that the backend serves exactly this shape: a field added,
// renamed or dropped on one side fails the type check here.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const AS_SERVED: Same<
  OverlordActivity,
  components["schemas"]["OverlordActivity"]
> = true;
void AS_SERVED;

export interface OverlordActivityQuery {
  hours: ActivityHours;
  /** False: the answer without its lines. Default true. */
  lines?: boolean;
  /** True: the follow-ups too. Default false. */
  follow_ups?: boolean;
  /** True: read coord again, unless the kept answer is younger than ten seconds. */
  fresh?: boolean;
}

/** `GET /api/v1/admin/coord/overlord/activity` — what the overlord did. */
export async function fetchOverlordActivity(
  query: OverlordActivityQuery,
  pin?: TenantPin
): Promise<OverlordActivity> {
  const params = new URLSearchParams({ hours: String(query.hours) });
  if (query.lines !== undefined) params.set("lines", String(query.lines));
  if (query.follow_ups !== undefined) {
    params.set("follow_ups", String(query.follow_ups));
  }
  if (query.fresh !== undefined) params.set("fresh", String(query.fresh));
  const url = `/api/v1/admin/coord/overlord/activity?${params.toString()}`;
  const res = await httpClient.fetch(url, {
    method: "GET",
    idempotent: true,
    ...pinned(pin),
  });
  return readJson<OverlordActivity>(res, `GET ${url}`);
}
