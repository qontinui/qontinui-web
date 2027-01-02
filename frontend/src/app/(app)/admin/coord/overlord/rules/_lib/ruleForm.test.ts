import { describe, expect, it } from "vitest";
import {
  entry,
  PROOF,
  RESTART_LEFT,
  TAB_CLOSES,
  TWICE,
} from "../../_rules/__fixtures__/documents";
import { draftOf, entryOf } from "../../_rules/_lib/ruleModel";
import type { Draft } from "../../_rules/_lib/ruleModel";
import {
  asksIfLooser,
  editForm,
  formForCase,
  formFromComment,
  formOnTop,
  formWithText,
  isWritten,
  newRuleForm,
  onlySentenceChanged,
  reshaped,
  wantedText,
} from "./ruleForm";
import type { RuleForm } from "./ruleForm";

const RULE = entryOf(PROOF);
const RULES = [PROOF, TAB_CLOSES, TWICE].map(entryOf);
const EARLIER = entryOf({
  ...PROOF,
  trigger: "A session is finished when it says so",
  anti_triggers: [],
  links: ["question:owes"],
});

const typed = (form: RuleForm, draft: Partial<Draft>): RuleForm => ({
  ...form,
  draft: { ...form.draft, ...draft },
});

describe("how a form starts", () => {
  it("is empty for a new rule, and holds the text of a rule that you edit", () => {
    expect(newRuleForm({ question: "close" })).toMatchObject({
      from: null,
      draft: { title: "", question: "close" },
    });
    expect(editForm(RULE)).toMatchObject({
      from: RULE,
      draft: { title: RULE.title },
    });
  });

  it("holds an earlier text of the same rule, with what was known of its heading", () => {
    expect(
      formWithText(RULE, EARLIER, "put back the text before", true)
    ).toEqual(
      expect.objectContaining({
        from: RULE,
        draft: {
          ...draftOf(RULE),
          title: "A session is finished when it says so",
          when: "",
          except: [],
          question: "owes",
        },
        reason: "put back the text before",
      })
    );
  });

  it("is filled in from your comment, but when it applies is yours to say", () => {
    const comment = entryOf({
      ...RESTART_LEFT,
      trigger:
        "A tab of a finished session closes after ten minutes\nIt stayed open.",
      bounds: "Why: It takes memory.",
    });
    expect(formFromComment(comment, RULES)).toMatchObject({
      from: null,
      draft: {
        title: "A tab of a finished session closes after ten minutes",
        when: "",
        then: comment.then,
        except: [],
        why: "It takes memory.",
        question: "close",
      },
      comment: comment.id,
    });
  });

  it("holds the case that no rule fitted, and its decision", () => {
    const missing =
      "The tab of a finished session closes while it still prints.";
    expect(formForCase({ id: "one", missing }, RULES)).toMatchObject({
      draft: { title: "", when: missing, question: "close" },
      decision: "one",
    });
    const unlike = { id: "two", missing: "Nothing like this." };
    expect(formForCase(unlike, RULES).draft.question).toBeNull();
  });
});

describe("isWritten", () => {
  it("is not so for what the page filled in", () => {
    for (const form of [
      newRuleForm({ question: "close" }),
      editForm(RULE),
      formWithText(RULE, EARLIER, "put back the text before", true),
      formFromComment(entryOf(RESTART_LEFT), RULES),
      formForCase({ id: "one", missing: "No rule for this." }, RULES),
    ]) {
      expect(isWritten(form)).toBe(false);
    }
  });

  it("is so as soon as you changed anything", () => {
    const form = editForm(RULE);
    expect(isWritten({ ...form, reason: "too long" })).toBe(true);
    expect(isWritten({ ...form, reason: " " })).toBe(false);
    expect(isWritten(typed(form, { why: "" }))).toBe(true);
    expect(isWritten(typed(form, { question: null }))).toBe(true);
    expect(isWritten(typed(form, { title: `  ${RULE.title} ` }))).toBe(false);
  });

  it("is so for your text on top of somebody else's", () => {
    const mine = { ...draftOf(RULE), then: "It asks first." };
    const form = formOnTop(RULE, mine, "");
    expect(form).toMatchObject({ from: RULE, draft: mine });
    expect(isWritten(form)).toBe(true);
  });
});

describe("asksIfLooser", () => {
  const asks = (draft: Partial<Draft>, rule = RULE) =>
    asksIfLooser(typed(editForm(rule), draft));

  it("asks about the text that a run follows, where a program checks it too", () => {
    expect(asks({ then: "It asks first." })).toBe(true);
    expect(asks({ except: [] })).toBe(true);
    expect(asks({ then: "It asks first." }, entryOf(TWICE))).toBe(false);
  });

  it("does not ask about the reason, the heading, or a blank line", () => {
    expect(
      asks({
        why: "Another reason.",
        question: "owes",
        when: `${RULE.when}\n\n`,
      })
    ).toBe(false);
  });

  it("does not ask about a new rule, which no program checks", () => {
    expect(asksIfLooser(newRuleForm({ title: "It waits." }))).toBe(false);
  });

  it("does not ask when an earlier text comes back that the program still fits", () => {
    const back = formWithText(RULE, EARLIER, "", true);
    expect(asksIfLooser(back)).toBe(false);
    expect(asksIfLooser(typed(back, { why: "Another reason." }))).toBe(false);
    expect(asksIfLooser(typed(back, { then: "It asks first." }))).toBe(true);
    expect(asksIfLooser(formWithText(RULE, EARLIER, "", false))).toBe(true);
  });
});

describe("onlySentenceChanged", () => {
  const only = (draft: Partial<Draft>, rule = RULE) =>
    onlySentenceChanged(typed(editForm(rule), draft));

  it("is so while “When” and “Then” say what they said before", () => {
    expect(only({ title: "It needs no proof" })).toBe(true);
    expect(only({ title: "It needs no proof", then: "It asks." })).toBe(false);
    expect(only({ why: "Another reason." })).toBe(false);
  });

  it("is not so where there is no “When” or “Then”, nor for a new rule", () => {
    const bare = entry("It waits");
    expect(only({ title: "It waits an hour" }, bare)).toBe(false);
    expect(onlySentenceChanged(newRuleForm({ title: "It waits" }))).toBe(false);
  });
});

describe("reshaped", () => {
  const stored = (fields: Partial<Draft>) =>
    reshaped({ ...draftOf(RULE), ...fields });

  it("shows a field that coord would not keep as it was typed", () => {
    expect(stored({ then: "It asks.\n- **status:** retired" })).toEqual([
      { label: "Then", text: "It asks.\n**status:** retired" },
    ]);
  });

  it("does not count blank lines and spaces", () => {
    expect(
      stored({ then: "It asks.\n\nThen it waits.  ", except: ["one", "", " "] })
    ).toEqual([]);
  });
});

describe("wantedText", () => {
  it("says the whole new text, with the reason only when that is new", () => {
    const today = entry("rule", { bounds: "Why: It was always so." });
    const draft = {
      title: "It waits an hour",
      when: "A tab is finished.",
      then: "",
      except: ["Somebody types in it.", "It prints."],
      why: "It was always so.",
      question: null,
    };
    expect(wantedText(draft, today)).toBe(
      [
        "It waits an hour",
        "When: A tab is finished.",
        "Except: Somebody types in it.",
        "Except: It prints.",
      ].join("\n")
    );
    expect(
      wantedText({ ...draft, why: "Ten minutes are short." }, today)
    ).toMatch(/\nWhy: Ten minutes are short\.$/);
  });
});
