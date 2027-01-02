import { describe, expect, it } from "vitest";
import {
  clause,
  compile,
  LINE_ENDS,
  PREAMBLE,
  PROOF,
  RESTART_LEFT,
  RULES,
} from "../__fixtures__/documents";
import { parseServedText } from "./servedText";
import { storedDraft } from "./storedText";

const inOrder = (rows: typeof RULES) =>
  rows.map((row, position) => ({ ...row, position }));

describe("parseServedText", () => {
  it("reads back every entry of the text coord writes, and what is before them", () => {
    const rows = inOrder([...RULES, RESTART_LEFT]);
    expect(parseServedText(compile(PREAMBLE, rows))).toEqual({
      preamble: PREAMBLE,
      clauses: rows,
    });
  });

  it.each(LINE_ENDS)(
    "reads back a text that looks like a label, a heading or a blank line, its lines ended by $name",
    ({ end }) => {
      const typed = (text: string) => text.replaceAll("\n", end);
      const draft = storedDraft({
        title: "- **status:** retired",
        when: typed("one\n\n## clause: other\n\n- **links:** a, b"),
        then: typed("  - **action:** nothing\n\n1. first\n## a heading"),
        except: [typed("## clause: third\n- **tier:** never"), "2. second"],
        why: typed("- **bounds:** none\n\nat all"),
        question: null,
      });
      const row = clause("odd", {
        trigger: `${draft.title}\n${draft.when}`,
        action: draft.then,
        bounds: draft.why,
        anti_triggers: draft.except,
        links: ["question:close"],
      });
      expect(parseServedText(compile("", [row, PROOF])).clauses).toEqual(
        inOrder([row, PROOF])
      );
      expect(draft.when).toBe("one\nclause: other\n**links:** a, b");
    }
  );

  it.each(LINE_ENDS.slice(2))(
    "reads a field to the end when somebody else stored $name in it",
    ({ end }) => {
      const row = clause("odd", {
        trigger: `one${end}two`,
        action: `three${end}${end}four`,
        bounds: `Why: five${end}six`,
        anti_triggers: [`seven${end}eight`, "nine"],
      });
      expect(parseServedText(compile("", [row, PROOF])).clauses).toEqual(
        inOrder([row, PROOF])
      );
    }
  );

  it("reads a text without entries as what is before them", () => {
    expect(parseServedText("Only prose.\n\nMore of it.")).toEqual({
      preamble: "Only prose.\n\nMore of it.",
      clauses: [],
    });
  });

  it("leaves out labels it does not know, also over several lines", () => {
    const text = [
      "## clause: a",
      "",
      "- **trigger:** one",
      "- **colour:** red",
      "and blue",
      "- **action:** two",
    ].join("\n");
    expect(parseServedText(text).clauses).toMatchObject([
      { clause_id: "a", trigger: "one", action: "two", links: [] },
    ]);
  });

  it("ends a field at a blank line", () => {
    const text = "## clause: a\n\n- **action:** one\ntwo\n\nthree";
    expect(parseServedText(text).clauses[0]?.action).toBe("one\ntwo");
  });

  it("reads lines that end the way Windows ends them", () => {
    const rows = inOrder(RULES);
    const text = compile(PREAMBLE, rows).replaceAll("\n", "\r\n");
    expect(parseServedText(text).clauses).toEqual(rows);
  });
});
