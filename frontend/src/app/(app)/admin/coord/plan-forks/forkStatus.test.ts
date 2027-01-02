/**
 * What the page says about documents stored more than once: which copy comes
 * from the plans folder, which rows are worth a look, and that anything the
 * route leaves out reads as unknown, never as none.
 */

import { describe, expect, it } from "vitest";
import { paletteDisagreements } from "@/components/console";
import {
  FORK_ATTENTION_BY_KIND,
  FORK_PALETTE,
  copyRole,
  deriveForkList,
  describeContentFork,
  describeForks,
  describeKindFork,
  describeTenantContest,
  kindForkKey,
  matchesSearch,
  orderVariants,
  otherStatus,
  rowTitle,
  scannedCopy,
  statusWords,
  type ContestedTenantRow,
  type DivergentGroup,
  type DivergentResponse,
  type DivergentVariant,
  type KindForkGroup,
} from "./forkStatus";

const NOW = Date.parse("2027-01-02T00:00:00Z");

function variant(over: Partial<DivergentVariant> = {}): DivergentVariant {
  return {
    id: "scan",
    kind: "plan",
    kind_locked: false,
    content_sha256: "aaaa",
    source_repo: "qontinui-dev-notes/plans",
    source_path: "2026-09-05-a.md",
    title: "Plan: a plan",
    status: "shipped",
    current_version: 3,
    updated_at: "2027-01-01T00:00:00Z",
    captured_by: "runner_scan",
    ...over,
  };
}

const OLD = variant({
  id: "old",
  content_sha256: "bbbb",
  source_repo: null,
  source_path: null,
  status: "draft",
  current_version: 1,
  updated_at: "2026-09-03T00:00:00Z",
  captured_by: "agent",
});

function group(
  variants: DivergentVariant[],
  slug = "2026-09-05-a"
): DivergentGroup {
  return { kind: "plan", slug, variant_count: variants.length, variants };
}

function fork(over: Partial<KindForkGroup> = {}): KindForkGroup {
  return {
    slug: "2026-08-01-b",
    source_repo: "qontinui-dev-notes/prompts",
    kinds: ["investigation_prompt", "investigation_report"],
    variant_count: 2,
    resolvable: false,
    variants: [
      variant({
        id: "p",
        kind: "investigation_prompt",
        kind_locked: true,
        captured_by: "agent",
      }),
      variant({
        id: "r",
        kind: "investigation_report",
        kind_locked: true,
        content_sha256: "cccc",
        captured_by: "agent",
      }),
    ],
    ...over,
  };
}

const CONTEST: ContestedTenantRow = {
  id: "c",
  kind: "plan",
  slug: "2026-12-08-shared",
  source_repo: "qontinui-automation-dev-notes/plans",
  tenant_id: "t",
  tenant_source: "ambiguous",
  updated_at: "2026-12-26T00:00:00Z",
};

const CLEAN: DivergentResponse = {
  groups: [],
  total: 0,
  kind_forks: [],
  kind_fork_total: 0,
  contested_tenants: [],
  contested_tenant_total: 0,
  tenant_unattributed_count: 0,
};

const headline = (res: DivergentResponse, failed = false) =>
  describeForks(deriveForkList(res, NOW), failed);

describe("the palette agrees with its attention table (R3)", () => {
  it("has no disagreement, and no kind a person must act on", () => {
    expect(paletteDisagreements(FORK_ATTENTION_BY_KIND, FORK_PALETTE)).toEqual(
      []
    );
    expect(Object.values(FORK_ATTENTION_BY_KIND)).not.toContain("author");
  });
});

