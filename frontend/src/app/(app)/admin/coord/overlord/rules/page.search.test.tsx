/** /admin/coord/overlord/rules: the search over every text of the rules. */

import { screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  edit,
  headings,
  INTRODUCTION,
  linesUnder,
  maybe,
  opened,
  part,
  row,
  setUp,
  setWidth,
  tearDown,
  visit,
  write,
} from "./__fixtures__/rulesPage";
import {
  ONCE,
  PROOF,
  TAB_CLOSES,
  TWICE,
} from "../_rules/__fixtures__/documents";
import { coord } from "../_shared/__fixtures__/twoDocuments";

beforeEach(setUp);
afterEach(tearDown);

const TWICE_ID = TWICE.clause_id;
const found = () => screen.getAllByTestId(/^overlord-rules-row-/);

describe("the search", () => {
  it("says how many rules hold the words, and where they stand when the title does not", async () => {
    const user = await visit();
    await user.type(part("search"), "third message");
    expect(screen.getByText("1 rule holds “third message”.")).toBeVisible();
    expect(linesUnder("Not sorted yet")).toEqual([
      "It writes at most twice about the same thing in Then",
    ]);
    expect(found()).toHaveLength(1);
    expect(part("heading-verdicts")).not.toHaveAttribute("aria-current");

    await user.clear(part("search"));
    await user.type(part("search"), "once is enough");
    expect(linesUnder("Suggested")).toEqual([
      "It writes only once about the same thing in your words",
    ]);

    await user.clear(part("search"));
    await user.type(part("search"), "session");
    expect(screen.getByText(/^\d rules hold “session”\.$/)).toHaveTextContent(
      `${found().length} rules hold “session”.`
    );
  });

  it("finds your words by the day on which you said them", async () => {
    const user = await visit();
    await user.type(part("search"), "done 17 October");
    expect(linesUnder("When is a session finished?")).toEqual([
      "A session is finished only when every item has proof in your words",
    ]);
  });

  it("says when no rule holds the words, and goes back to the lists", async () => {
    const user = await visit();
    await user.type(part("search"), "no such thing");
    expect(screen.getByText("No rule holds “no such thing”.")).toBeVisible();
    await user.click(part("search-clear"));
    expect(part("search")).toHaveValue("");
    expect(linesUnder("When is a session finished?")).toHaveLength(1);
  });

  it("shows each rule once, also a deleted one that you opened in its old place", async () => {
    coord.rules.serve(INTRODUCTION, [
      PROOF,
      {
        ...TWICE,
        status: "retired",
        bounds: "Changed 2027-01-02 by an agent: too long",
      },
    ]);
    const user = await visit(`?heading=other&rule=${TWICE_ID}`);
    expect(row(TWICE_ID)).toBeVisible();
    await user.type(part("search"), "third message");
    expect(found()).toEqual([row(TWICE_ID)]);
    expect(linesUnder("Deleted")).toHaveLength(1);
  });

  it("opens a rule in its place, which is there when the search is cleared", async () => {
    const user = await visit();
    await user.type(part("search"), "ten minutes");
    await user.click(row(TAB_CLOSES.clause_id));
    expect(opened(TAB_CLOSES.clause_id)).toBeVisible();
    await user.click(part("search-clear"));
    expect(part("heading-close")).toHaveAttribute("aria-current", "true");
    expect(opened(TAB_CLOSES.clause_id)).toBeVisible();
  });

  it("keeps what you have not saved in sight, and does not count it", async () => {
    const user = await edit(TWICE_ID);
    await write(user, "Then", "It waits.");
    await user.type(part("search"), "ten minutes");
    expect(screen.getByText("1 rule holds “ten minutes”.")).toBeVisible();
    expect(linesUnder("Not sorted yet")).toEqual([
      "It writes at most twice about the same thing not saved yet",
    ]);
    expect(part("form")).toBeVisible();
  });

  it("keeps the focus while an opened form goes from the list and comes back", async () => {
    const user = await edit(TWICE_ID);
    await user.type(part("search"), "ten");
    expect(maybe("form")).toBeNull();
    await user.keyboard("{Backspace}{Backspace}{Backspace}");
    expect(part("form")).toBeVisible();
    await user.keyboard("ten minutes");
    expect(part("search")).toHaveValue("ten minutes");
  });

  it("shows what it found beside the list on a large screen", async () => {
    setWidth(2560);
    const user = await visit();
    await user.type(part("search"), "once is enough");
    expect(opened(ONCE.clause_id)).toBeVisible();
    await user.clear(part("search"));
    await user.type(part("search"), "no such thing");
    await waitFor(() =>
      expect(screen.queryByTestId(/^overlord-rules-opened-/)).toBeNull()
    );
    expect(headings()).toHaveLength(6);
  });
});
