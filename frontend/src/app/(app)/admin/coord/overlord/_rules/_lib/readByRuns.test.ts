import { describe, expect, it } from "vitest";
import {
  comment,
  COMMENTS,
  DELETED,
  NO_WORDS,
  NOT_YOURS,
  RED_TESTS,
  RESTART,
} from "../__fixtures__/comments";
import sample from "../__fixtures__/commentsAsRead.json";
import { compile, entry, PROOF } from "../__fixtures__/documents";
import {
  asRead,
  byTitleOnly,
  lastVersionRead,
  notReadYet,
  READ_IN_FULL,
} from "./readByRuns";
import { entriesOf, entryOf, type Entry } from "./ruleModel";
import { parseServedText } from "./servedText";

/** The comments as a version of the document holds them. */
const asServed = (comments: readonly Entry[]) =>
  entriesOf(
    parseServedText(
      compile(
        "The comments.",
        comments.map((c) => c.clause)
      )
    ).clauses
  );

describe("what the program gives a run", () => {
  const comments = entriesOf(parseServedText(sample.served).clauses);
  const inOrder = [...byTitleOnly(comments, 0)].map((id) =>
    comments.find((c) => c.id === id)
  ) as Entry[];

  it.each(sample.read)(
    "is the same here when $bytes bytes are read in full",
    ({ bytes, text }) => {
      const sections = text.trimEnd().split("\n\n");
      const inFull = sections.filter((s) => s.startsWith("## "));
      const titles = sections.flatMap((s) =>
        [...s.matchAll(/^- \S+ (\S+) - /gm)].map(([, id]) => id)
      );
      expect(inFull).toEqual(inOrder.slice(0, inFull.length).map(asRead));
      expect([...byTitleOnly(comments, bytes)]).toEqual(titles);
      expect(inFull.length + titles.length).toBe(inOrder.length);
    }
  );

  it("is cut at the same size", () => {
    expect(READ_IN_FULL).toBe(sample.most);
  });
});

describe("what a run reads by title only", () => {
  const long = (id: string, date: string, characters: number, sign = "x") =>
    comment(id, date, { action: sign.repeat(characters) });

  it("starts at the first comment that does not fit, the newest first", () => {
    const comments = [
      long("oldest-and-short", "2026-10-01", 10),
      long("newest", "2026-12-03", 1000),
      long("too-long", "2026-12-02", 2000),
    ];
    expect(byTitleOnly(comments, 2500)).toEqual(
      new Set(["too-long", "oldest-and-short"])
    );
    expect(byTitleOnly(comments, 10_000)).toEqual(new Set());
  });

  it("puts those without your words after all others", () => {
    const wordless = long("newest", "2027-01-04", 1000);
    const comments = [
      { ...wordless, words: [] },
      long("yours", "2026-10-01", 1000),
    ];
    expect(byTitleOnly(comments, 3000)).toEqual(new Set());
    expect(byTitleOnly(comments, 2000)).toEqual(new Set(["newest"]));
  });

  it("is the one written down first, of two that you said on one day", () => {
    const day = (id: string, position: number) => ({
      ...long(id, "2026-12-03", 1000),
      position,
    });
    expect(byTitleOnly([day("z-first", 1), day("a-second", 2)], 2000)).toEqual(
      new Set(["z-first"])
    );
  });

  it("counts bytes, and only what is in force", () => {
    const plain = [long("one", "2026-12-03", 1000)];
    expect(byTitleOnly(plain, 2000)).toEqual(new Set());
    expect(byTitleOnly([long("one", "2026-12-03", 1000, "ü")], 2000)).toEqual(
      new Set(["one"])
    );
    const without = { ...long("gone", "2026-12-04", 1000), state: "deleted" };
    expect(byTitleOnly([...plain, without as Entry], 2000)).toEqual(new Set());
  });

  it("is nothing for a handful of comments", () => {
    expect(byTitleOnly(COMMENTS)).toEqual(new Set());
    const many = Array.from({ length: 100 }, (_, i) =>
      long(`comment-${i}`, "2026-12-03", 500)
    );
    const left = byTitleOnly(many).size;
    expect(left).toBeGreaterThan(0);
    expect((100 - left) * 600).toBeLessThan(READ_IN_FULL);
  });
});

describe("what no run has read yet", () => {
  it("is nothing when the version a run read holds the same texts", () => {
    expect(notReadYet(COMMENTS, asServed(COMMENTS))).toEqual(new Set());
  });

  it("is a comment that is new, or reads differently, or is back in force", () => {
    const before = asServed([
      { ...RED_TESTS, clause: { ...RED_TESTS.clause, action: "Before." } },
      { ...RESTART, clause: { ...RESTART.clause, status: "retired" } },
      NO_WORDS,
    ]);
    const fresh = comment("just-added", "2027-01-04");
    expect(notReadYet([RED_TESTS, RESTART, NO_WORDS, fresh], before)).toEqual(
      new Set([RED_TESTS.id, RESTART.id, fresh.id])
    );
  });

  it("is a rule too: with another reason, put in force, or deleted since", () => {
    const rule = entryOf(PROOF);
    const as = (fields: Parameters<typeof entry>[1]) =>
      entry(rule.id, { ...PROOF, ...fields });
    const notRead = (now: Entry, then: Entry) => [...notReadYet([now], [then])];
    expect(notRead(rule, as({}))).toEqual([]);
    expect(notRead(rule, as({ bounds: "Why: another" }))).toEqual([rule.id]);
    expect(notRead(rule, as({ status: "proposed" }))).toEqual([rule.id]);
    expect(notRead(as({ status: "retired" }), rule)).toEqual([rule.id]);
  });

  it.each([
    ["for which you only asked for a change", "Asked 2027-01-04: ask first"],
    [
      "that only says who changed it last",
      "Changed 2027-01-04 by the operator: restored",
    ],
  ])("is not a rule %s", (_what, line) => {
    const bounds = `${PROOF.bounds}\n${line}`;
    const now = entry(PROOF.clause_id, { ...PROOF, bounds });
    expect(notReadYet([now], [entryOf(PROOF)])).toEqual(new Set());
  });

  it("is never one that no run has to read", () => {
    expect(notReadYet([NOT_YOURS, DELETED], [])).toEqual(new Set());
  });

  it("does not ask for another reading when only the session was added", () => {
    const links = [...RESTART.clause.links, "session three"];
    const now = { ...RESTART, clause: { ...RESTART.clause, links } };
    expect(notReadYet([now], asServed([RESTART]))).toEqual(new Set());
  });
});

describe("the last version that a run read", () => {
  const run = (comments: number | null) => ({ at: "", rules: 1, comments });
  const last = (...runs: ReturnType<typeof run>[]) =>
    lastVersionRead(runs, "comment");

  it("is the newest one, and unknown when no run recorded any", () => {
    expect(last(run(null), run(4), run(3))).toBe(4);
    // It had read the comments before they were changed, and ended later.
    expect(last(run(3), run(4))).toBe(4);
    expect(last(run(null))).toBeNull();
    expect(last()).toBeNull();
    expect(lastVersionRead([run(null)], "rule")).toBe(1);
  });
});