describe("one document, several copies", () => {
  it("is calm beside an old copy, and says the status that copy still gives", () => {
    const g = group([variant(), OLD]);
    const status = describeContentFork(g, NOW);
    expect(status.kind).toBe("old_copy");
    expect(status.attention).toBe("none");
    expect(status.label).toBe("Extra copy says Draft");
    expect(copyRole(g.variants[0], g.variants, NOW)).toBe("scanned");
    expect(copyRole(g.variants[1], g.variants, NOW)).toBe("old");
  });

  it("counts the extra copies when their status agrees or is not stored", () => {
    const same = { ...OLD, status: "SHIPPED" };
    const none = { ...OLD, id: "none", status: "" };
    expect(describeContentFork(group([variant(), same]), NOW).label).toBe(
      "1 extra copy"
    );
    expect(describeContentFork(group([variant(), same, none]), NOW).label).toBe(
      "2 extra copies"
    );
  });

  it("is worth a look when an extra copy was saved after the folder's", () => {
    const live = variant({ updated_at: "2026-12-20T00:00:00Z" });
    const newer = { ...OLD, updated_at: "2026-12-20T02:00:00Z" };
    const status = describeContentFork(group([live, newer]), NOW);
    expect(status.kind).toBe("newer_elsewhere");
    expect(status.attention).toBe("waiting");
    expect(status.label).toMatch(/may be newer/);
  });

  it("is calm when the same update was saved twice, minutes apart", () => {
    const again = { ...OLD, updated_at: "2027-01-01T00:01:00Z" };
    const status = describeContentFork(group([variant(), again]), NOW);
    expect(status.attention).toBe("none");
    expect(status.reason).toMatch(/within an hour after it/);
  });

  it("is worth a look when two scanned copies were both saved lately", () => {
    const second = variant({
      id: "second",
      source_repo: "other/plans",
      updated_at: "2026-12-30T00:00:00Z",
    });
    expect(describeContentFork(group([variant(), second]), NOW).kind).toBe(
      "two_folders"
    );
    // A folder nobody has saved from for months is only an old copy.
    const silent = { ...second, updated_at: "2026-09-05T00:00:00Z" };
    expect(describeContentFork(group([variant(), silent]), NOW).kind).toBe(
      "old_copy"
    );
    // An unchanged folder may still be scanned, so that is not ruled out.
    expect(describeContentFork(group([variant(), silent]), NOW).reason).toMatch(
      /not changed in the last 14 days/
    );
    expect(describeContentFork(group([variant(), OLD]), NOW).reason).toMatch(
      /Nothing updates the other/
    );
  });

  it("keeps what it says of a quiet folder apart from a stored copy", () => {
    const silent = variant({
      id: "silent",
      updated_at: "2026-09-05T00:00:00Z",
    });
    const recent = { ...OLD, updated_at: "2026-12-31T00:00:00Z" };
    const { reason } = describeContentFork(
      group([variant(), silent, recent]),
      NOW
    );
    expect(reason).toMatch(/A copy from another folder has not changed/);
    expect(reason).toMatch(/Nothing updates the rest/);
    expect(reason).not.toMatch(/The others have/);
  });

  it("says nothing updates copies none of which is scanned", () => {
    const agent = variant({ captured_by: "agent" });
    const status = describeContentFork(group([agent, OLD]), NOW);
    expect(status.kind).toBe("not_scanned");
    expect(status.attention).toBe("none");
    expect(scannedCopy([agent, OLD])).toBeNull();
  });

  it("never guesses who stored a copy or when", () => {
    for (const gap of [
      { captured_by: undefined },
      { captured_by: null },
      { updated_at: "not a date" },
    ]) {
      const g = group([variant(), { ...OLD, ...gap }]);
      expect(describeContentFork(g, NOW).kind).toBe("not_known");
      expect(scannedCopy(g.variants)).toBeNull();
      expect(otherStatus(g.variants)).toBeNull();
    }
    expect(describeContentFork(group([]), NOW).kind).toBe("not_known");
  });

  it("orders copies last saved first, an unreadable time last", () => {
    const bad = variant({ id: "bad", updated_at: "not a date" });
    expect(orderVariants([bad, OLD, variant()]).map((v) => v.id)).toEqual([
      "scan",
      "old",
      "bad",
    ]);
  });

  it("puts stored statuses into words", () => {
    expect(statusWords("in_progress")).toBe(statusWords("in progress"));
    expect(statusWords("`draft`")).toBe("Draft");
    expect(statusWords("")).toBe("No status");
    expect(statusWords("used")).toBe("Used");
  });
});

