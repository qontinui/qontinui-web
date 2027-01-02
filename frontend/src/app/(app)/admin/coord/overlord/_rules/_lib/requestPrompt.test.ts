import { describe, expect, it } from "vitest";
import { entry, PROOF, TAB_CLOSES } from "../__fixtures__/documents";
import { requestPrompt, requestSpawnBody, spawnFailure } from "./requestPrompt";
import { entryOf } from "./ruleModel";

const proof = entryOf(PROOF);

describe("requestPrompt", () => {
  const prompt = requestPrompt(proof, "Ask twice first.", "less noise");

  it("names the rule, its text today, what is wanted and why", () => {
    expect(prompt).toContain(
      "Rule: `finished-only-with-proof` in policy/overlord-rules"
    );
    expect(prompt).toContain(
      "Carried out by: the runner (qontinui/qontinui-runner)"
    );
    expect(prompt).toContain(
      [
        "How the rule reads today:",
        "A session is finished only when every item has proof",
        "When: The overlord judges a session that stopped.",
        "Then: It checks each item against its proof.",
        "An item without proof is work left.",
        "Except: A session that only answered a question needs no proof.",
        "Why: A wrong finish loses work.",
        "Built in: The runner checks the proof too.",
        "",
        "What the operator wants:",
        "Ask twice first.",
        "",
        "Why: less noise",
      ].join("\n")
    );
  });

  it("ends with the program changed, landed, and the rule brought up to date", () => {
    const steps = prompt.slice(prompt.indexOf("What to do:"));
    expect(steps).toMatch(/1\. .*Change it[^]*2\. Land the change[^]*3\. Once/);
    expect(steps).toContain(
      "overlord-rules.py show finished-only-with-proof` prints it. Save all of it, the first line too,"
    );
    expect(steps).toContain("overlord-rules.py write --file <file> --request");
  });

  it("leaves out what a short rule does not say, and a reason that nobody gave", () => {
    const short = requestPrompt(entryOf(TAB_CLOSES), "Five minutes.", "");
    expect(short).toContain(
      "The tab of a finished session closes after ten minutes\n\nWhat the"
    );
    expect(short).not.toContain("Why:");
  });
});

describe("requestSpawnBody", () => {
  it("names the code of every program that carries the rule out, and no computer", () => {
    const links = ["enforced-by:runner", "enforced-by:coord"];
    const body = requestSpawnBody(entry("x", { links }), "a", "b");
    expect(body).toEqual({
      repos: [
        { repo: "qontinui/qontinui-runner" },
        { repo: "qontinui/qontinui-coord" },
      ],
      intent: "Change what the overlord's rule x does",
      initial_prompt: expect.stringContaining(
        "the runner (qontinui/qontinui-runner) and coord (qontinui/qontinui-coord)"
      ),
    });
  });

  it("looks in the scripts when the rule names no program", () => {
    expect(requestSpawnBody(entry("x"), "a", "b").repos).toEqual([
      { repo: "qontinui/qontinui-claude-config" },
    ]);
  });
});

describe("spawnFailure", () => {
  const said = (status: number, body: unknown) =>
    spawnFailure(status, JSON.stringify(body));

  it("turns a refusal of coord into a plain sentence", () => {
    const full = {
      unknown: false,
      why: "The computers that could take it are busy with other sessions.",
    };
    expect(
      said(409, {
        error: "no_eligible_device",
        outcome: "all_capable_at_capacity",
      })
    ).toEqual(full);
    expect(
      said(409, {
        detail: {
          error: "no_eligible_device",
          outcome: "all_capable_at_capacity",
        },
      })
    ).toEqual(full);
    expect(said(409, { error: "no_eligible_device", outcome: "new" })).toEqual({
      unknown: false,
      why: "No computer could take it.",
    });
    expect(said(409, { error: "device_drained" }).why).toBe(
      "The computer that was chosen takes no new work now."
    );
  });

  it("says who may ask, and repeats a refusal it does not know", () => {
    expect(said(403, { detail: "admin only" })).toEqual({
      unknown: false,
      why: "Only an administrator can start a session.",
    });
    expect(said(422, { detail: "the prompt is too long" })).toEqual({
      unknown: false,
      why: "The server refused it: the prompt is too long",
    });
  });

  it("does not know whether a session runs when the answer was lost on the way", () => {
    expect(said(504, { detail: "timeout" })).toEqual({
      unknown: true,
      why: "No clear answer came back.",
    });
    expect(spawnFailure(502, "<html>").unknown).toBe(true);
    expect(said(502, { detail: "coord is not reachable" })).toEqual({
      unknown: false,
      why: "The request did not arrive.",
    });
  });
});
