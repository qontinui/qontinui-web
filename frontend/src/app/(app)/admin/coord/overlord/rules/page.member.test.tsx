/**
 * /admin/coord/overlord/rules for a member of the project who does not administer
 * it: everything can be read, and nothing can be changed.
 */

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  FOUR_ANSWERS,
  headings,
  INTRODUCTION,
  linesUnder,
  noRuleFor,
  ONLY_STOPPED,
  opened,
  part,
  serveActivity,
  setUp,
  spawned,
  tearDown,
  visit,
  wasHere,
} from "./__fixtures__/rulesPage";
import { minutesAgo, sessionId } from "../__fixtures__/activity";
import {
  clause,
  ONCE,
  PROOF,
  RESTART_LEFT,
  RULES,
  TAB_CLOSES,
  TWICE,
} from "../_rules/__fixtures__/documents";
import { takeOver } from "../_rules/_lib/suggestions";
import {
  arriveAt,
  asksBeforeYouLeave,
} from "../_shared/__fixtures__/navigation";
import { readAs } from "../_shared/__fixtures__/reader";
import { coord } from "../_shared/__fixtures__/twoDocuments";
import {
  changing,
  emptyBoxes,
  pressAll,
  settled,
  textOf,
} from "../_shared/__fixtures__/walk";
import OverlordRulesPage from "./page";

/** One entry of every kind that the page shows in its own way. */
const EVERY_KIND = [
  ONLY_STOPPED,
  FOUR_ANSWERS,
  ...RULES,
  { ...TAB_CLOSES, clause_id: "asked", bounds: "Asked 2027-01-03: Wait." },
  {
    ...TAB_CLOSES,
    clause_id: "asked-and-taken",
    bounds: `Asked 2027-01-03, session ${sessionId(5)}: Wait longer.`,
  },
  clause("a-new-rule", { status: "proposed" }),
  clause("for-the-program", {
    status: "proposed",
    links: [`replaces ${TAB_CLOSES.clause_id}`],
  }),
  clause("waits-to-land", {
    status: "proposed",
    links: ["pr qontinui/qontinui-web#42"],
  }),
  {
    ...FOUR_ANSWERS,
    clause_id: "taken-over",
    status: "proposed" as const,
    links: [...FOUR_ANSWERS.links, `replaces ${FOUR_ANSWERS.clause_id}`],
  },
  clause("deleted", { status: "retired" }),
  {
    ...ONCE,
    clause_id: "used",
    status: "retired" as const,
    bounds: `Changed 2027-01-02 by the operator: ${takeOver(TWICE.clause_id)}`,
  },
];
const ids = EVERY_KIND.map(({ clause_id }) => clause_id);

/** What a member cannot press is not explained to them either. */
const BESIDE_BUTTONS = [
  "Edit the rule, or delete the comment.",
  "With your yes its text goes into today's rule, and the suggestion stands under “Deleted” as used. “Undo” takes both back.",
  "With your yes it is a rule like any other. “Undo” makes it a suggestion again.",
  "A program carries this rule out, so a new text alone changes nothing. Ask for a change; the suggestion stays on the list until you reject it.",
];

const note = () => screen.queryByTestId("overlord-member-note");

beforeEach(() => {
  setUp();
  coord.rules.serve(INTRODUCTION, EVERY_KIND);
  serveActivity({
    no_rule: [noRuleFor("the-case", "Two sessions own one branch.")],
    overruled: [
      {
        decision: { id: "the-decision", session: null },
        rule: PROOF.clause_id,
        comment: RESTART_LEFT.clause_id,
        at: minutesAgo(60),
      },
    ],
  });
  // Since the last visit one rule was changed and another one deleted.
  wasHere(60);
  const at = minutesAgo(5);
  coord.rules.edit(
    TWICE.clause_id,
    {
      action: "It stops.",
      bounds: "Changed 2027-01-04 by an agent: it never helped",
    },
    { at }
  );
  coord.rules.edit(ONLY_STOPPED.clause_id, { status: "retired" }, { at });
  readAs("developer");
});
afterEach(tearDown);

describe("a member of the project", () => {
  it("can press every button: none changes anything or leads to a form", async () => {
    await visit();
    await waitFor(() =>
      expect(headings().slice(0, 3)).toEqual([
        "Changed2",
        "Suggested5",
        "Cases without a rule1",
      ])
    );
    expect(note()).toHaveTextContent(
      "You read this page as a member of the project. “You” on it means its administrators: only they can change something here."
    );
    expect(part("intro")).toHaveTextContent(
      "/next-move and the checks of closed sessions read these rules before every decision. Your comment beats a rule, and a rule beats the command. “The operator” and “you” mean this project's administrators."
    );
    const pressed = await pressAll();
    expect(pressed).toEqual(
      expect.arrayContaining([
        ...ids.map((id) => `overlord-rules-row-${id}`),
        "overlord-rules-history",
        "overlord-rules-older",
        `overlord-rules-changed-open-${TWICE.clause_id}`,
        "Read the rules again",
      ])
    );
    expect(coord.rules.sent()).toEqual([]);
    expect(spawned).not.toHaveBeenCalled();
  });

  it("sees no button for an instant while their projects are still read", async () => {
    readAs("developer", { loading: true });
    arriveAt("/admin/coord/overlord/rules");
    const { rerender } = render(<OverlordRulesPage />);
    await settled();
    expect(coord.rules.requests()).toHaveLength(2);
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(note()).toBeNull();

    readAs("developer");
    rerender(<OverlordRulesPage />);
    await settled();
    expect(part("search")).toBeVisible();
    expect(note()).toBeVisible();
  });

  it("is kept from it by the page: an administrator is not", async () => {
    readAs("admin");
    await visit();
    expect(note()).toBeNull();
    await expect(pressAll()).rejects.toThrow("Changes something");
  });

  it.each(ids)("reads of %s all that is not about a button", async (id) => {
    const look = async () => {
      await visit(`?rule=${id}`);
      await waitFor(() =>
        expect(opened(id)).not.toHaveTextContent("A session is starting")
      );
      return opened(id);
    };
    const seen = await look();
    const text = textOf(seen);
    expect(emptyBoxes(seen)).toEqual([]);
    cleanup();
    readAs("admin");
    const all = BESIDE_BUTTONS.reduce(
      (words, one) => words.replace(one, ""),
      textOf(await look())
    );
    expect(text).toBe(all);
  });

  it.each(["?add=new", `?add=${RESTART_LEFT.clause_id}`])(
    "sees the page without the form that %s asks for",
    async (search) => {
      await visit(search);
      expect(linesUnder("What do the answers mean?")).toHaveLength(1);
      expect(changing()).toEqual([]);
      expect(asksBeforeYouLeave()).toBe(false);
    }
  );
});
