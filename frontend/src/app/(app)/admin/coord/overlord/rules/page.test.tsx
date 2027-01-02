/**
 * /admin/coord/overlord/rules as a whole, over made-up rules: the first line, the
 * lists and the place where you are. What each text says is pinned in
 * `_lib/*.test.ts`; the other `page.*.test.tsx` take one subject each.
 */

import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  address,
  button,
  FOUR_ANSWERS,
  headings,
  INTRODUCTION,
  isBefore,
  linesUnder,
  maybe,
  noRuleFor,
  ONLY_STOPPED,
  opened,
  part,
  readAgain,
  row,
  serveActivity,
  setUp,
  setWidth,
  tearDown,
  visit,
  wasHere,
} from "./__fixtures__/rulesPage";
import { fetchOverlordActivity } from "@/lib/api/operations/overlordActivity";
import { minutesAgo } from "../__fixtures__/activity";
import {
  clause,
  PROOF,
  RULES,
  TAB_CLOSES,
  TWICE,
} from "../_rules/__fixtures__/documents";
import { httpError } from "../_rules/__fixtures__/fakeCoord";
import { coord } from "../_shared/__fixtures__/twoDocuments";

beforeEach(setUp);
afterEach(tearDown);

const PROOF_ID = PROOF.clause_id;
const TWICE_ID = TWICE.clause_id;
const state = () => part("state");

describe("the first line", () => {
  it("says whether something is held up, what changed, and whether the runs follow", async () => {
    wasHere(3 * 24 * 60);
    coord.rules.edit(
      TWICE_ID,
      {
        action: "It tells the operator.",
        bounds: "Changed 2027-01-04 by an agent: shorter",
      },
      { at: minutesAgo(30) }
    );
    serveActivity({ runs: [{ at: minutesAgo(12), rules: 2, comments: 1 }] });
    await visit();
    await waitFor(() =>
      expect(state()).toHaveTextContent(
        "Nothing is held up." +
          " 1 suggestion waits for your yes or no; until then today's rules hold." +
          " 1 rule changed since Friday 14:05, by an agent." +
          "Followed by the one run since the last change." +
          " No case is left without a rule." +
          " Last run 12 minutes ago." +
          " As of 14:05."
      )
    );
    expect(state()).toHaveAttribute("data-health-level", "green");
  });

  it("says that a change is not in use until a run has read it", async () => {
    wasHere(60);
    coord.rules.edit(TWICE_ID, { action: "It asks." }, { at: minutesAgo(5) });
    await visit();
    await waitFor(() =>
      expect(state()).toHaveTextContent(
        "1 change is not in use yet: the next run reads it."
      )
    );
    expect(state()).toHaveAttribute("data-health-level", "green");
  });

  it("does not count a change that you only asked for", async () => {
    wasHere(60);
    coord.rules.edit(
      TAB_CLOSES.clause_id,
      { bounds: "Asked 2027-01-04: wait longer" },
      { at: minutesAgo(5) }
    );
    await visit();
    await waitFor(() =>
      expect(state()).toHaveTextContent("No rule changed since 13:05.")
    );
    expect(state()).toHaveTextContent(
      "1 rule waits for you: no session has taken the change you asked for yet."
    );
    expect(state()).toHaveAttribute("data-health-level", "red");
    expect(headings()).not.toContain("Changed1");
  });

  it("names the newest case that had no rule", async () => {
    serveActivity({ no_rule: [noRuleFor("one", "Two sessions, one branch.")] });
    await visit();
    await waitFor(() =>
      expect(state()).toHaveTextContent(
        "1 case had no rule: “Two sessions, one branch.”"
      )
    );
  });

  it("has nothing to compare with on your first visit", async () => {
    await visit();
    await waitFor(() =>
      expect(state()).toHaveTextContent(
        "The rules last changed on 24 December."
      )
    );
    expect(state()).not.toHaveTextContent(/changed since/);
    const asked = coord.rules.requests().map(({ route }) => route);
    expect(asked).not.toContain("versions");
  });
});

