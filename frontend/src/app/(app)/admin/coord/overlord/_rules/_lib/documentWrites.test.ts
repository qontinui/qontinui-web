import { beforeEach, describe, expect, it, vi } from "vitest";
import { NO_CONNECTION_MESSAGE } from "@/services/http-client";
import type { ProjectPin } from "@/services/http-client";
import {
  clause,
  ONCE,
  PREAMBLE,
  PROOF,
  RULES,
  TWICE,
} from "../__fixtures__/documents";
import { coord, httpError } from "../__fixtures__/fakeCoord";
import { readDocument } from "./documentRead";
import type { ServedDocument } from "./documentRead";
import { documentWrites } from "./documentWrites";
import type { WritingPage } from "./entryWrite";
import { draftOf, newRule, RULES_DOCUMENT } from "./ruleModel";
import type { Entry } from "./ruleModel";

vi.mock("@/lib/api/operations/coordPromptDocuments", async () => {
  const { routes } = await import("../__fixtures__/fakeCoord");
  return routes;
});
const spawnAgent = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/operations/agents", () => ({ spawnAgent }));

const PIN = { tenant: "t-page" };
const NO_ANSWER = httpError(504, { detail: "no answer in time" });
const IN_FORCE = "Saved. The next run reads it.";
const PROOF_ID = PROOF.clause_id;
const TWICE_ID = TWICE.clause_id;
const ONCE_ID = ONCE.clause_id;
const AGENT = "11111111-2222-4333-8444-555555555555";

/** The page: what it shows, in which project it is now, and its day. */
let shown: ServedDocument | null;
let pinNow: () => ProjectPin | null;
let today: string;
/** What somebody else does as soon as the page has read the document once more. */
let meanwhile: (() => void) | null;
const page: WritingPage = {
  name: RULES_DOCUMENT,
  shown: () => shown?.entries ?? [],
  reread: async (pin) => {
    shown = await readDocument(RULES_DOCUMENT, pin);
    meanwhile?.();
    meanwhile = null;
    return shown;
  },
  pinForSend: () => pinNow(),
  today: () => today,
};
const writes = documentWrites(page);

const entry = (id: string): Entry => {
  const found = page.shown().find((e) => e.id === id);
  if (!found) throw new Error(`the page shows no ${id}`);
  return found;
};

async function open(rows = RULES): Promise<void> {
  coord.serve(PREAMBLE, rows);
  await page.reread(PIN);
}

/** From now on the page is in another project, after `n` more looks at it. */
const turnAfter = (n: number) => {
  let looks = 0;
  pinNow = () => ((looks += 1) > n ? { tenant: "t-other" } : PIN);
};
const askedIn = () => new Set(coord.requests().map((r) => r.tenant));

beforeEach(async () => {
  pinNow = () => PIN;
  today = "2027-01-05";
  meanwhile = null;
  spawnAgent.mockReset();
  await open();
});

const NOT_BY_TEXT =
  "Nothing was saved: a program carries this rule out, and a new text does not reach it. Ask for a change instead.";

