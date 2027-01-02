import { describe, expect, it } from "vitest";
import { PROOF } from "../../_rules/__fixtures__/documents";
import { entryOf } from "../../_rules/_lib/ruleModel";
import { editForm } from "./ruleForm";
import { askFor, fits, isUnsaved, leftOver } from "./work";
import type { Work } from "./work";

const FORM = editForm(entryOf(PROOF));
const WRITTEN = { ...FORM, draft: { ...FORM.draft, title: "Another" } };

describe("isUnsaved", () => {
  it("counts what you wrote in the form of a rule", () => {
    expect(isUnsaved({ doing: "edit", form: FORM })).toBe(false);
    expect(isUnsaved({ doing: "edit", form: WRITTEN })).toBe(true);
  });

  it("counts what you ask for, but not what the page filled in", () => {
    const ask = askFor("It waits an hour", "Ten minutes are short.");
    expect(isUnsaved(ask)).toBe(false);
    expect(isUnsaved({ ...ask, wanted: "It waits two hours" })).toBe(true);
    expect(isUnsaved({ ...ask, reason: "" })).toBe(true);
    expect(isUnsaved(askFor("It waits", "", WRITTEN))).toBe(true);
    expect(isUnsaved(askFor("It waits", "", FORM))).toBe(false);
  });

  it("counts a reason, and nothing else of a question", () => {
    expect(isUnsaved({ doing: "delete", reason: "too long" })).toBe(true);
    expect(isUnsaved({ doing: "reject", reason: " " })).toBe(false);
    expect(isUnsaved({ doing: "accept" })).toBe(false);
    expect(isUnsaved(null)).toBe(false);
  });
});

describe("fits", () => {
  it("knows what can be done with an entry as it stands now", () => {
    const possible = (state: Parameters<typeof fits>[1]) =>
      (
        [
          { doing: "edit", form: FORM },
          askFor(),
          { doing: "delete", reason: "" },
          { doing: "reject", reason: "" },
          { doing: "accept" },
        ] satisfies Work[]
      )
        .filter((work) => fits(work, state))
        .map(({ doing }) => doing);
    expect(possible("in_force")).toEqual(["edit", "ask", "delete"]);
    expect(possible("suggested")).toEqual(["edit", "reject", "accept"]);
    expect(possible("deleted")).toEqual(["edit"]);
  });
});

describe("leftOver", () => {
  it("is every text that you wrote", () => {
    expect(leftOver({ ...askFor(), wanted: "Wait longer" })).toBe(
      "Wait longer"
    );
    expect(leftOver(askFor("Wait longer", "It is short."))).toBe(
      "Wait longer\nIt is short."
    );
    expect(leftOver({ doing: "delete", reason: "too long" })).toBe("too long");
  });
});
