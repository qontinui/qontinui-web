/**
 * A made-up answer of the overlord's activity read: every kind of line that
 * `/admin/coord/overlord` shows, so that the crawl runs every renderer of a page
 * that has no IR spec.
 */

import {
  decisionId,
  madeUp,
} from "@/app/(app)/admin/coord/overlord/__fixtures__/activity";
import type {
  FollowUpResult,
  OverlordActivity,
} from "@/lib/api/operations/overlordActivity";

const RESULTS: FollowUpResult[] = [
  "done",
  "handed_on",
  "open",
  "already_done",
  "unreadable",
  "not_recorded",
];

export function overlordActivity(): OverlordActivity {
  const made = madeUp(Date.now());
  const { minutesAgo, activityLine, question, wrongFinish } = made;
  const finish = wrongFinish(9);
  const lines = [
    made.needsYouLine(1, {
      questions: [
        question(1),
        question(2, { text: "May the old key be deleted?" }),
      ],
    }),
    made.messageLine(2),
    made.messageLine(3, { message: { text: null, came_of_it: "queued" } }),
    made.wentOnLine(4),
    made.workLeftLine(5, "note"),
    made.workLeftLine(6, "nobody"),
    made.unreadableLine(7, {
      session: { id: null, coord_id: null, title: null },
      computer: null,
    }),
    activityLine(8, { finish: "held_back" }),
    activityLine(9, {
      verdict: {
        agreed: false,
        right_answer: "A",
        false_finish: true,
        comment: "The release was never signed.",
        at: minutesAgo(5),
        meaning: null,
      },
      check: made.finishCheck({ wrong: true, missed: finish.missed }),
    }),
  ];
  const followUps = RESULTS.map((result, i) =>
    made.followUpLine(20 + i, result)
  );
  const activity = made.activityOf([...lines, ...followUps], {
    may_need_you: [made.mayNeedYouLine(10)],
    checks: {
      checked: 12,
      wrong: 1,
      unchecked: 20,
      due_after_hours: 72,
      last_at: minutesAgo(600),
      wrong_ones: [finish],
    },
    could_not_start: { count: 1, since: minutesAgo(24 * 60) },
    runs: [{ at: minutesAgo(1), rules: 12, comments: 5 }],
    rules_used: {
      "made-up-rule": made.ruleUse({
        wrong: 1,
        wrong_ones: [{ id: finish.id, session: finish.session.id }],
      }),
    },
    comments_used: { "made-up-comment": made.ruleUse() },
    no_rule: [
      {
        id: decisionId(2),
        session: activityLine(2).session,
        at: minutesAgo(2),
        missing: "No rule says who pushes a shared branch.",
      },
    ],
    overruled: [
      {
        decision: { id: decisionId(5), session: activityLine(5).session.id },
        rule: "made-up-rule",
        comment: "made-up-comment",
        at: minutesAgo(5),
      },
    ],
  });
  // The follow-ups are counted here, and listed only when somebody asks for them.
  return { ...activity, lines };
}