describe("a change", () => {
  const reword = (rule = entry(TWICE_ID)) =>
    writes.change(rule, { ...draftOf(rule), then: "It stops." }, "too long");

  it("sends the changed fields in the page's project, and returns what coord kept", async () => {
    const result = await reword();
    expect(coord.sent()).toEqual([
      {
        id: TWICE_ID,
        action: "It stops.",
        bounds:
          "Why: A third message never helped.\nChanged 2027-01-05 by the operator: too long",
      },
    ]);
    expect(askedIn()).toEqual(new Set(["t-page"]));
    expect(result).toEqual({
      ok: true,
      entry: entry(TWICE_ID),
      message: IN_FORCE,
    });
    expect(entry(TWICE_ID)).toMatchObject({
      then: "It stops.",
      changed: { date: "2027-01-05", by: "the operator", text: "too long" },
    });
  });

  it("keeps the operator's words about it with the rule", async () => {
    const rule = entry(TWICE_ID);
    const said = { date: "2027-01-05", text: "two are enough" };
    await writes.change(rule, draftOf(rule), "", said);
    expect(entry(TWICE_ID).words).toEqual([said]);
  });

  it("writes no text into a rule that a program alone carries out", async () => {
    await open([{ ...TWICE, links: ["change-by:program"] }]);
    await expect(reword()).resolves.toMatchObject({
      why: "refused",
      message: NOT_BY_TEXT,
    });
    expect(coord.sent()).toEqual([]);
  });

  it("sends nothing when the rule already reads like this", async () => {
    const rule = entry(TWICE_ID);
    await expect(
      writes.change(rule, draftOf(rule), "no change")
    ).resolves.toMatchObject({
      ok: true,
      message: "It already reads like this.",
    });
    expect(coord.sent()).toEqual([]);
  });

  it("never covers what somebody else wrote since", async () => {
    const before = entry(TWICE_ID);
    coord.edit(TWICE_ID, { action: "It asks a colleague." });
    const result = await reword(before);
    expect(result).toEqual({
      ok: false,
      why: "changed_meanwhile",
      message:
        "Nothing was saved: somebody changed this after you opened the page.",
      now: entry(TWICE_ID),
    });
    expect(entry(TWICE_ID).then).toBe("It asks a colleague.");
    expect(coord.sent()).toEqual([]);

    coord.edit(TWICE_ID, { status: "retired" });
    await expect(reword(before)).resolves.toMatchObject({
      message:
        "Nothing was saved: somebody deleted this after you opened the page.",
      now: { state: "deleted" },
    });

    coord.remove(TWICE_ID);
    await expect(reword(before)).resolves.toMatchObject({
      why: "changed_meanwhile",
      message:
        "Nothing was saved: somebody removed this after you opened the page.",
      now: null,
    });
  });

  it("says so when somebody else saved a change at the same moment", async () => {
    meanwhile = () => coord.edit(TWICE_ID, { trigger: "Their title" });
    const result = await reword();
    expect(result).toEqual({
      ok: true,
      entry: entry(TWICE_ID),
      message: `${IN_FORCE} Somebody else saved a change at the same moment: check that it still reads as you want it.`,
    });
    expect(entry(TWICE_ID)).toMatchObject({
      title: "Their title",
      then: "It stops.",
    });
  });

  it("puts a deleted rule back in force with the text that you saved", async () => {
    coord.edit(TWICE_ID, { status: "retired" });
    await page.reread(PIN);
    await expect(reword()).resolves.toMatchObject({
      ok: true,
      entry: { state: "in_force", then: "It stops." },
      message: "Saved, and in force again. The next run reads it.",
    });
    expect(coord.sent()).toHaveLength(1);

    // Also when you changed nothing of it.
    coord.edit(TWICE_ID, { status: "retired" });
    await page.reread(PIN);
    const rule = entry(TWICE_ID);
    await writes.change(rule, draftOf(rule), "");
    expect(entry(TWICE_ID).state).toBe("in_force");
  });

  it("can be followed by others, each on top of what the last one gave back", async () => {
    let now: Entry | null = entry(TWICE_ID);
    const steps = [
      (rule: Entry) => reword(rule),
      (rule: Entry) => writes.setState(rule, "retired", "never used"),
      (rule: Entry) => writes.setState(rule, "active", "restored"),
      (rule: Entry) =>
        writes.change(rule, { ...draftOf(rule), why: "Two are enough." }, ""),
    ];
    for (const step of steps) {
      const result = await step(now as Entry);
      expect(result).toMatchObject({ ok: true });
      now = result.ok ? result.entry : null;
    }
    expect(now).toMatchObject({
      state: "in_force",
      then: "It stops.",
      why: "Two are enough.",
    });
  });

  it("is not stopped by your own “Delete” and “Restore” since you began to write", async () => {
    const before = entry(TWICE_ID);
    await writes.setState(before, "retired", "never used");
    await writes.setState(entry(TWICE_ID), "active", "restored");
    await expect(reword(before)).resolves.toMatchObject({
      ok: true,
      entry: { state: "in_force", then: "It stops." },
    });
  });

  it("can then be made on top of the present text", async () => {
    const before = entry(TWICE_ID);
    coord.edit(TWICE_ID, { action: "It asks a colleague." });
    const result = await reword(before);
    if (result.ok || !result.now) throw new Error("expected the present text");
    await expect(reword(result.now)).resolves.toMatchObject({ ok: true });
    expect(entry(TWICE_ID).then).toBe("It stops.");
  });

  it("is not sent when the project of the page is not known", async () => {
    const rule = entry(TWICE_ID);
    const asked = coord.requests().length;
    pinNow = () => null;
    await expect(reword(rule)).resolves.toEqual({
      ok: false,
      why: "refused",
      message:
        "Nothing was saved: the project of this page changed, or it is not known. Reload the page.",
      now: rule,
    });
    expect(coord.requests()).toHaveLength(asked);
  });

  it("is made in the project in which it was started, also when the page turns to another", async () => {
    turnAfter(1);
    await expect(reword()).resolves.toMatchObject({ ok: true });
    expect(coord.sent()).toHaveLength(1);
    expect(askedIn()).toEqual(new Set(["t-page"]));
  });

  it("is not sent when the rule cannot be read first", async () => {
    coord.failOnce("clauses", httpError(503));
    await expect(reword()).resolves.toMatchObject({
      why: "refused",
      message:
        "Nothing was saved: the text could not be read once more before saving. Try again.",
    });
    expect(coord.sent()).toEqual([]);
  });

  it("is not sent for a rule that is one block of text", async () => {
    await open([clause(TWICE_ID, { body: "- **trigger:** a" })]);
    await expect(reword()).resolves.toMatchObject({
      why: "refused",
      message:
        "Nothing was saved: this is stored as one block of text and cannot be changed here.",
    });
    expect(coord.sent()).toEqual([]);
  });

  it("says in plain words that coord refused it", async () => {
    coord.failOnce("update", httpError(403));
    await expect(reword()).resolves.toMatchObject({
      why: "refused",
      message:
        "Nothing was saved: only an administrator of this project can change this.",
    });
    coord.failOnce("update", httpError(400, { detail: "the text is empty" }));
    await expect(reword()).resolves.toMatchObject({
      why: "refused",
      message: "Nothing was saved: the text is empty",
    });
  });

  it("says that nothing was saved when there was no connection", async () => {
    const offline = {
      why: "refused",
      message: "No connection to the server. Nothing was saved.",
    };
    coord.failOnce("update", new Error(NO_CONNECTION_MESSAGE));
    await expect(reword()).resolves.toMatchObject(offline);
    coord.failOnce("read", new Error(NO_CONNECTION_MESSAGE));
    await expect(reword()).resolves.toMatchObject(offline);
  });

  it("is saved when its answer was lost and the rule reads like it", async () => {
    coord.failOnce("update", NO_ANSWER, { applied: true });
    await expect(reword()).resolves.toMatchObject({
      ok: true,
      entry: { then: "It stops." },
      message: IN_FORCE,
    });
  });

  it("is never called 'not saved' when its answer was lost", async () => {
    const unknown = {
      ok: false,
      why: "unknown",
      message:
        "It may have been saved. You can press the button once more: nothing is written twice.",
    };
    coord.failOnce("update", NO_ANSWER);
    await expect(reword()).resolves.toMatchObject(unknown);

    coord.failOnce("update", NO_ANSWER, { applied: true });
    coord.failOnce("clauses", httpError(503), { after: 1 });
    await expect(reword()).resolves.toMatchObject({ ...unknown, now: null });
  });

  it("is known for your own when you repeat it, also on the next day", async () => {
    const before = entry(TWICE_ID);
    const said = { date: today, text: "two are enough" };
    const save = () =>
      writes.change(
        before,
        { ...draftOf(before), then: "It stops." },
        "",
        said
      );
    coord.failOnce("update", NO_ANSWER, { applied: true });
    coord.failOnce("clauses", httpError(503), { after: 1 });
    await expect(save()).resolves.toMatchObject({ why: "unknown" });

    today = said.date = "2027-01-06";
    await expect(save()).resolves.toMatchObject({
      ok: true,
      entry: { then: "It stops.", words: [{ text: "two are enough" }] },
      message: IN_FORCE,
    });
    expect(coord.sent()).toHaveLength(1);
  });

  it("is saved when coord said so, also when it cannot be read back", async () => {
    coord.failOnce("clauses", httpError(503), { after: 1 });
    await expect(reword()).resolves.toEqual({
      ok: true,
      entry: null,
      message: IN_FORCE,
    });
  });
});

