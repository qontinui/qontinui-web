import { describe, expect, it } from "vitest";
import type { FollowUpResult } from "@/lib/api/operations/overlordActivity";
import {
  NOW,
  activityLine,
  activityOf,
  followUpLine,
  mayNeedYouLine,
  minutesAgo,
  needsYouLine,
  question,
  workLeftLine,
} from "../__fixtures__/activity";
import { groupsOf, type LineFilter, type LineGroup } from "./activityLines";
import {
  followUpResults,
  followUpsSentence,
  listCounts,
  mayNeedYouSentence,
  nothingShown,
  unmovedWords,
  type FollowUpsRead,
} from "./listWords";
import { linesIn } from "./lists";

const ALL: LineFilter = { query: "", since: null };
const wanted = (query: string): LineFilter => ({ query, since: null });

function only(groups: LineGroup[]): LineGroup {
  const [group] = groups;
  if (group === undefined) throw new Error("no list has a line");
  return group;
}

describe("unmovedWords", () => {
  it("counts the work that nobody moves, also where somebody wrote a note", () => {
    const left = groupsOf(
      [
        workLeftLine(1, "nobody"),
        workLeftLine(2, "note"),
        workLeftLine(3, "gate"),
        workLeftLine(4, null),
      ],
      ALL
    );
    expect(unmovedWords(only(left))).toBe("nobody moves 2 of them");
    const moved = groupsOf([workLeftLine(3, "gate")], ALL);
    expect(unmovedWords(only(moved))).toBeNull();
    const asked = groupsOf([needsYouLine(1, { moves: "nobody" })], ALL);
    expect(unmovedWords(only(asked))).toBeNull();
  });
});

describe("listCounts", () => {
  const lines = [needsYouLine(1), activityLine(2), followUpLine(3, "done")];
  const counts = (filter: LineFilter, followUps: FollowUpsRead) => {
    const activity = activityOf(lines);
    const listed = linesIn(activity).filter(
      ({ group }) => followUps === "listed" || group !== "follow_ups"
    );
    const groups = groupsOf(listed, filter);
    return listCounts(activity, groups, filter, followUps).map(
      ({ list, count }) => `${list} ${count}`
    );
  };

  it("has the follow-ups with the others, also before they are read", () => {
    const all = ["needs_you 1", "finished 1", "follow_ups 1"];
    expect(counts(ALL, "reading")).toEqual(all);
    expect(counts(ALL, "listed")).toEqual(all);
  });

  it("counts what fits, and only that", () => {
    expect(counts(wanted("newsletter"), "listed")).toEqual(["follow_ups 1"]);
    expect(counts(wanted("newsletter"), "reading")).toEqual([]);
  });
});

describe("mayNeedYouSentence", () => {
  const unread = question(1, { text: null, recommendation: null, since: null });
  const sentence = (
    may_need_you: Parameters<typeof activityOf>[0],
    filter = ALL,
    complete = true
  ) => {
    const activity = activityOf([], { may_need_you, complete });
    const group = only(groupsOf(linesIn(activity), filter));
    return mayNeedYouSentence(group, activity, filter);
  };

  it("says why it is not known", () => {
    expect(sentence([mayNeedYouLine(2), mayNeedYouLine(3)])).toBe(
      "2 sessions may need you: no question is on record, and the last look is older than a day"
    );
    expect(sentence([mayNeedYouLine(2, { questions: [unread] })])).toBe(
      "1 session may need you: the question could not be read"
    );
    expect(
      sentence([mayNeedYouLine(2), mayNeedYouLine(3, { questions: [unread] })])
    ).toBe(
      "2 sessions may need you: no question is on record, and the last look is older than a day; or the question could not be read"
    );
  });

  it("does not present a part as the whole", () => {
    expect(sentence([mayNeedYouLine(2)], ALL, false)).toBe(
      "At least 1 session may need you: no question is on record, and the last look is older than a day"
    );
  });

  it("says how many of them fit the search", () => {
    const signs = mayNeedYouLine(3, { sentence: "Waiting for you: who signs" });
    expect(sentence([mayNeedYouLine(2), signs], wanted("signs"))).toBe(
      "May need you: 1 of 2 fits"
    );
  });

  it("does not ask you again for what you have settled", () => {
    const verdict = {
      agreed: true,
      right_answer: "B" as const,
      false_finish: false,
      meaning: null,
      comment: null,
      at: minutesAgo(1),
    };
    expect(sentence([mayNeedYouLine(2, { verdict })])).toBe(
      "May need you: you have settled all of them"
    );
  });
});

