import { describe, expect, it } from "vitest";
import type { ServedClause } from "../types";
import { clauseRows, firstClauseErases, isClauseHeader } from "./clauseRows";

function served(
  clause_id: string,
  fields: Partial<ServedClause> = {}
): ServedClause {
  return {
    clause_id,
    category: "testing",
    status: "active",
    tier: null,
    trigger: "when",
    action: "then",
    bounds: null,
    escalate_if: null,
    anti_triggers: [],
    depends_on: [],
    links: [],
    position: 0,
    source: null,
    ...fields,
  };
}

describe("clauseRows", () => {
  it("puts the clauses in the order of the document, with no field missing", () => {
    const rows = [
      served("second", { position: 2, trigger: null, action: null }),
      served("first", { position: 1, bounds: "only here" }),
    ];
    for (const answer of [
      rows,
      { clauses: rows },
      { clauses: rows, degraded: null },
    ]) {
      expect(clauseRows(answer)).toMatchObject([
        { clause_id: "first", bounds: "only here", escalate_if: "" },
        { clause_id: "second", trigger: "", action: "", bounds: "" },
      ]);
    }
  });

  it("does not take a list coord could not read for an empty one", () => {
    expect(() =>
      clauseRows({ clauses: [], degraded: "the table is not there yet" })
    ).toThrow("the table is not there yet");
  });
});

describe("firstClauseErases", () => {
  const MARKER =
    "<!-- generated from policy clauses — edit clauses, not this body -->\n";
  const TIER = "Default tier for this category: **proceed**\n";
  const PROSE = "Never deploy on a Friday.\n";
  /** What coord keeps and writes again. */
  const attrs = { preamble: "Read this first.", default_tier: "ask-first" };
  const WRITTEN = `${MARKER}Read this first.\n`;

  it.each([
    ["a text somebody wrote", PROSE],
    ["text below the line that coord puts first", MARKER + PROSE],
    ["text behind that line", `${MARKER.trim()} ${PROSE}`],
    ["text below the introduction", WRITTEN + PROSE],
    ["an introduction somebody changed", `${MARKER}Read this last.\n`],
    ["text below the default tier", `${WRITTEN}\n${TIER}${PROSE}`],
    ["clauses that exist as text only", "## clause: a\n\nDo it."],
    ["such clauses, indented", `${WRITTEN}\n  ## clause: a\n\nDo it.\n`],
  ])("says yes for %s", (_what, body) => {
    expect(firstClauseErases({ body, attrs } as never)).toBe(true);
  });

  it.each([
    ["no text", " \n"],
    ["nothing but coord's own lines", `${MARKER}${TIER}`],
    ["the introduction coord keeps", WRITTEN],
    [
      "the line of a default tier that was changed since",
      `${WRITTEN}\n${TIER}`,
    ],
  ])("says no for %s", (_what, body) => {
    expect(firstClauseErases({ body, attrs } as never)).toBe(false);
  });

  it("says yes for an introduction coord does not hold", () => {
    expect(firstClauseErases({ body: WRITTEN, attrs: null })).toBe(true);
  });

  it("says no for an introduction of several lines, whatever they are", () => {
    const preamble = `Read this first.\r\n${TIER}\r\nThen the rest.`;
    const body = `${MARKER}${preamble}\n`;
    expect(firstClauseErases({ body, attrs: { preamble } })).toBe(false);
  });
});

describe("isClauseHeader", () => {
  it("reads a line as coord does", () => {
    expect(isClauseHeader("## clause: a")).toBe(true);
    expect(isClauseHeader("  ## clause: a")).toBe(true);
    expect(isClauseHeader("##clause: a")).toBe(false);
    expect(isClauseHeader("See ## clause: a")).toBe(false);
  });
});
