import { describe, expect, it } from "vitest";
import { RESTART } from "../__fixtures__/comments";
import { PROOF } from "../__fixtures__/documents";
import { stillDisagreeing } from "./disagreement";
import { entryOf } from "./ruleModel";
import type { Entry } from "./ruleModel";

/** On 3 January the comment counted more than the rule. */
const OVERRULED = {
  id: "decision",
  rule: PROOF.clause_id,
  comment: RESTART.id,
  at: new Date(2027, 0, 3, 9).toISOString(),
};

describe("a comment that disagrees with a rule", () => {
  const RULE = entryOf(PROOF);
  const changedOn = (entry: Entry, date: string): Entry => ({
    ...entry,
    changed: { date, by: "the operator", text: "why" },
  });
  const still = (comments: Entry[], rules: Entry[] | null = [RULE]) =>
    stillDisagreeing([OVERRULED], comments, rules);

  it("is named with its newest decision, once for each rule", () => {
    const older = { ...OVERRULED, id: "older" };
    const other = { ...OVERRULED, id: "other", rule: "another-rule" };
    const rules = [RULE, { ...RULE, id: "another-rule" }];
    expect(
      stillDisagreeing([OVERRULED, older, other], [RESTART], rules)
    ).toEqual([OVERRULED, other]);
  });

  it("is settled by a change of either on that day or later", () => {
    expect(still([RESTART])).toEqual([OVERRULED]);
    expect(still([changedOn(RESTART, "2027-01-03")])).toEqual([]);
    expect(still([RESTART], [changedOn(RULE, "2027-01-04")])).toEqual([]);
    expect(
      still([changedOn(RESTART, "2027-01-02")], [changedOn(RULE, "2027-01-02")])
    ).toEqual([OVERRULED]);
  });

  it("is settled when either is no longer in force", () => {
    expect(still([{ ...RESTART, state: "deleted" }])).toEqual([]);
    expect(still([RESTART], [{ ...RULE, state: "deleted" }])).toEqual([]);
    expect(still([RESTART], [])).toEqual([]);
  });

  it("stands as long as the rules could not be read", () => {
    expect(still([RESTART], null)).toEqual([OVERRULED]);
  });
});