describe("the follow-ups", () => {
  const results: FollowUpResult[] = ["done", "done", "open", "already_done"];
  const activity = activityOf(results.map((r, n) => followUpLine(n, r)));
  const sentence = (
    filter: LineFilter,
    read: FollowUpsRead = "listed",
    count = 1
  ) => followUpsSentence(activity, read, count, filter);

  it("stand in one line that says what they are", () => {
    expect(sentence(ALL)).toBe(
      "Work that was to start by itself and did not: 4 follow-ups"
    );
    expect(followUpsSentence(activityOf([]), "listed", 0, ALL)).toBeNull();
    const part = { ...activity, complete: false };
    expect(followUpsSentence(part, "listed", 4, ALL)).toBe(
      "Work that was to start by itself and did not: at least 4 follow-ups"
    );
  });

  it("say how many fit, and never that none does before they were read", () => {
    const filter = wanted("newsletter");
    expect(sentence(filter)).toBe(
      "Work that was to start by itself and did not: 1 of 4 fits"
    );
    expect(sentence({ query: "", since: minutesAgo(60) }, "listed", 2)).toBe(
      "Work that was to start by itself and did not: 2 of 4 are new"
    );
    expect(sentence(filter, "reading", 0)).toBe(
      "Work that was to start by itself and did not: 4 follow-ups, still to be searched"
    );
    expect(sentence(filter, "failed", 0)).toBe(
      "Work that was to start by itself and did not: 4 follow-ups, which could not be searched"
    );
  });

  it("are counted by what became of them, what is open first", () => {
    expect(followUpResults(activity)).toBe(
      "What became of them: 1 still open, 2 done, 1 already done before."
    );
    expect(followUpResults({ ...activity, complete: false })).toBe(
      "What became of them: at least 1 still open, 2 done, 1 already done before."
    );
  });
});

describe("the follow-ups with a question for you", () => {
  it("are named on the closed line", () => {
    const asks = followUpLine(3, "open", { questions: [question(3)] });
    const activity = activityOf([followUpLine(1, "done"), asks]);
    expect(followUpsSentence(activity, "listed", 2, ALL)).toBe(
      "Work that was to start by itself and did not: 2 follow-ups, 1 with a question for you"
    );
  });
});

describe("nothingShown", () => {
  const empty = activityOf([]);
  const followUp = activityOf([followUpLine(1, "done")]);
  const waits = activityOf([needsYouLine(500)]);
  const says = (
    filter: LineFilter,
    activity = empty,
    followUps: FollowUpsRead = "listed"
  ) => {
    const lines = followUps === "listed" ? linesIn(activity) : [];
    const groups = groupsOf(lines, filter);
    return nothingShown(activity, groups, filter, followUps, NOW);
  };
  const since = { query: "", since: minutesAgo(120) };

  it("says what was looked for, and where", () => {
    expect(says(ALL)).toBe(
      "The overlord looked at no session in the last 24 hours."
    );
    expect(says(wanted(" abc "))).toBe(
      "Nothing fits “abc” in the last 24 hours."
    );
    expect(says(since)).toBe("Nothing new since 12:05.");
    expect(says(ALL, activityOf([activityLine(1)]))).toBeNull();
  });

  it("does not call the page empty when something else stands on it", () => {
    expect(says(ALL, waits)).toBe(
      "The overlord looked at no other session in the last 24 hours."
    );
    expect(says(since, waits)).toBe("Nothing else is new since 12:05.");
    expect(says(ALL, followUp)).toBe(
      "Apart from the follow-ups, the overlord looked at no session in the last 24 hours."
    );
  });

  it("is silent when what you look for stands in any list, also a closed one", () => {
    expect(says(wanted("account"), waits)).toBeNull();
    expect(says(wanted("newsletter"), followUp)).toBeNull();
    expect(says(since, followUp)).toBeNull();
    const may_need_you = [mayNeedYouLine(2)];
    const older = activityOf([], { may_need_you });
    expect(says(wanted("old server"), older)).toBeNull();
  });

  it("does not say that nothing fits while the follow-ups were not searched", () => {
    expect(says(wanted("abc"), followUp, "reading")).toBe(
      "Nothing fits “abc” in the last 24 hours so far. The follow-ups are still being read."
    );
    expect(says(since, followUp, "reading")).toBe(
      "Nothing new since 12:05 so far. The follow-ups are still being read."
    );
    expect(says(wanted("abc"), followUp, "failed")).toBe(
      "Nothing fits “abc” in the last 24 hours, but the follow-ups could not be searched."
    );
  });

  it("does not claim more than could be read", () => {
    expect(says(ALL, { ...empty, complete: false })).toBe(
      "The overlord looked at no session in the last 24 hours, as far as the records could be read."
    );
  });
});