describe("different documents, one name", () => {
  it("is calm: both are kept", () => {
    const status = describeKindFork(fork());
    expect(status.attention).toBe("none");
    expect(status.reason).toContain(
      "investigation prompt and investigation report"
    );
  });

  it("says when the same text is stored under two types", () => {
    const variants = fork().variants.map((v) => ({
      ...v,
      content_sha256: "same",
    }));
    expect(describeKindFork(fork({ variants })).label).toBe("Same text twice");
  });

  it("is worth a look only when updates stopped and no type is fixed", () => {
    const open = fork().variants.map((v) => ({
      ...v,
      kind_locked: false,
      captured_by: "runner_scan",
    }));
    const stopped = describeKindFork(fork({ variants: open }));
    expect(stopped.kind).toBe("updates_stopped");
    expect(stopped.attention).toBe("waiting");

    // Both fixed: nobody can change it, and the row still says what it means.
    const fixed = open.map((v) => ({ ...v, kind_locked: true }));
    const stuck = describeKindFork(fork({ variants: fixed }));
    expect(stuck.attention).toBe("none");
    expect(stuck.reason).toMatch(/does not pick it up/);

    // The route's own answer wins over what the copies look like.
    expect(
      describeKindFork(fork({ variants: open, resolvable: true })).attention
    ).toBe("none");
  });

  it("does not call a pair calm when who stored it was not said", () => {
    const variants = fork().variants.map((v) => ({
      ...v,
      captured_by: undefined,
    }));
    const unknown = describeKindFork(fork({ variants }));
    expect(unknown.kind).toBe("not_known");
    expect(unknown.attention).toBe("waiting");
  });

  it("keys a name used twice in both families as two rows", () => {
    expect(kindForkKey(fork({ family: "spec" }))).not.toBe(
      kindForkKey(fork({ family: "plan" }))
    );
  });
});

describe("a name whose file is no longer read", () => {
  const scans = (kind_locked: boolean) =>
    fork({
      resolvable: false,
      variants: fork().variants.map((v) => ({
        ...v,
        kind_locked,
        captured_by: "runner_scan",
      })),
    });

  it("asks for the type while none is fixed", () => {
    const h = headline({
      ...CLEAN,
      kind_forks: [scans(false)],
      kind_fork_total: 1,
    });
    expect(h.level).toBe("amber");
    expect(h.headline).toBe("1 no longer updated until you confirm a type");
    expect(h.detail).not.toMatch(/An agent/);
  });

  it("is said, and never green, once both are fixed", () => {
    const h = headline({
      ...CLEAN,
      kind_forks: [scans(true)],
      kind_fork_total: 1,
    });
    expect(h.level).toBe("amber");
    expect(h.detail).toContain("1 no longer updated from its file");
  });
});

describe("saved by two projects", () => {
  it("says the record is overwritten, the file is not, and where it is filed", () => {
    const status = describeTenantContest(CONTEST, "Automation");
    expect(status.attention).toBe("none");
    expect(status.reason).toMatch(/each save replaces the text/);
    expect(status.reason).toContain("qontinui-automation-dev-notes/plans");
    expect(status.reason).toContain("under Automation now");
  });

  it("has no copies to compare when no folder is recorded, and says so", () => {
    const row = { ...CONTEST, source_repo: null };
    expect(describeTenantContest(row, null).label).toMatch(/no folder/);
    expect(describeTenantContest(row, null).attention).toBe("none");
    const h = headline({
      ...CLEAN,
      contested_tenants: [row],
      contested_tenant_total: 1,
    });
    expect(h.level).toBe("neutral");
    expect(h.headline).toBe("No duplicate copy needs you");
    expect(h.detail).toContain("1 saved by two projects with no folder");
  });
});

