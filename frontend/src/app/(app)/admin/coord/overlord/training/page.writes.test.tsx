/**
 * /admin/coord/overlord/training: your yes and no to a comment, deleting one and
 * taking it back: what is written, and what the page says and shows afterwards.
 */

import { fireEvent, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  field,
  listed,
  maybe,
  opened,
  part,
  row,
  serveComments,
  setUp,
  setWidth,
  tearDown,
  visit,
} from "./__fixtures__/trainingPage";
import {
  DELETED,
  NO_WORDS,
  NOT_YOURS,
  RED_TESTS,
  RESTART,
} from "../_rules/__fixtures__/comments";
import { httpError } from "../_rules/__fixtures__/fakeCoord";
import type { Entry } from "../_rules/_lib/ruleModel";
import { asksBeforeYouLeave } from "../_shared/__fixtures__/navigation";
import { coord } from "../_shared/__fixtures__/twoDocuments";

/** What each button told the UI Bridge that it does. */
const effects = vi.hoisted(() => new Map<string, string | undefined>());
vi.mock("@qontinui/ui-bridge/react", async (original) => {
  const bridge = await original<typeof import("@qontinui/ui-bridge/react")>();
  return {
    ...bridge,
    useUIElement: (element: Parameters<typeof bridge.useUIElement>[0]) => {
      effects.set(element.id, element.customActions?.press?.effect);
      return bridge.useUIElement(element);
    },
  };
});

beforeEach(setUp);
afterEach(tearDown);

const REASON = "Why do you delete it? (optional)";
const IN_ORDER = [NOT_YOURS, RED_TESTS, RESTART, NO_WORDS].map(({ id }) => id);

const says = (comment: Entry, text: string | RegExp) =>
  waitFor(() => expect(opened(comment)).toHaveTextContent(text));

describe("“Is this right?”", () => {
  it("puts the comment in force after your yes, and leaves it where it stands", async () => {
    const user = await visit();
    await user.click(part("yes"));
    await says(NOT_YOURS, "In force. The next run reads it.");
    expect(coord.comments.sent()).toEqual([
      {
        id: NOT_YOURS.id,
        status: "active",
        bounds:
          'The operator: "no pushes on Fridays"\n' +
          "Changed 2027-01-04 by the operator: said yes to it on the Training page",
      },
    ]);
    expect(part("state")).toHaveTextContent(/^Nothing waits for you\./);
    expect(listed()).toEqual(IN_ORDER);
    expect(maybe("yes")).toBeNull();
    expect(part("edit")).toBeVisible();
    await waitFor(() =>
      expect(opened(NOT_YOURS)).toContainElement(
        document.activeElement as HTMLElement
      )
    );
  });

  it("keeps the sentence as your words when none were noted, so that it counts", async () => {
    const wordless = { ...NOT_YOURS.clause, bounds: "" };
    serveComments([{ ...NOT_YOURS, clause: wordless }]);
    const user = await visit();
    await user.click(part("yes"));
    await says(NOT_YOURS, "In force. The next run reads it.");
    expect(coord.comments.sent()).toMatchObject([
      {
        status: "active",
        bounds:
          'The operator, 2027-01-04: "Nothing is pushed on a Friday"\n' +
          "Changed 2027-01-04 by the operator: said yes to it on the Training page",
      },
    ]);
    expect(opened(NOT_YOURS)).toHaveTextContent("counts more than a rule");
    expect(opened(NOT_YOURS)).not.toHaveTextContent("It only shows an example");
  });

  it("deletes the comment after your no, and what you denied is not called your words", async () => {
    const user = await visit();
    await user.click(part("no"));
    await says(NOT_YOURS, "You can restore it.");
    expect(coord.comments.sent()).toEqual([
      {
        id: NOT_YOURS.id,
        status: "retired",
        bounds:
          'The operator: "no pushes on Fridays"\n' +
          "Changed 2027-01-04 by the operator: the operator did not say this",
      },
    ]);
    expect(row(NOT_YOURS)).toHaveTextContent(
      "An agent noted “no pushes on Fridays”deleted on 4 January"
    );
    const all = opened(NOT_YOURS);
    expect(all).not.toHaveTextContent("Your words");
    expect(all).toHaveTextContent("An agent had noted“no pushes on Fridays”");
    expect(all).toHaveTextContent(
      "Last changeDeleted on 4 January by you: you did not say this."
    );
  });

  it("asks you again when you restore what you refused, and says so before", async () => {
    const user = await visit();
    await user.click(part("no"));
    await says(NOT_YOURS, "You can restore it.");
    expect(part("does")).toHaveTextContent(
      "“Restore” asks you again whether it is right. No run follows it until you say yes."
    );
    await user.click(part("restore"));
    await says(NOT_YOURS, "Restored. No run follows it until you say yes.");
    expect(coord.comments.sent()).toMatchObject([
      { status: "retired" },
      { status: "proposed" },
    ]);
    expect(part("yes")).toBeEnabled();
    expect(part("state")).toHaveTextContent(/^1 comment waits for your/);
  });

  it("takes one answer and no second one", async () => {
    await visit();
    fireEvent.click(part("yes"));
    expect(part("yes")).toBeDisabled();
    expect(part("no")).toBeDisabled();
    await says(NOT_YOURS, "In force. The next run reads it.");
  });
});

