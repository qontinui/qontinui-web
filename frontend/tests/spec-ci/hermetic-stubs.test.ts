import { afterEach, describe, expect, it, vi } from "vitest";
import {
  listVersions,
  readDocument,
  readVersion,
} from "@/app/(app)/admin/coord/overlord/_rules/_lib/documentRead";
import { httpClient } from "@/services/service-factory";
import { HERMETIC_STUBS } from "./hermetic-stubs";
import { overlordActivity } from "./overlord-activity";

/** Which reads of the overlord's pages the hermetic lane answers, and with what. */

const OVERLORD = "http://localhost:3001/api/v1/admin/coord/overlord";

function isStubbed(url: string): boolean {
  return HERMETIC_STUBS.some(({ pattern }) => pattern.test(url));
}

describe("HERMETIC_STUBS — the overlord's activity", () => {
  it("answers the read whatever it asks for", () => {
    expect(isStubbed(`${OVERLORD}/activity?hours=24&follow_ups=false`)).toBe(
      true
    );
    expect(isStubbed(`${OVERLORD}/activity`)).toBe(true);
  });

  it("leaves the overlord's other doors to the backend", () => {
    for (const path of [
      "interventions?session_id=1",
      "labels",
      "activity/1",
      "activity-export",
    ]) {
      expect(isStubbed(`${OVERLORD}/${path}`), path).toBe(false);
    }
  });

  it("has a line in every group that the page lists, and counts it", () => {
    const { counts, lines } = overlordActivity();
    const { follow_ups, ...listed } = counts;
    expect(follow_ups).toBeGreaterThan(0);
    for (const [group, count] of Object.entries(listed)) {
      expect(count, group).toBeGreaterThan(0);
      expect(lines.filter((line) => line.group === group)).toHaveLength(count);
    }
  });
});

describe("HERMETIC_STUBS — the overlord's rules and comments", () => {
  const DOCUMENTS =
    "http://localhost:3001/api/v1/operations/coord/prompt-documents";

  /** The pages' own reads, each answered as the crawl answers it. */
  function answerTheReads(): void {
    vi.spyOn(httpClient, "fetch").mockImplementation(async (url) => {
      const stubs = HERMETIC_STUBS.filter(({ pattern }) => pattern.test(url));
      expect(stubs, url).toHaveLength(1);
      const body = stubs[0]?.body;
      return Response.json(typeof body === "function" ? body(url) : body);
    });
  }
  afterEach(() => void vi.restoreAllMocks());

  const pin = { tenant: "spec-ci" };
  const read = async (name: "overlord-rules" | "overlord-examples") => {
    const document = await readDocument(name, pin);
    if (!document) throw new Error(`No document: ${name}`);
    return document;
  };

  it("has an entry of every kind that the pages show in its own way", async () => {
    answerTheReads();
    const rules = await read("overlord-rules");
    const inForce = rules.entries.filter((rule) => rule.state === "in_force");
    for (const { title, questions } of rules.layout.headings) {
      const under = questions.map(({ slug }) => slug);
      expect(
        inForce.filter(({ question }) => under.includes(question ?? "")),
        title
      ).not.toEqual([]);
    }
    expect(rules.layout.headings).toHaveLength(2);
    expect(rules.layout.limits).not.toEqual([]);
    expect(rules.layout.words).not.toEqual([]);
    expect(new Set(inForce.map(({ reach }) => reach))).toEqual(
      new Set(["text", "tighter_only", "program"])
    );

    const comments = await read("overlord-examples");
    for (const [{ entries }, states] of [
      [rules, ["in_force", "suggested", "deleted"]],
      [comments, ["in_force", "suggested"]],
    ] as const) {
      expect(new Set(entries.map(({ state }) => state))).toEqual(
        new Set(states)
      );
    }
  });

  it("names the rule and the comment that the activity speaks of, in versions its runs read", async () => {
    answerTheReads();
    const rules = await read("overlord-rules");
    const comments = await read("overlord-examples");
    const activity = overlordActivity();
    expect(rules.entries.map(({ id }) => id)).toEqual(
      expect.arrayContaining(Object.keys(activity.rules_used))
    );
    expect(comments.entries.map(({ id }) => id)).toEqual(
      expect.arrayContaining(Object.keys(activity.comments_used))
    );
    expect(activity.runs[0]).toMatchObject({
      rules: rules.version,
      comments: comments.version,
    });
  });

  it.each(["overlord-rules", "overlord-examples"] as const)(
    "gives %s the same entries in its one version as in its rows",
    async (name) => {
      answerTheReads();
      const { entries, version } = await read(name);
      const versions = await listVersions(name, pin);
      expect(versions.map((v) => v.version_number)).toEqual([version]);
      const then = await readVersion(name, version, pin);
      expect(then.entries.map((e) => [e.id, e.title, e.why, e.state])).toEqual(
        entries.map((e) => [e.id, e.title, e.why, e.state])
      );
    }
  );

  it("leaves every other policy, and the doors that change one, to the backend", () => {
    for (const path of [
      "policy",
      "policy/coordination",
      "policy/overlord-rules-draft",
      "policy/overlord-rules/clauses/made-up-rule",
      "policy/overlord-rules/clauses/reorder",
      "policy/overlord-rules/restore",
      "agent_playbook/overlord-rules",
    ]) {
      expect(isStubbed(`${DOCUMENTS}/${path}`), path).toBe(false);
    }
  });
});
