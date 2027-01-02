import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { PlanText } from "./PlanText";
import { recordLine, splitRecord } from "./planRecord";

const RECORD = `> **Status: SHIPPED 2026-11-19.** Phases 0 to 4 landed.
> Gates: waiting on the operator, question c7141912, which name to use. It blocks Phase 5.
> Vetted-by: subagent 2026-12-02, blob 4e018d39
> Checks: routes, schema`;
const REST = "> **Repos:** web\n\n## Why\n\nBecause.";
const NOW = new Date("2026-12-20T00:00:00Z");

describe("splitRecord", () => {
  it("takes the leading record off, and only that", () => {
    expect(splitRecord(`${RECORD}\n\n${REST}`)).toEqual({
      record: {
        markdown: RECORD,
        status: "SHIPPED 2026-11-19. Phases 0 to 4 landed.",
      },
      rest: REST,
    });
  });

  it("goes on with a record that has more blocks", () => {
    const more = "> Vetted-by: a second reader";
    const found = splitRecord(`${RECORD}\n\n${more}\n\n${REST}`);
    expect(found.record?.markdown).toContain("a second reader");
    expect(found.rest).toBe(REST);
  });

  it.each([
    ["a short status", `**Status:** draft\n\n${REST}`],
    ["a text without one", REST],
    ["a text that is nothing else", RECORD],
  ])("leaves %s alone", (_, text) => {
    expect(splitRecord(text)).toEqual({ record: null, rest: text });
  });
});

describe("splitRecord on texts as they are", () => {
  const long = "x".repeat(300);
  it("ends at a heading, and reads every kind of line end", () => {
    const found = splitRecord(
      `**Status:** done ${long}\r\n**Checks:** ok\r\n## Goal\r\nShip it.`
    );
    expect(found.rest).toBe("## Goal\nShip it.");
    expect(found.record?.markdown).not.toContain("Goal");
  });

  it("leaves the goal out of the record's own block", () => {
    const found = splitRecord(
      `> **Status: DRAFT.** ${long}\n> **Goal:** ship it.\n\nText.`
    );
    expect(found.rest).toMatch(/^> \*\*Goal:/);
  });

  it("does not end in the middle of a wrapped sentence", () => {
    const found = splitRecord(
      `> **Status: DONE.** ${long} Verified on\n> origin/main abc: it holds.\n\nText.`
    );
    expect(found.rest).toBe("Text.");
  });

  it("does not take a sentence about status for a record", () => {
    const text = `Status quo is broken: the runner drops frames. ${long}\n\nMore.`;
    expect(splitRecord(text).record).toBeNull();
  });
});

describe("what is not folded", () => {
  const check = `> Vetted-by: subagent ${"x".repeat(300)}`;
  const rest = (head: string) => splitRecord(`${head}\n\n## Why\n\nText.`).rest;

  it("keeps what is about the plan, with no blank line before it", () => {
    const found = rest(
      `> **Status: SHIPPED 2026-11-19.**\n> Depends-On: 2026-11-01-other\n${check}\n> **Repo(s):** web\n> - **Area:** \`ci\``
    );
    expect(found).toBe(
      "> Depends-On: 2026-11-01-other\n> **Repo(s):** web\n> - **Area:** `ci`\n\n## Why\n\nText."
    );
  });

  it("keeps a line that says it is held, and tears no sentence", () => {
    expect(
      rest(
        `> **Status: VETTED 2026-10-18** on one more machine (\`box\`)\n> now runs it.\n${check}\n> HELD: behind the gate.`
      )
    ).toBe("> HELD: behind the gate.\n\n## Why\n\nText.");
  });

  it("keeps an order not to start, until the plan is over", () => {
    const hold = "> Gates: Held — do not implement until gate 92009421 clears.";
    const text = (status: string) =>
      `> **Status: ${status} 2026-12-11.**\n${hold}\n${check}`;
    expect(rest(text("VETTED"))).toContain(hold);
    expect(rest(text("SUPERSEDED"))).not.toContain(hold);
    expect(
      rest(
        `> **Status: DRAFT.**\n> Note: the lock was held until noon.\n${check}`
      )
    ).not.toContain("until noon");
  });

  it("keeps a sentence of its own under the status, not a wrapped one", () => {
    const wide =
      "> The second sentence of this line goes on until the page is full and";
    expect(
      rest(
        `> **Status: DONE.** It landed and it was\n> read back.\n> This replaces the old door.\n${wide}\n${check}`
      )
    ).toMatch(/^> This replaces the old door\./);
    expect(
      rest(
        `${wide.replace("> ", "> **Status: DONE.** ").slice(0, 76)}.\n> Averyverylongword goes on with the status.\n${check}`
      )
    ).toBe("## Why\n\nText.");
  });

  it.each([
    "BLOCKED 2026-11-15",
    "HELD behind a pull request",
    "READ 2026-11-15, VERDICT UNKNOWN",
    "REFUTED 2026-11-15",
    "IN PROGRESS, Phase 4 HELD 2026-10-04",
    "VETTED 2026-10-18, against main abc. HELD 2026-10-18 behind a pull request",
  ])("keeps the whole status of a plan that stands still: %s", (status) => {
    const text = `> **Status: ${status}.** The reason is a full disk.`;
    expect(rest(`${text}\n${check}`)).toBe(`${text}\n\n## Why\n\nText.`);
  });
});