describe("the state of an entry", () => {
  it("is changed with a reason, and every state says what follows from it", async () => {
    const say = async (status: "active" | "proposed" | "retired") =>
      (await writes.setState(entry(TWICE_ID), status, "a test")).message;
    await expect(say("retired")).resolves.toBe(
      "Deleted. No run follows it from now on. You can restore it."
    );
    expect(entry(TWICE_ID)).toMatchObject({
      state: "deleted",
      changed: { text: "a test" },
    });
    await expect(say("active")).resolves.toBe(
      "In force. The next run reads it."
    );
    await expect(say("proposed")).resolves.toBe(
      "It is a suggestion now. No run follows it."
    );
    expect(entry(TWICE_ID).state).toBe("suggested");
  });

  it("is known for your own when you repeat it after a lost answer", async () => {
    const before = entry(TWICE_ID);
    coord.failOnce("update", NO_ANSWER, { applied: true });
    coord.failOnce("clauses", httpError(503), { after: 1 });
    const remove = () => writes.setState(before, "retired", "never used");
    await expect(remove()).resolves.toMatchObject({ why: "unknown" });
    await expect(remove()).resolves.toMatchObject({
      ok: true,
      entry: { state: "deleted" },
    });
    expect(coord.sent()).toHaveLength(1);
  });

  it("is changed together with what you say about it", async () => {
    const said = { date: today, text: "never again" };
    await writes.setState(entry(TWICE_ID), "retired", "too much", said);
    expect(entry(TWICE_ID)).toMatchObject({ state: "deleted", words: [said] });
  });
});

