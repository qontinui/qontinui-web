/**
 * /admin/coord/overlord/training for a member of the project who does not
 * administer it: everything can be read, and nothing can be changed.
 */

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  opened,
  part,
  serveActivity,
  serveComments,
  setUp,
  tearDown,
  visit,
} from "./__fixtures__/trainingPage";
import { decisionId, minutesAgo, sessionId } from "../__fixtures__/activity";
import { comment, COMMENTS, RESTART } from "../_rules/__fixtures__/comments";
import { PROOF } from "../_rules/__fixtures__/documents";
import type { Entry } from "../_rules/_lib/ruleModel";
import { arriveAt } from "../_shared/__fixtures__/navigation";
import { readAs } from "../_shared/__fixtures__/reader";
import { coord } from "../_shared/__fixtures__/twoDocuments";
import {
  emptyBoxes,
  pressAll,
  settled,
  textOf,
} from "../_shared/__fixtures__/walk";
import OverlordTrainingPage from "./page";

/** One comment of every kind that the page shows in its own way. */
const EVERY_KIND = [
  ...COMMENTS,
  comment("said-in-two-sessions", "2026-12-01", {
    links: [
      "kind:general",
      "operator 2026-12-01",
      `session ${sessionId(1)}`,
      `session ${sessionId(2)}`,
    ],
  }),
];

const note = () => screen.queryByTestId("overlord-member-note");

/** What an opened comment says, without its buttons. */
const read = (entry: Entry) => textOf(opened(entry));
/** Only who can do it is told what buttons do, and what to do about a rule. */
const withoutAdvice = (text: string) =>
  text
    .replace(/“(Yes|Restore)”.*(?=Last change)/, "")
    .replace("Edit the rule, or delete the comment.", "");

beforeEach(() => {
  setUp();
  serveComments(EVERY_KIND);
  serveActivity({
    overruled: [
      {
        decision: { id: decisionId(7), session: null },
        rule: PROOF.clause_id,
        comment: RESTART.id,
        at: minutesAgo(7),
      },
    ],
  });
  readAs("developer");
});
afterEach(tearDown);

describe("a member of the project", () => {
  it("can press every button: none changes anything or leads to a form", async () => {
    await visit();
    expect(part("state")).toHaveTextContent(/^1 comment waits for your/);
    expect(note()).toHaveTextContent(
      "You read this page as a member of the project. “You” on it means its administrators: only they can change something here."
    );
    expect(screen.queryByText(/“You” here means/)).toBeNull();
    expect(await pressAll()).toEqual(
      expect.arrayContaining([
        ...EVERY_KIND.map(({ id }) => `overlord-training-row-${id}`),
        "Read the comments again",
      ])
    );
    expect(coord.comments.sent()).toEqual([]);
  });

  it("sees no button for an instant while their projects are still read", async () => {
    readAs("developer", { loading: true });
    arriveAt("/admin/coord/overlord/training");
    const { rerender } = render(<OverlordTrainingPage />);
    await settled();
    expect(coord.comments.requests()).toHaveLength(2);
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(note()).toBeNull();

    readAs("developer");
    rerender(<OverlordTrainingPage />);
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

  it.each(EVERY_KIND)(
    "reads of $id what an administrator reads",
    async (entry) => {
      await visit(`?comment=${entry.id}`);
      const text = read(entry);
      expect(emptyBoxes(opened(entry))).toEqual([]);
      cleanup();
      readAs("admin");
      await visit(`?comment=${entry.id}`);
      expect(text).toBe(withoutAdvice(read(entry)));
    }
  );
});