describe("recordLine", () => {
  it("says what the plan is at, and no check over a verdict that is not good", () => {
    const markdown = "> Vetted-by: subagent 2026-12-02";
    expect(
      recordLine(of(markdown, "BLOCKED 2026-11-15. Why: a disk."), NOW)
    ).toMatchObject({
      status: "BLOCKED 2026-11-15",
      said: "Checked by agents 2 Dec.",
    });
    for (const [by, status] of [
      ["subagent", "STOPPED: VERDICT UNKNOWN (final)"],
      ["subagent: REFUTED 2026-12-02", "DRAFT"],
      ["subagent (fresh context). Verdict: NOT READY, 3 blockers.", "DRAFT"],
      ["subagent\n> Verdict: REFUTED", "DRAFT"],
      ["inherited from the first plan, not re-run", "DRAFT"],
      ["(none)", "DRAFT"],
      ["_pending_", "DRAFT"],
      ["**not vetted**", "DRAFT"],
    ] as const) {
      expect(recordLine(of(`> Vetted-by: ${by}`, status), NOW).said).toBe(
        "Status notes by agents."
      );
    }
  });

  const of = (markdown: string, status = "") => ({ markdown, status });
  const line = (text: string) => recordLine(of(text), NOW);

  it("dates the check, and names the year of another one", () => {
    expect(line(RECORD).said).toBe("Checked by agents 2 Dec.");
    expect(recordLine(of(RECORD), new Date("2027-01-02T12:00:00Z")).said).toBe(
      "Checked by agents 2 Dec 2026."
    );
    expect(
      line("> Status: VETTED 2026-12-03 against x.\n> Vetted-by: subagent").said
    ).toBe("Checked by agents 3 Dec.");
  });

  it.each(["the invoking session (no subagent)", "VETTED (self): ok"])(
    "calls a check by its own writer that: %s",
    (by) => {
      expect(line(`> Status: X\n> Vetted-by: ${by}`).said).toBe(
        "Checked by the agent that wrote it."
      );
    }
  );

  it.each([
    "Waiting on operator_approval gate 25dd81e9.",
    "It needs a human to run the check.",
    "Waiting on you: pick a name.",
    "Blocked: needs operator direction on the name.",
  ])("says that it names the operator: %s", (text) => {
    expect(line(`> Status: DRAFT.\n> ${text}`).namesOperator).toBe(true);
  });

  it("shows the part of a long sentence that is about the operator", () => {
    const long = `Phase 3 is pending review of ${"many parts and ".repeat(30)}the cutover needs the operator to log in.`;
    expect(line(`> Status: DRAFT.\n> ${long}`).waiting[0]).toContain(
      "needs the operator to log in"
    );
  });

  it("claims no check where none is recorded", () => {
    for (const text of [
      "> Status: shipped 2026-11-19",
      "> Status: READY\n> Vetted-by: none yet, 2026-12-02",
      "> Status: READY\n> Vetted-by: — none",
      "> Status: READY\n> Checks: routes",
    ]) {
      expect(line(text).said).toBe("Status notes by agents.");
    }
    expect(line("> Status: X\n> Vetted-by: self, 2026-12-02").said).toBe(
      "Checked by the agent that wrote it 2 Dec."
    );
  });

  it.each([
    "Phase 3 is BLOCKED on the operator.",
    "Open: Phase 3, waiting on operator question 6ff7a518.",
    "Phase 4 cutover needs the operator's root line.",
    "Surfaced for user: 1 (who pays for it).",
    "Phase 2 waits for your approval.",
  ])("shows what waits for the operator: %s", (text) => {
    expect(line(`> Status: DRAFT.\n> ${text}`).waiting).toEqual([text]);
  });

  it("joins a wrapped line, and shows more than one", () => {
    expect(
      line(
        "> Status: DRAFT.\n> Waiting on the operator: question c71, which\n> name to use.\n> Phase 2 needs the operator to log in."
      ).waiting
    ).toEqual([
      "Waiting on the operator: question c71, which name to use.",
      "Phase 2 needs the operator to log in.",
    ]);
  });

  it("announces no wait the record denies, but says it names the operator", () => {
    const none = line(
      "> Status: DRAFT.\n> Nothing is waiting on the operator."
    );
    expect(none.waiting).toEqual([]);
    expect(none.namesOperator).toBe(true);
    expect(line("> Status: DRAFT.\n> Surfaced for user: 0.")).toMatchObject({
      waiting: [],
      namesOperator: false,
    });
  });
});

it("folds the record, but not what it says waits for the operator", () => {
  // The title as the library stores it, with its "Plan:".
  render(
    <PlanText
      title="Plan: a plan"
      body={`# Plan: a plan\n\n${RECORD}\n\n${REST}`}
    />
  );
  const fold = screen.getByTestId("plan-text-record");
  expect(fold).not.toHaveAttribute("open");
  expect(fold).toHaveTextContent("blob 4e018d39");
  expect(fold.querySelector("summary")).toHaveTextContent(
    "SHIPPED 2026-11-19. Checked by agents 2 Dec"
  );
  expect(screen.getByTestId("plan-text-waiting")).toHaveTextContent(
    "Gates: waiting on the operator, question c7141912, which name to use."
  );
  expect(screen.getByText("Because.")).toBeInTheDocument();
});
