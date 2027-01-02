/**
 * /admin/coord/overlord/rules: "Ask for a change" of a rule that a program carries
 * out, and the session that takes the request.
 */

import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  button,
  edit,
  field,
  INTRODUCTION,
  linesUnder,
  looked,
  loseTheAnswer,
  maybe,
  opened,
  part,
  readAgain,
  SAVED,
  setUp,
  slowComputer,
  spawned,
  tearDown,
  visit,
  write,
} from "./__fixtures__/rulesPage";
import type { fetchSpawnedAgent } from "@/lib/api/operations/agents";
import { sessionId } from "../__fixtures__/activity";
import { ONCE, PROOF, TAB_CLOSES } from "../_rules/__fixtures__/documents";
import { httpError } from "../_rules/__fixtures__/fakeCoord";
import { asksBeforeYouLeave } from "../_shared/__fixtures__/navigation";
import { coord } from "../_shared/__fixtures__/twoDocuments";

beforeEach(setUp);
afterEach(tearDown);

const PROOF_ID = PROOF.clause_id;
const TAB_ID = TAB_CLOSES.clause_id;
const TEXT = "The tab stays open for an hour";
const WANTED = "What should it do instead?";
const CLOSES = "When does its tab close?";
const state = () => part("state");

const HELD_UP =
  "1 rule waits for you: no session has taken the change you asked for yet.";

/** The computer that got the request answers this about its session. */
const answers = (...rows: { agent_session_id?: string; status?: string }[]) =>
  looked.mockResolvedValue({ worktrees: rows } as Awaited<
    ReturnType<typeof fetchSpawnedAgent>
  >);
/** The rule holds this request already. */
const asked = (line: string) =>
  coord.rules.serve(INTRODUCTION, [{ ...TAB_CLOSES, bounds: line }]);

async function ask() {
  const user = await visit(`?rule=${TAB_ID}`);
  await user.click(part("ask"));
  await user.type(field(WANTED), TEXT);
  await user.click(part("ask-send"));
  return user;
}

describe("“Ask for a change”", () => {
  it("says what it does, and keeps the request with the rule and its session", async () => {
    const user = await visit(`?rule=${TAB_ID}`);
    await user.click(part("ask"));
    expect(part("ask-form")).toHaveTextContent(
      "Today's rule stays in force. A session starts on one of your computers, changes the program and then this rule."
    );
    await user.type(field(WANTED), TEXT);
    await user.click(part("ask-send"));
    const request = await screen.findByTestId("overlord-rules-request");
    expect(request).toHaveTextContent(
      `You asked for a change on 4 January: “${TEXT}”`
    );
    expect(
      await within(request).findByRole("link", { name: "Open session" })
    ).toHaveAttribute("href", `/sessions/${sessionId(3)}`);
    expect(linesUnder(CLOSES)).toEqual([
      `${TAB_CLOSES.trigger} change asked for`,
    ]);
    expect(state()).toHaveTextContent("Nothing is held up.");
    expect(spawned).toHaveBeenCalledTimes(1);
    expect(maybe("ask")).toBeNull();
    // The rule says once who took it.
    expect(screen.getAllByText(/^A session /)).toHaveLength(1);
  });

  it("needs to know what the program should do", async () => {
    const user = await visit(`?rule=${TAB_ID}`);
    await user.click(part("ask"));
    await user.click(part("ask-send"));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Write what it should do instead."
    );
    expect(coord.rules.sent()).toEqual([]);
    expect(spawned).not.toHaveBeenCalled();
  });

  it("is held up by nothing while the session is being started", async () => {
    const start = slowComputer();
    await ask();
    await waitFor(() => expect(spawned).toHaveBeenCalled());
    await waitFor(() =>
      expect(linesUnder(CLOSES)).toEqual([
        `${TAB_CLOSES.trigger} change asked for`,
      ])
    );
    expect(state()).toHaveTextContent("Nothing is held up.");
    start();
    await screen.findByTestId("overlord-rules-request");
  });

  it("is found again when only the answer to it was lost", async () => {
    const user = await visit(`?rule=${TAB_ID}`);
    await user.click(part("ask"));
    await user.type(field(WANTED), TEXT);
    loseTheAnswer("update");
    await user.click(part("ask-send"));
    expect(await screen.findByText(/^It may have been saved\./)).toBeVisible();
    await user.click(part("ask-send"));
    expect(await screen.findByText(/^A session took it\./)).toBeVisible();
    expect(screen.queryByText(/^Nothing was saved/)).toBeNull();
    expect(spawned).toHaveBeenCalledTimes(1);
  });

  it("says so when it takes the place of an earlier request", async () => {
    coord.rules.serve(INTRODUCTION, [
      {
        ...TAB_CLOSES,
        bounds: `Asked 2027-01-02, session ${sessionId(5)}: It waits.`,
      },
      { ...ONCE, links: [`replaces ${TAB_ID}`] },
    ]);
    const user = await visit(`?rule=${ONCE.clause_id}`);
    await user.click(part("ask"));
    const earlier =
      "You asked for another change on 2 January: “It waits.” This request takes its place. The session that took it goes on until you stop it.";
    expect(part("ask-form")).toHaveTextContent(earlier);

    coord.rules.failOnce("update", httpError(403));
    await user.click(part("ask-send"));
    await screen.findByText(/^Nothing was saved: only an administrator/);
    expect(part("ask-form")).toHaveTextContent(earlier);

    const start = slowComputer();
    await user.click(part("ask-send"));
    await waitFor(() => expect(spawned).toHaveBeenCalled());
    // The rule holds the new one by now.
    expect(part("ask-form")).not.toHaveTextContent("You asked for another");
    start();
    await screen.findByTestId("overlord-rules-request");
  });
});