describe("a new entry", () => {
  const draft = {
    title: "It waits for an answer",
    when: "",
    then: "",
    except: [],
    why: "",
    question: "owes",
  };
  const add = (title = draft.title) =>
    writes.create(newRule({ ...draft, title }, new Set(), today, null));

  it("is added and read back", async () => {
    const result = await add();
    expect(result).toEqual({
      ok: true,
      entry: entry("it-waits-for-an-answer"),
      message: IN_FORCE,
    });
    expect(coord.requests().find((r) => r.route === "create")?.tenant).toBe(
      "t-page"
    );
  });

  it("is added once, also when its first answer was lost, or on the next day", async () => {
    coord.failOnce("create", NO_ANSWER);
    await expect(add()).resolves.toMatchObject({ why: "unknown" });
    await expect(add()).resolves.toMatchObject({ ok: true });
    today = "2027-01-06";
    await expect(add()).resolves.toMatchObject({
      ok: true,
      entry: { id: "it-waits-for-an-answer" },
    });
    expect(coord.sent()).toHaveLength(2);
    expect(shown?.entries).toHaveLength(RULES.length + 1);
  });

  it("gets another id when somebody took its own meanwhile", async () => {
    const taken = clause("it-waits-for-an-answer", { action: "Theirs." });
    coord.serve(PREAMBLE, [taken]);
    await expect(add()).resolves.toMatchObject({
      ok: true,
      entry: { id: "it-waits-for-an-answer-2", title: draft.title },
    });
    expect(entry("it-waits-for-an-answer").then).toBe("Theirs.");
  });

  it("is refused where it would erase a document that is only text", async () => {
    coord.dropRows();
    await expect(add()).resolves.toMatchObject({
      why: "refused",
      message:
        "Nothing was saved: the rules of this project are stored as one text, and a new entry would erase it.",
    });
    expect(coord.sent()).toEqual([]);
  });

  it("is refused where there is no document, no project or no answer", async () => {
    coord.failOnce("read", httpError(503));
    await expect(add()).resolves.toMatchObject({ why: "refused" });
    coord.serveNothing();
    await expect(add()).resolves.toMatchObject({
      why: "refused",
      message:
        "Nothing was saved: this project has no rules for the overlord yet.",
    });
    pinNow = () => null;
    await expect(add()).resolves.toMatchObject({ why: "refused" });
    expect(coord.sent()).toEqual([]);
  });
});