describe("the list", () => {
  it("puts a copy that still gives another status first, then the last saved", () => {
    const agrees = { ...OLD, status: "shipped" };
    const list = deriveForkList(
      {
        ...CLEAN,
        groups: [
          group([variant(), OLD], "earlier"),
          group(
            [variant(), { ...agrees, updated_at: "2026-12-31T00:00:00Z" }],
            "agrees"
          ),
          group(
            [variant(), { ...OLD, updated_at: "2026-12-30T00:00:00Z" }],
            "later"
          ),
        ],
        total: 3,
      },
      NOW
    );
    expect(list.copies.map((r) => r.group.slug)).toEqual([
      "later",
      "earlier",
      "agrees",
    ]);
  });

  it("takes the title from the folder's copy", () => {
    const list = deriveForkList(
      {
        ...CLEAN,
        groups: [group([{ ...OLD, title: "Older words" }, variant()])],
        total: 1,
      },
      NOW
    );
    expect(rowTitle(list.copies[0])).toBe("A plan");
  });

  it("finds by title or file name, with or without hyphens", () => {
    expect(
      matchesSearch("watcher ignores", "2027-01-01-the-watcher-ignores")
    ).toBe(true);
    expect(matchesSearch("2026-09-05-a.md", "2026-09-05-a")).toBe(true);
    expect(matchesSearch("absent", "2026-09-05-a", undefined)).toBe(false);
  });
});

describe("the headline", () => {
  const LISTED: DivergentResponse = {
    ...CLEAN,
    groups: [group([variant(), OLD])],
    total: 1,
    kind_forks: [fork()],
    kind_fork_total: 1,
    contested_tenants: [CONTEST],
    contested_tenant_total: 1,
    tenant_unattributed_count: 3421,
  };

  it("is calm over old records, and says what it cannot see", () => {
    const h = headline(LISTED);
    // Green would vouch for what was never recorded.
    expect(h.level).toBe("neutral");
    expect(h.headline).toBe("No duplicate copy needs you");
    expect(h.detail).toBe(
      "3 listed · sharing between projects not known for 3,421"
    );
  });

  it("counts the rows to compare and says whose work that is", () => {
    const newer = { ...OLD, updated_at: "2027-01-02T12:00:00Z" };
    const h = headline({ ...LISTED, groups: [group([variant(), newer])] });
    expect(h.level).toBe("amber");
    expect(h.headline).toBe("1 document needs its copies compared");
    expect(h.detail).toMatch(/An agent can compare them/);

    const part = headline({
      ...LISTED,
      groups: [group([variant(), newer])],
      kind_forks: undefined,
    });
    expect(part.headline).toBe("At least 1 document needs its copies compared");
    expect(part.detail).toMatch(/Part of the list was not read/);
  });

  it("says so when nothing is stored twice", () => {
    expect(headline(CLEAN).level).toBe("green");
    expect(headline(CLEAN).detail).toBe(
      "No document is stored with different texts"
    );
  });

  it("is never green over a list the route left out or cut short", () => {
    for (const gap of [
      { groups: undefined },
      { total: undefined },
      { total: 4 },
      { kind_forks: undefined },
      { kind_fork_total: 3 },
      { contested_tenants: undefined },
      { contested_tenant_total: undefined },
      { contested_tenant_total: 201 },
    ]) {
      const h = headline({ ...CLEAN, ...gap });
      expect(h.level).toBe("amber");
      expect(h.headline).toBe("Part of the list was not read");
    }
    expect(
      headline({ ...CLEAN, tenant_unattributed_count: undefined }).detail
    ).toMatch(/not known/);
  });

  it("is never green on a failed read", () => {
    expect(headline(CLEAN, true).level).toBe("amber");
    expect(headline(CLEAN, true).headline).toMatch(/last good read/);
    expect(describeForks(null, true).headline).toMatch(/could not be read/);
    // Loading is no fault.
    expect(describeForks(null, false).level).toBe("neutral");
  });
});