describe("above the rules", () => {
  it("stands who reads them, what you can do, and who “you” are", async () => {
    await visit();
    expect(part("intro")).toHaveTextContent(
      "/next-move and the checks of closed sessions read these rules before every decision. " +
        "Open one to change or delete it; every change can be taken back. " +
        "Your comment beats a rule, and a rule beats the command. " +
        "“The operator” and “you” mean this project's administrators."
    );
    expect(isBefore(part("intro"), part("search"))).toBe(true);
  });

  it("stands what it never does, and who holds it, when you open that line", async () => {
    const user = await visit();
    expect(part("limits")).toHaveTextContent(/^What it never does$/);
    await user.click(button("What it never does"));
    expect(
      within(part("limits"))
        .getAllByRole("listitem")
        .map((limit) => limit.textContent)
    ).toEqual([
      "A session with work left is never closed.Enforced by the runner, and coord.",
      "Nothing is written to a session that works.Enforced by coord.",
    ]);
  });

  it("stands what its words mean, in one line below the limits", async () => {
    const user = await visit();
    expect(isBefore(part("limits"), part("words"))).toBe(true);
    await user.click(button("Words used here"));
    expect(
      within(part("words"))
        .getAllByRole("listitem")
        .map((line) => line.textContent)
    ).toEqual([
      "run: one look at one session.",
      "second look: a run that was booked before: it reads what the first one wrote.",
    ]);
  });

  it("stands no line for words where the rules explain none", async () => {
    const introduction = INTRODUCTION.replace(/## Words(\n- .*)+/, "");
    coord.rules.serve(introduction, [PROOF]);
    await visit();
    expect(part("limits")).toBeVisible();
    expect(maybe("words")).toBeNull();
  });
});

describe("the lists", () => {
  it("open where a stopped session is judged, each rule under its question with one mark", async () => {
    await visit();
    expect(headings()).toEqual([
      "Suggested1",
      "Which sessions does it look at?",
      "How is a stopped session judged?",
      "How does a finished session end?",
      "Not sorted yet",
      "Deleted",
    ]);
    expect(part("heading-verdicts")).toHaveAttribute("aria-current", "true");
    expect(linesUnder("What do the answers mean?")).toEqual([
      "Every look ends in one of four answers from the commands",
    ]);
    await waitFor(() =>
      expect(linesUnder("When is a session finished?")).toEqual([
        "A session is finished only when every item has proof 2 found wrong since",
      ])
    );
    expect(maybe(`row-${ONLY_STOPPED.clause_id}`)).toBeNull();
    expect(screen.queryByTestId(/^overlord-rules-opened-/)).toBeNull();
  });

  it("show of every line that it opens", async () => {
    await visit();
    for (const line of screen.getAllByTestId(/^overlord-rules-row-/)) {
      expect(line.querySelector("svg")).toBeVisible();
    }
  });

  it("say of a list without rules why it is empty", async () => {
    coord.rules.serve(INTRODUCTION, [PROOF]);
    const user = await visit("?heading=suggested");
    expect(
      screen.getByText("Nothing is suggested at the moment.")
    ).toBeVisible();
    await user.click(part("heading-deleted"));
    expect(screen.getByText("No rule was deleted.")).toBeVisible();
  });

  it("put what needs a look first, and only while there is something", async () => {
    wasHere(60);
    coord.rules.edit(TWICE_ID, { action: "It stops." }, { at: minutesAgo(5) });
    serveActivity({ no_rule: [noRuleFor("one", "Two sessions, one branch.")] });
    await visit();
    await waitFor(() =>
      expect(headings().slice(0, 3)).toEqual([
        "Changed1",
        "Suggested1",
        "Cases without a rule1",
      ])
    );
  });
});

describe("the address", () => {
  it("leads to the rule that it names", async () => {
    await visit(`?rule=${TAB_CLOSES.clause_id}`);
    expect(part("heading-close")).toHaveAttribute("aria-current", "true");
    expect(opened(TAB_CLOSES.clause_id)).toBeInTheDocument();
    expect(row(TAB_CLOSES.clause_id)).toHaveAttribute("aria-expanded", "true");
    const scrolled = vi.mocked(Element.prototype.scrollIntoView).mock.contexts;
    expect(scrolled.map((element) => (element as Element).id)).toContain(
      `overlord-rule-${TAB_CLOSES.clause_id}`
    );
  });

  it("keeps the place where you are, and what does not belong to this page", async () => {
    const entries = window.history.length;
    const user = await visit("?from=menu");
    await user.click(part("heading-close"));
    expect(address()).toBe("?from=menu&heading=close");
    await user.click(row(TAB_CLOSES.clause_id));
    expect(address()).toBe(
      `?from=menu&heading=close&rule=${TAB_CLOSES.clause_id}`
    );
    await user.click(row(TAB_CLOSES.clause_id));
    expect(address()).toBe("?from=menu&heading=close");
    expect(maybe(`opened-${TAB_CLOSES.clause_id}`)).toBeNull();
    // "Back" leaves the page: it does not go through what you opened.
    expect(window.history).toHaveLength(entries);
  });

  it("shows the lists when it names one that this project does not have", async () => {
    await visit("?heading=long-gone");
    expect(part("heading-verdicts")).toHaveAttribute("aria-current", "true");
  });
});

describe("coming back to the page", () => {
  it("reads the rules again", async () => {
    await visit();
    const title = "Every look ends in one answer";
    coord.rules.edit(FOUR_ANSWERS.clause_id, { trigger: title });
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(() =>
      expect(row(FOUR_ANSWERS.clause_id)).toHaveTextContent(title)
    );
  });
});

describe("what cannot be read", () => {
  it("is not taken for no rules, and can be tried again", async () => {
    coord.rules.failOnce("read", httpError(503, { detail: "coord is busy" }));
    const user = await visit();
    expect(state()).toHaveTextContent(
      "Not known whether something is held up."
    );
    expect(state()).toHaveAttribute("data-health-level", "amber");
    expect(screen.getByText("The rules could not be read.")).toBeVisible();
    expect(headings()).toEqual([]);
    await user.click(button("Try again"));
    await waitFor(() =>
      expect(state()).toHaveTextContent("Nothing is held up.")
    );
    expect(headings()).toContain("How is a stopped session judged?");
  });

  it("leaves the last rules on the page and says how old they are", async () => {
    const user = await visit();
    coord.rules.failOnce("read", httpError(503));
    await readAgain(user);
    await waitFor(() =>
      expect(state()).toHaveTextContent(
        "Not known since 14:05. Nothing was held up then."
      )
    );
    expect(linesUnder("When is a session finished?")).toHaveLength(1);
  });

  it("is said of the runs too, in each place that speaks of them", async () => {
    vi.mocked(fetchOverlordActivity).mockRejectedValue(httpError(503));
    await visit(`?rule=${PROOF_ID}`);
    await waitFor(() =>
      expect(state()).toHaveTextContent(
        "Not known whether runs follow these rules, or which cases had no rule: the records could not be read."
      )
    );
    expect(state()).toHaveAttribute("data-health-level", "amber");
    expect(opened(PROOF_ID)).toHaveTextContent(
      "How often runs used it is not known: the records could not be read."
    );
  });

  it("is not green while it reads what the runs did", async () => {
    vi.mocked(fetchOverlordActivity).mockReturnValue(new Promise(() => {}));
    await visit();
    expect(state()).toHaveTextContent("Reading what the runs read…");
    expect(state()).toHaveAttribute("data-health-level", "amber");
  });
});

describe("a project without rules", () => {
  it("says that they are not set up there", async () => {
    coord.rules.serveNothing();
    await visit();
    expect(state()).toHaveTextContent(
      "This project has no rules for the overlord."
    );
    expect(headings()).toEqual([]);
  });
});

describe("on a large screen", () => {
  beforeEach(() => setWidth(2560));
  const beside = () =>
    screen.getByRole("complementary", { name: "The opened rule" });

  it("shows the topmost rule beside the list, and the next questions below it", async () => {
    const user = await visit();
    expect(
      within(beside()).getByTestId(
        `overlord-rules-opened-${FOUR_ANSWERS.clause_id}`
      )
    ).toBeInTheDocument();
    expect(linesUnder("When does its tab close?")).toHaveLength(1);
    expect(linesUnder("Not sorted yet")).toHaveLength(1);

    await user.click(row(TAB_CLOSES.clause_id));
    expect(
      within(beside()).getByRole("heading", { level: 2 })
    ).toHaveTextContent(
      "The tab of a finished session closes after ten minutes"
    );
    expect(part("heading-verdicts")).toHaveAttribute("aria-current", "true");
    expect(screen.getAllByTestId(/^overlord-rules-opened-/)).toHaveLength(1);

    await user.click(part("add"));
    expect(
      within(
        screen.getByRole("complementary", { name: "The new rule" })
      ).getByTestId("overlord-rules-form")
    ).toBeVisible();
    expect(screen.queryByTestId(/^overlord-rules-opened-/)).toBeNull();
  });

  it("names the topmost rule in the address as soon as you begin something with it", async () => {
    const user = await visit("?heading=finished");
    expect(address()).toBe("?heading=finished");
    await user.click(part("delete"));
    expect(address()).toBe(`?heading=verdicts&rule=${FOUR_ANSWERS.clause_id}`);
    await user.click(part("delete-confirm"));
    await waitFor(() =>
      expect(opened(FOUR_ANSWERS.clause_id)).toHaveTextContent(
        "Deleted on 4 January by you."
      )
    );
    // It stays beside the list, and its way back with it.
    expect(part("restore")).toBeVisible();
  });
});

describe("on a phone", () => {
  beforeEach(() => setWidth(360));

  it("has one closed line for what changed, and opens one list in place", async () => {
    wasHere(60);
    coord.rules.edit(TWICE_ID, { action: "It stops." }, { at: minutesAgo(5) });
    const user = await visit();
    await waitFor(() => expect(headings()[0]).toBe("Changed1"));
    expect(maybe(`changed-open-${TWICE_ID}`)).toBeNull();
    expect(screen.queryByTestId(/^overlord-rules-row-/)).toBeNull();

    await user.click(part("heading-changed"));
    expect(
      await screen.findByRole("region", { name: "Changed since 13:05" })
    ).toBeVisible();

    await user.click(part("heading-verdicts"));
    expect(maybe(`changed-open-${TWICE_ID}`)).toBeNull();
    expect(linesUnder("When is a session finished?")).toHaveLength(1);
    expect(isBefore(row(PROOF_ID), part("heading-close"))).toBe(true);
    await user.click(part("heading-close"));
    expect(maybe(`row-${PROOF_ID}`)).toBeNull();
    await user.click(part("heading-close"));
    expect(screen.queryByTestId(/^overlord-rules-row-/)).toBeNull();
  });

  it("has the sentence on who reads the rules at its foot", async () => {
    await visit();
    expect(isBefore(part("heading-deleted"), part("intro"))).toBe(true);
  });
});

describe("rules that are stored as one text", () => {
  it("can be read, and the page says why none can be added", async () => {
    coord.rules.serve(INTRODUCTION, [...RULES, clause("one-more")]);
    coord.rules.dropRows();
    await visit();
    expect(linesUnder("When is a session finished?")).toHaveLength(1);
    expect(part("add")).toBeDisabled();
    expect(
      screen.getByText(
        "None can be added: the rules of this project are stored as one text."
      )
    ).toBeVisible();
  });
});