describe("accepting a suggestion", () => {
  const accept = (reason = "") => writes.accept(entry(ONCE_ID), reason);

  it("writes it into the rule it replaces, and then takes it off the list", async () => {
    const result = await accept("fewer messages");
    expect(result).toEqual({
      ok: true,
      entry: { ...entry(TWICE_ID), position: 2 },
      message: "Replaced. The next run reads the new text.",
    });
    expect(entry(TWICE_ID)).toMatchObject({
      title: "It writes only once about the same thing",
      then: "It writes no second message and tells the operator.",
      why: "Most second messages did not help.",
      words: [{ date: "2026-12-28", text: "once is enough" }],
      changed: { by: "the operator", text: "fewer messages" },
      question: "messages",
      state: "in_force",
    });
    expect(entry(ONCE_ID)).toMatchObject({
      state: "deleted",
      changed: { text: "taken over into write-at-most-twice" },
    });
  });

  it.each([
    [
      "an agent: it happened twice",
      "accepted a suggestion, made because: it happened twice",
    ],
    // You restored it, and that says nothing about its text.
    ["the operator: restored", "accepted a suggestion"],
    [null, "accepted a suggestion"],
  ])(
    "without a reason, it puts nobody else's words under your name (%s)",
    async (last, reason) => {
      const bounds = ["Why: Most second messages did not help."];
      if (last !== null) bounds.push(`Changed 2027-01-02 by ${last}`);
      await open([TWICE, { ...ONCE, bounds: bounds.join("\n") }]);
      await accept();
      expect(entry(TWICE_ID).changed).toMatchObject({
        by: "the operator",
        text: reason,
      });
    }
  );

  it("carries over all that it says, and keeps what only the rule has", async () => {
    await open([
      {
        ...PROOF,
        bounds: [
          "Why: a",
          'The operator, 2026-10-17: "never twice"',
          "Built in: b",
        ].join("\n"),
      },
      clause("another", {
        status: "proposed",
        trigger: "Title\nCase",
        action: "Action",
        anti_triggers: ["One.", "Two."],
        bounds: [
          "Why: Reason",
          'The operator, 2026-12-28: "once is enough"',
          'The operator, 2026-12-28: "and never at night"',
        ].join("\n"),
        links: ["question:close", `replaces ${PROOF_ID}`],
      }),
    ]);
    await writes.accept(entry("another"), "fewer\nmessages");
    expect(entry(PROOF_ID)).toMatchObject({
      title: "Title",
      when: "Case",
      then: "Action",
      except: ["One.", "Two."],
      why: "Reason",
      question: "close",
      words: [
        { date: "2026-12-28", text: "once is enough" },
        { date: "2026-12-28", text: "and never at night" },
        { date: "2026-10-17", text: "never twice" },
      ],
      builtIn: "b",
      heldBy: ["runner"],
      changed: { text: "fewer messages" },
    });
  });

  it("does not bring a rule back that somebody deleted meanwhile", async () => {
    coord.edit(TWICE_ID, {
      status: "retired",
      bounds: "Changed 2027-01-04 by the operator: we never write again",
    });
    await expect(accept()).resolves.toMatchObject({
      why: "changed_meanwhile",
      message:
        "Nothing was saved: somebody deleted today's rule after you opened the page.",
      now: { id: TWICE_ID, state: "deleted" },
    });
    expect(coord.sent()).toEqual([]);
  });

  it("does not take over a text that the suggestion no longer has", async () => {
    coord.edit(ONCE_ID, { action: "It writes three." });
    await expect(accept()).resolves.toMatchObject({
      why: "changed_meanwhile",
      message:
        "Nothing was saved: somebody changed this after you opened the page.",
      now: { id: ONCE_ID, then: "It writes three." },
    });
    expect(coord.sent()).toEqual([]);
  });

  it("puts a suggestion in force that replaces no rule, or a deleted one", async () => {
    await writes.setState(entry(TWICE_ID), "retired", "");
    await expect(accept()).resolves.toMatchObject({
      ok: true,
      entry: { id: ONCE_ID, state: "in_force" },
      message: "In force. The next run reads it.",
    });
    expect(entry(TWICE_ID).state).toBe("deleted");
  });

  it("changes no rule that a program alone carries out", async () => {
    await open([{ ...TWICE, links: ["change-by:program"] }, ONCE]);
    await expect(accept()).resolves.toMatchObject({
      why: "refused",
      message: NOT_BY_TEXT,
      now: { id: TWICE_ID },
    });
    expect(coord.sent()).toEqual([]);
  });

  it("never covers what somebody wrote into that rule since", async () => {
    coord.edit(TWICE_ID, { action: "It asks a colleague." });
    await expect(accept()).resolves.toMatchObject({
      why: "changed_meanwhile",
      now: { then: "It asks a colleague." },
    });
    expect(coord.sent()).toEqual([]);
  });

  it("says so when only the first half was saved, and finishes on a second try", async () => {
    coord.failOnce("update", httpError(403), { after: 1 });
    await expect(accept()).resolves.toMatchObject({
      ok: true,
      entry: { id: TWICE_ID },
      message:
        "The rule is replaced, and the next run reads the new text. Its suggestion is still listed: open it under “Suggested” and press “Take it off the list”.",
    });
    expect(entry(ONCE_ID).state).toBe("suggested");

    await expect(accept()).resolves.toMatchObject({ ok: true });
    expect(entry(ONCE_ID).state).toBe("deleted");
    expect(coord.sent().at(-1)).toMatchObject({ id: ONCE_ID });
    expect(coord.sent()).toHaveLength(3);
  });

  it("leaves the suggestion alone when the rule could not be replaced", async () => {
    coord.failOnce("update", httpError(403));
    await expect(accept()).resolves.toMatchObject({ why: "refused" });
    expect(entry(ONCE_ID).state).toBe("suggested");
    expect(coord.sent()).toHaveLength(1);
  });
});