describe("“Delete”", () => {
  it("asks first, deletes with your reason, and can be taken back on the spot", async () => {
    const user = await visit(`?comment=${RED_TESTS.id}`);
    await user.click(part("delete"));
    expect(part("delete-form")).toHaveFocus();
    expect(part("delete-form")).toHaveTextContent(
      "From the next run on it counts no more. You can restore it."
    );
    expect(coord.comments.sent()).toEqual([]);

    await user.type(field(REASON), "a rule says it");
    await user.click(part("delete-confirm"));
    await says(
      RED_TESTS,
      "Deleted. No run follows it from now on. You can restore it."
    );
    expect(coord.comments.sent()).toMatchObject([
      { id: RED_TESTS.id, status: "retired" },
    ]);
    expect(opened(RED_TESTS)).toHaveTextContent(
      "Deleted on 4 January by you: a rule says it."
    );
    expect(part("does")).toHaveTextContent(
      "“Restore” puts it back in force: the next run reads it."
    );
    expect(listed()).toEqual(IN_ORDER);

    await user.click(part("restore"));
    await says(RED_TESTS, "In force. The next run reads it.");
    expect(coord.comments.sent()).toMatchObject([
      { status: "retired" },
      { status: "active" },
    ]);
  });

  it("writes nothing when you keep the comment", async () => {
    const user = await visit(`?comment=${RED_TESTS.id}`);
    await user.click(part("delete"));
    await user.click(part("delete-cancel"));
    expect(maybe("delete-form")).toBeNull();
    expect(opened(RED_TESTS)).toContainElement(
      document.activeElement as HTMLElement
    );
    expect(coord.comments.sent()).toEqual([]);
  });

  it("keeps the question and your reason until it worked", async () => {
    const user = await visit(`?comment=${RED_TESTS.id}`);
    await user.click(part("delete"));
    await user.type(field(REASON), "a rule says it");
    coord.comments.failOnce("update", httpError(403));
    await user.click(part("delete-confirm"));
    await says(
      RED_TESTS,
      "Nothing was saved: only an administrator of this project can change this."
    );
    expect(field(REASON)).toHaveValue("a rule says it");

    // It is also there after a look at another comment.
    await user.click(row(RESTART));
    expect(row(RED_TESTS)).toHaveTextContent("not saved yet");
    expect(asksBeforeYouLeave()).toBe(true);
    await user.click(part(`go-on-${RED_TESTS.id}`));
    expect(field(REASON)).toHaveValue("a rule says it");
    await user.click(part("delete-confirm"));
    await says(RED_TESTS, "Deleted on 4 January by you: a rule says it.");
  });

  it("is taken back from the list of deleted ones too", async () => {
    const user = await visit(`?comment=${DELETED.id}`);
    await user.click(
      within(opened(DELETED)).getByRole("button", { name: "Restore" })
    );
    await says(DELETED, "In force. The next run reads it.");
    expect(coord.comments.sent()).toMatchObject([
      { id: DELETED.id, status: "active" },
    ]);
  });
});

describe("an answer that was lost", () => {
  it.each([
    ["yes", NOT_YOURS, [], "In force."],
    ["no", NOT_YOURS, [], "Deleted."],
    ["restore", DELETED, [], "In force."],
    ["delete-confirm", RED_TESTS, ["delete"], "Deleted."],
  ])(
    "to “%s” is not taken for somebody else's change when you press again",
    async (button, comment, before, done) => {
      const user = await visit(`?comment=${comment.id}`);
      for (const first of before) await user.click(part(first));
      coord.comments.failOnce("update", httpError(504), { applied: true });
      coord.comments.failOnce("read", httpError(504), { after: 1 });
      await user.click(part(button));
      await says(
        comment,
        "It may have been saved. You can press the button once more: nothing is written twice."
      );
      await user.click(part(button));
      await says(comment, done);
      expect(coord.comments.sent()).toHaveLength(1);
    }
  );
});

describe("the UI Bridge", () => {
  it("is told which buttons write, and that all others only show something", async () => {
    serveComments([NOT_YOURS, RED_TESTS, DELETED]);
    effects.clear();
    setWidth(2560);
    const user = await visit();
    await user.click(row(RED_TESTS));
    await user.click(part("delete"));
    await user.click(part("delete-cancel"));
    await user.click(part("edit"));
    await user.click(part("cancel"));
    await user.click(within(part("deleted")).getByRole("button"));
    await user.click(row(DELETED));

    const told = [...effects].filter(([id]) =>
      id.startsWith("overlord-training-")
    );
    const names = (effect: string) =>
      told
        .filter(([, does]) => does === effect)
        .map(([id]) => id.replace("overlord-training-", ""))
        .sort();
    expect(names("write")).toEqual([
      "delete-confirm",
      "no",
      "restore",
      "save",
      "yes",
    ]);
    expect(names("read")).toEqual([
      "add",
      "cancel",
      "delete",
      "delete-cancel",
      "edit",
      "history",
    ]);
    expect(told).toHaveLength(11);
  });
});