describe("a request that no session has taken", () => {
  it("waits for you, says why, and can be tried again", async () => {
    spawned.mockResolvedValueOnce(
      Response.json({ outcome: "all_capable_offline" }, { status: 409 })
    );
    const user = await ask();
    await waitFor(() => expect(state()).toHaveTextContent(HELD_UP));
    expect(state()).toHaveAttribute("data-health-level", "red");
    expect(opened(TAB_ID)).toHaveTextContent(
      "no session has taken it. The computers that could take it are switched off."
    );
    expect(opened(TAB_ID)).not.toHaveTextContent("No session has taken it yet");

    await user.click(part("heading-verdicts"));
    await user.click(button("show it"));
    const start = slowComputer();
    await user.click(part("ask-again"));
    expect(part("request")).toHaveTextContent("Asking…");
    start();
    await waitFor(() =>
      expect(part("request")).toHaveTextContent("A session took it.")
    );
    expect(state()).toHaveTextContent("Nothing is held up.");
    expect(spawned).toHaveBeenCalledTimes(2);
    expect(part("request")).toHaveTextContent(`“${TEXT}”`);
  });

  it("is not said to be free when nobody knows what became of it", async () => {
    spawned.mockResolvedValueOnce(Response.json({}, { status: 504 }));
    await ask();
    expect(
      await screen.findByText(
        /A session may have started: look at the sessions before you try again\./
      )
    ).toBeVisible();
  });

  it("starts no second session while it knows of one whose number could not be noted", async () => {
    coord.rules.failOnce("update", httpError(403), { after: 1 });
    await ask();
    expect(
      await screen.findByText(
        /^A session has started\..* Its number could not be noted here\./
      )
    ).toBeVisible();
    expect(opened(TAB_ID)).not.toHaveTextContent("No session has taken it yet");
    expect(maybe("ask-again")).toBeNull();
    expect(part("withdraw")).toBeVisible();
  });

  it("says later where to look before you try again", async () => {
    asked(`Asked 2027-01-03: ${TEXT}`);
    await visit(`?rule=${TAB_ID}`);
    expect(state()).toHaveTextContent(HELD_UP);
    expect(part("request")).toHaveTextContent(
      "No session has taken it yet. One may have started all the same: look at the sessions before you try again."
    );
    expect(
      within(part("request")).getByRole("link", { name: "the sessions" })
    ).toHaveAttribute("href", "/sessions");
    expect(part("ask-again")).toBeEnabled();
  });

  it("is said again after you changed the rule itself", async () => {
    coord.rules.serve(INTRODUCTION, [
      {
        ...PROOF,
        bounds: `${PROOF.bounds}\nAsked 2027-01-03: Ask twice first.`,
      },
    ]);
    const user = await edit(PROOF_ID);
    await write(user, "Why", "Another reason.");
    await user.click(part("save"));
    await waitFor(() => expect(opened(PROOF_ID)).toHaveTextContent(SAVED));
    expect(part("request")).toHaveTextContent("No session has taken it yet.");
  });
});