describe("taking an accepted suggestion back", () => {
  /** Accepts the suggestion, and gives both entries as they were before that. */
  async function accepted() {
    const before = entry(TWICE_ID);
    const suggestion = entry(ONCE_ID);
    await writes.accept(suggestion, "fewer messages");
    return { before, suggestion };
  }
  const BACK = "The text before is back. The next run reads it.";

  it("gives the rule its text and puts the suggestion back on the list, both as they were", async () => {
    const { before, suggestion } = await accepted();
    await expect(
      writes.undoAccept(entry(TWICE_ID), before, suggestion)
    ).resolves.toMatchObject({
      ok: true,
      entry: { id: TWICE_ID },
      message: `${BACK} The suggestion waits for your yes or no again.`,
    });
    expect(draftOf(entry(TWICE_ID))).toEqual(draftOf(before));
    expect(entry(TWICE_ID)).toMatchObject({
      words: before.words,
      changed: { text: "back to the text before the suggestion" },
    });
    expect(entry(ONCE_ID)).toMatchObject({
      state: "suggested",
      words: suggestion.words,
      changed: suggestion.changed,
    });
  });

  it("puts a suggestion back that had replaced no rule", async () => {
    await open([ONCE]);
    const suggestion = entry(ONCE_ID);
    await writes.accept(suggestion, "");
    const inForce = entry(ONCE_ID);
    await expect(
      writes.undoAccept(inForce, inForce, suggestion)
    ).resolves.toMatchObject({
      ok: true,
      entry: { state: "suggested" },
      message: "It is a suggestion again. No run follows it.",
    });
    expect(coord.sent()).toHaveLength(2);
  });

  it("says what is true when only the first half was saved", async () => {
    const { before, suggestion } = await accepted();
    const undo = () => writes.undoAccept(entry(TWICE_ID), before, suggestion);
    coord.failOnce("update", httpError(403), { after: 1 });
    await expect(undo()).resolves.toMatchObject({
      ok: true,
      message: `${BACK} The suggestion could not be put back on the list: it still stands under “Deleted”.`,
    });
    expect(entry(ONCE_ID).state).toBe("deleted");

    // The second try writes only what is missing.
    await expect(undo()).resolves.toMatchObject({ ok: true });
    expect(entry(ONCE_ID).state).toBe("suggested");
    expect(coord.sent()).toHaveLength(5);
  });

  it("covers nothing that somebody wrote into the rule since", async () => {
    const { before, suggestion } = await accepted();
    const rule = entry(TWICE_ID);
    coord.edit(TWICE_ID, { action: "It asks a colleague." });
    await expect(
      writes.undoAccept(rule, before, suggestion)
    ).resolves.toMatchObject({
      why: "changed_meanwhile",
      now: { then: "It asks a colleague." },
    });
    expect(entry(ONCE_ID).state).toBe("deleted");
  });
});

