import { describe, expect, it } from "vitest";
import type { PlanHistoryEntry } from "@/lib/api/operations/coordPlans";
import {
  describeUnitsHeadline,
  handedOverPr,
  looksLikeName,
  inWords,
  matchesSearch,
  notedForYou,
  parseUnitTab,
  readBlock,
  unitDay,
  unitTitle,
} from "./workUnits";

it("says how many blocks name the operator without a question to look up", () => {
  expect(
    notedForYou(
      [
        "HELD behind gate 31bf60d9 (operator_approval): a disk is full",
        "Operator hold until the cutover",
        "HELD behind acme/widget#12; operator must approve the migration",
        "HELD behind acme/widget#12; needs approval",
        "HELD behind gate 31bf60d9 (operator_approval); operator question aed42b7b",
        "HELD behind operator question 6bd95fa5",
        "HELD behind disk budget",
      ].map(inWords)
    )
  ).toEqual([
    "2 noted as waiting for your approval",
    "3 more notes name the operator",
  ]);
  expect(notedForYou([])).toEqual([]);
});

it("still looks up the question of a note that is shown as it was written", () => {
  for (const [note, question] of [
    [
      "HELD behind operator question 6bd95fa5; operator question aed42b7b",
      "6bd95fa5",
    ],
    [
      "HELD behind operator question 6bd95fa5; the operator asked to keep it",
      "6bd95fa5",
    ],
    ["STOPPED by the rule: no operator question 6bd95fa5", null],
  ] as const) {
    const read = inWords(note);
    expect(read.why).toBe(`Coord's note: ${note}`);
    expect(read.question).toBe(question);
  }
  expect(inWords("HELD behind disk budget; waiting for you").why).toBe(
    "Coord's note: HELD behind disk budget; waiting for you"
  );
});

const pr = (metadata: Record<string, unknown>) => ({
  slug: "shepherd-acme-widget-12",
  metadata,
});
const step = (extra: Partial<PlanHistoryEntry>) =>
  ({ to_status: "blocked", ...extra }) as PlanHistoryEntry;

describe("handedOverPr", () => {
  it("names the pull request and says the reason in words", () => {
    const row = pr({
      repo: "acme/widget",
      pr_number: 12,
      reason_code: "main-red",
    });
    expect(unitTitle(row)).toBe("widget #12");
    expect(handedOverPr(row)).toMatchObject({
      url: "https://github.com/acme/widget/pull/12",
      why: "The checks on main itself were red",
    });
  });

  it("keeps a reason it has no words for, and does not make one up", () => {
    const base = { repo: "acme/widget", pr_number: 12 };
    expect(handedOverPr(pr({ ...base, reason_code: "new-code" }))?.why).toBe(
      "new-code"
    );
    expect(handedOverPr(pr(base))?.why).toBe("No reason recorded");
  });

  it("builds no link from metadata that is not a repository and a number", () => {
    expect(handedOverPr(pr({ repo: "acme/../x", pr_number: 1 }))).toBeNull();
    expect(
      handedOverPr(pr({ repo: "acme/widget", pr_number: "1" }))
    ).toBeNull();
    expect(
      handedOverPr({
        slug: "2026-01-01-a-plan",
        metadata: { repo: "acme/widget", pr_number: 1 },
      })
    ).toBeNull();
  });
});

describe("readBlock", () => {
  it("prefers what the unit itself waits for, and dates it by the latest step", () => {
    const row = { slug: "a", metadata: { blocked_on: "the build slot" } };
    expect(
      readBlock(row, [
        step({ reason: "old", transitioned_at: "2026-01-01T00:00:00Z" }),
        step({ reason: "new", transitioned_at: "2026-02-01T00:00:00Z" }),
      ])
    ).toEqual({
      why: "Coord's note: the build slot",
      raw: null,
      ends: null,
      question: null,
      recorded: true,
      since: "2026-02-01T00:00:00Z",
    });
  });

  it("points to the plan when the scanner only copied the word", () => {
    const found = readBlock({ slug: "a" }, [
      step({ by_actor: "harness-markdown-adapter" }),
    ]);
    expect(found.recorded).toBe(false);
    expect(found.why).toContain("look in the plan");
  });

  it("keeps coord's text beside the sentence made of it", () => {
    const raw = "HELD behind acme/widget#12 (session 1a2b3c4d)";
    const found = readBlock({ slug: "a" }, [step({ reason: raw })]);
    expect(found.why).toBe("Waits for pull request widget #12.");
    expect(found.raw).toBe(raw);
  });

  it("does not take the scanner's own note for a reason", () => {
    const found = readBlock({ slug: "a" }, [
      step({ reason: "plan file status edge: draft -> blocked" }),
    ]);
    expect(found.recorded).toBe(false);
  });

  it("ignores the reason of another step", () => {
    const found = readBlock({ slug: "a" }, [
      step({ to_status: "ready", reason: "vetted" }),
    ]);
    expect(found).toEqual({
      why: "Coord holds no reason.",
      raw: null,
      ends: null,
      question: null,
      recorded: false,
      since: null,
    });
  });
});

describe("describeUnitsHeadline", () => {
  const base = {
    prs: { n: null, floor: false },
    noplan: { n: null, floor: false },
    yours: { n: 0, floor: false },
    pending: false,
    stale: false,
  };
  it("is green only for a whole, current answer of none", () => {
    const none = { n: 0, floor: false };
    expect(describeUnitsHeadline({ ...base, blocked: none }).level).toBe(
      "green"
    );
    expect(
      describeUnitsHeadline({ ...base, blocked: none, stale: true }).level
    ).toBe("amber");
    expect(
      describeUnitsHeadline({ ...base, blocked: { n: 0, floor: true } }).level
    ).toBe("amber");
    expect(
      describeUnitsHeadline({ ...base, blocked: { n: null, floor: false } })
        .headline
    ).toBe("Unknown what is blocked");
  });

  it("is red only when a question to the operator is open", () => {
    const blocked = { n: 40, floor: false };
    expect(describeUnitsHeadline({ ...base, blocked })).toMatchObject({
      level: "amber",
      headline: "40 work units are blocked",
    });
    expect(
      describeUnitsHeadline({ ...base, blocked, yours: { n: 1, floor: false } })
    ).toMatchObject({
      level: "red",
      headline: "1 work unit waits for your answer · 40 work units are blocked",
    });
  });
});

describe("the rest", () => {
  it("falls back to the overview for a tab it does not know", () => {
    expect(parseUnitTab("nope")).toBe("overview");
    expect(parseUnitTab("prs")).toBe("prs");
  });

  it("finds a unit by title words in any order, by name and by pull request", () => {
    const row = { slug: "2026-01-01-hold-intake", title: "Intake of a repo" };
    expect(matchesSearch(row, "repo intake")).toBe(true);
    expect(matchesSearch(row, "hold")).toBe(true);
    expect(matchesSearch(row, "hold absent")).toBe(false);
    expect(
      matchesSearch(pr({ repo: "acme/widget", pr_number: 12 }), "widget #12")
    ).toBe(true);
  });

  it("asks coord directly only for what can be a name", () => {
    expect(looksLikeName("2026-01-01-hold")).toBe(true);
    expect(looksLikeName("intake hold")).toBe(false);
    expect(looksLikeName("intake")).toBe(false);
  });

  it("says when a date is only the day coord recorded it", () => {
    expect(unitDay({ slug: "loose", created_at: "2026-03-04T00:00:00Z" })).toBe(
      "Recorded by coord on 2026-03-04; no other date is known."
    );
    expect(unitDay({ slug: "loose" })).toBe("Coord holds no date for it.");
  });
});