describe("the session that got a request", () => {
  beforeEach(() => asked(`Asked 2027-01-03, session ${sessionId(5)}: ${TEXT}`));

  it("is asked for again until it is there", async () => {
    answers({ status: "pending" });
    const user = await visit(`?rule=${TAB_ID}`);
    await waitFor(() =>
      expect(part("request")).toHaveTextContent("A session is starting for it.")
    );
    expect(state()).toHaveTextContent("Nothing is held up.");
    answers({ agent_session_id: sessionId(3) });
    await readAgain(user);
    await waitFor(() =>
      expect(
        screen.getByRole("link", { name: "Open session" })
      ).toHaveAttribute("href", `/sessions/${sessionId(3)}`)
    );
  });

  it("waits for you when it never started, and can be tried again", async () => {
    answers({ status: "abandoned" });
    const user = await visit(`?rule=${TAB_ID}`);
    await waitFor(() => expect(state()).toHaveTextContent(HELD_UP));
    expect(part("request")).toHaveTextContent("No session started for it.");
    expect(screen.queryByRole("link", { name: "Open session" })).toBeNull();
    answers({ agent_session_id: sessionId(3) });
    await user.click(part("ask-again"));
    await waitFor(() =>
      expect(part("request")).toHaveTextContent("A session took it.")
    );
    expect(spawned).toHaveBeenCalledTimes(1);
    expect(state()).toHaveTextContent("Nothing is held up.");
  });

  it("is not known when that could not be read, and is asked for again", async () => {
    looked.mockRejectedValue(httpError(503));
    const user = await visit(`?rule=${TAB_ID}`);
    await waitFor(() =>
      expect(state()).toHaveTextContent(
        "Not known whether a session has taken the change you asked for."
      )
    );
    expect(state()).toHaveAttribute("data-health-level", "amber");
    expect(part("request")).toHaveTextContent(
      "A session took it. Where that session stands could not be read."
    );
    answers({ agent_session_id: sessionId(3) });
    await readAgain(user);
    await waitFor(() =>
      expect(state()).not.toHaveTextContent("Not known whether a session")
    );
  });
});

describe("“Take the request back”", () => {
  it("keeps the link to its session, and your text for another try", async () => {
    const user = await ask();
    await screen.findByRole("link", { name: "Open session" });
    await user.click(part("withdraw"));
    await waitFor(() => expect(maybe("request")).toBeNull());
    expect(opened(TAB_ID)).toHaveTextContent(
      "The request is withdrawn. Its session goes on until you stop it."
    );
    expect(
      screen.getByRole("link", { name: "Open its session" })
    ).toHaveAttribute("href", `/sessions/${sessionId(3)}`);
    await user.click(part("ask"));
    expect(field(WANTED)).toHaveValue(TEXT);
    // The page filled it in: nothing would be lost.
    expect(asksBeforeYouLeave()).toBe(false);
  });

  it("does not fail when only the answer to it was lost", async () => {
    const user = await ask();
    await screen.findByTestId("overlord-rules-request");
    loseTheAnswer("update");
    await user.click(part("withdraw"));
    expect(await screen.findByText(/^It may have been saved\./)).toBeVisible();
    await user.click(part("withdraw"));
    expect(
      await screen.findByText(/^The request is withdrawn\./)
    ).toBeVisible();
    expect(maybe("request")).toBeNull();
  });
});