describe("a request for a change", () => {
  const ID = PROOF_ID;
  const ask = (text = "Ask twice first.", reason = "less noise") =>
    writes.ask(entry(ID), text, reason);
  const answer = (status: number, body: unknown) =>
    spawnAgent.mockResolvedValueOnce(
      new Response(JSON.stringify(body), { status })
    );

  it("is kept in the rule, starts a session, and notes it", async () => {
    answer(200, { agent_id: AGENT });
    const result = await ask();
    expect(result).toEqual({
      ok: true,
      entry: entry(ID),
      message:
        "A session has started. It changes the program, and then this rule.",
    });
    expect(entry(ID).request).toEqual({
      date: "2027-01-05",
      session: AGENT,
      text: "Ask twice first. Why: less noise",
    });
    expect(entry(ID).then).toBe(draftOf(entry(ID)).then);
    const [body, pin] = spawnAgent.mock.calls[0] ?? [];
    expect(pin).toEqual(PIN);
    expect(body).toMatchObject({
      repos: [{ repo: "qontinui/qontinui-runner" }],
    });
    expect(coord.sent()).toHaveLength(2);
  });

  it("stays with the rule when no computer takes it, and can be sent once more", async () => {
    answer(503, { outcome: "no_capable_device" });
    await expect(ask()).resolves.toMatchObject({
      why: "refused",
      message:
        "Your request is kept with the rule, and no session has taken it. No computer is on that could take it.",
      now: { request: { session: null } },
    });
    const kept = entry(ID).request;
    expect(kept?.session).toBeNull();

    answer(200, { agent_id: AGENT });
    await expect(ask(kept?.text, "")).resolves.toMatchObject({ ok: true });
    expect(entry(ID).request).toEqual({ ...kept, session: AGENT });
  });

  it("keeps the day it was first asked", async () => {
    await open([
      { ...PROOF, bounds: "Why: a\nAsked 2026-12-30: Ask twice first." },
    ]);
    answer(200, { agent_id: AGENT });
    await ask("Ask twice first.", "");
    expect(entry(ID).request?.date).toBe("2026-12-30");
  });

  it("does not say that no session started when nobody knows", async () => {
    answer(504, {});
    await expect(ask()).resolves.toMatchObject({
      why: "unknown",
      message:
        "Your request is kept with the rule. No clear answer came back. A session may have started: look at the sessions before you try again.",
    });
    spawnAgent.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await expect(ask()).resolves.toMatchObject({ why: "unknown" });
  });

  it("starts no session when the request could not be kept", async () => {
    coord.failOnce("update", httpError(403));
    await expect(ask()).resolves.toMatchObject({ why: "refused" });
    expect(entry(ID).request).toBeNull();
    expect(spawnAgent).not.toHaveBeenCalled();
  });

  it("says that no session took it when there was no connection", async () => {
    spawnAgent.mockRejectedValueOnce(new Error(NO_CONNECTION_MESSAGE));
    await expect(ask()).resolves.toMatchObject({
      why: "refused",
      message:
        "Your request is kept with the rule, and no session has taken it. No connection to the server.",
    });
  });

  it("starts its session in the project in which you asked, also when the page turns to another", async () => {
    answer(200, { agent_id: AGENT });
    turnAfter(1);
    await expect(ask()).resolves.toMatchObject({ ok: true });
    expect(spawnAgent.mock.calls[0]?.[1]).toEqual(PIN);
    expect(askedIn()).toEqual(new Set(["t-page"]));
  });

  it("says so when the session could not be noted", async () => {
    answer(200, {});
    await expect(ask()).resolves.toMatchObject({
      ok: true,
      entry: { request: { session: null } },
      message:
        "A session has started. It changes the program, and then this rule. Its number could not be noted here.",
    });
  });

  it("can be withdrawn, and its session is not stopped by that", async () => {
    answer(200, { agent_id: AGENT });
    await ask();
    await expect(writes.withdrawRequest(entry(ID))).resolves.toMatchObject({
      ok: true,
      message:
        "The request is withdrawn. Its session goes on until you stop it.",
    });
    expect(entry(ID)).toMatchObject({
      request: null,
      why: "A wrong finish loses work.",
    });
  });
});
