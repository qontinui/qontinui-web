import { describe, expect, it } from "vitest";
import type { CoordFindingRow } from "./findingStatus";
import {
  VISIT_GAP_MS,
  aboutLinks,
  displayTitle,
  displayTopic,
  exactNames,
  findingMarkdown,
  groupByTitle,
  kindLabel,
  matchesSearch,
  nextVisit,
  reposOf,
  spanWords,
  viewOf,
} from "./findingText";

const GATE = "6cd2b7a5-d544-400f-8d45-b4925ab72b5f";

const row = (over: Partial<CoordFindingRow> = {}): CoordFindingRow => ({
  finding_id: "fec41291-67ed-4cf8-b331-888ad1126b45",
  ...over,
});

it("one row holds findings of one title, recipient, sort and dossier", () => {
  const same = { title: "Main is red", kind: "gotcha", topic: "ci" };
  const rows = [
    row({ finding_id: "1", ...same }),
    row({ finding_id: "2", ...same, topic: "merge" }),
    row({ finding_id: "3", ...same, topic: "operator-notify" }),
    row({ finding_id: "4", ...same, kind: "status" }),
    row({ finding_id: "5", ...same, topic: "dossier:red-main" }),
    row({
      finding_id: "6",
      ...same,
      artifact_refs: { dossier_slug: "red-main" },
    }),
    row({
      finding_id: "7",
      ...same,
      artifact_refs: { dossier_slug: "flakes" },
    }),
  ];
  expect(
    groupByTitle(rows, rows).map((g) => g.members.map((m) => m.finding_id))
  ).toEqual([["1", "2"], ["3"], ["4"], ["5", "6"], ["7"]]);
});

describe("words for a finding", () => {
  it("has a word for each of coord's kinds and none for another", () => {
    expect(kindLabel("gotcha")).toBe("Pitfall");
    expect(kindLabel("newly-invented")).toBeNull();
    expect(kindLabel(null)).toBeNull();
  });

  it("drops filing marks from titles and subjects, never the message", () => {
    expect(
      displayTitle({
        title: "DOSSIER-CONTRIB finish-session-x — it failed - twice",
      })
    ).toBe("it failed - twice");
    expect(displayTitle({ title: "DOSSIER-CONTRIB finish-x: it failed" })).toBe(
      "it failed"
    );
    expect(displayTitle({ title: "RETRACTED abc — it failed" })).toBe(
      "RETRACTED abc — it failed"
    );
    expect(displayTitle({ title: "A plain title: with a colon" })).toBe(
      "A plain title: with a colon"
    );
    expect(displayTitle({ title: "  " })).toBe("(untitled finding)");
    expect(displayTopic({ topic: "dossier:flaky-tests" })).toBe("flaky-tests");
  });

  it("falls back to the opening choice", () => {
    expect(viewOf("nonsense").id).toBe("found");
    expect(viewOf("caveat").kind).toBe("caveat");
  });
});

describe("findingMarkdown", () => {
  it("keeps line breaks, paragraphs and lists", () => {
    expect(findingMarkdown("WHAT. a\nWHY. b\n\nEND\n- one\n* two")).toBe(
      "WHAT. a  \nWHY. b\n\nEND  \n- one  \n- two"
    );
  });

  it("does not let paths and names turn into markup, and keeps bold", () => {
    expect(findingMarkdown("~/.claude*/p/*/ <id> __x__ **bold**")).toBe(
      "\\~/.claude\\*/p/\\*/ \\<id> \\_\\_x\\_\\_ **bold**"
    );
  });

  it("leaves code alone", () => {
    const code = "`a_*b` and\n```sh\nls *.ts\nx < y\n```";
    expect(findingMarkdown(code)).toBe(
      "`a_*b` and  \n```sh\nls *.ts\nx < y\n```"
    );
  });
});

describe("findingMarkdown, text that is already right", () => {
  it("leaves addresses, indented code and escapes alone", () => {
    for (const text of [
      "https://github.com/a/b/blob/main/my_file_name.py",
      "\n\n    my_var = a < b",
      "\\_esc\\_",
    ]) {
      expect(findingMarkdown(text)).toBe(text);
    }
    // A nested list item is indented too, and is not code.
    expect(findingMarkdown("- a\n\n    - __b__")).toBe(
      "- a\n\n    - \\_\\_b\\_\\_"
    );
    expect(findingMarkdown("see\n\n    my_var = 1\n\na_b")).toBe(
      "see\n\n    my_var = 1\n\na\\_b"
    );
  });
});

describe("aboutLinks", () => {
  it("links what has a page, once, and leaves files and names out", () => {
    const links = aboutLinks(
      row({
        topic: "dossier:flaky-tests",
        resource_keys: [
          "qontinui/qontinui-coord#5398",
          "qontinui/qontinui-coord#5398:lineage",
          `gate:${GATE}`,
          `claude-session:${GATE}`,
          "plan:2026-12-22-fleet-bundle-carry",
          "2026-12-22-fleet-bundle-carry",
          "prompt_document:policy/git-operations",
          "scripts/land.sh",
          "node4",
        ],
      }),
      null
    );
    expect(links.map((l) => [l.label, l.href])).toEqual([
      ["Dossier: flaky tests", "/admin/coord/dossiers?slug=flaky-tests"],
      [
        "qontinui-coord #5398",
        "https://github.com/qontinui/qontinui-coord/pull/5398",
      ],
      ["Gate 6cd2b7a5", `/admin/coord/gates?gate=${GATE}`],
      ["Session 6cd2b7a5", `/sessions/${GATE}`],
      [
        "Plan: fleet bundle carry",
        "/admin/coord/plans?q=2026-12-22-fleet-bundle-carry",
      ],
      [
        "Document: git operations",
        "/admin/coord/prompt-documents?kind=policy&name=git-operations",
      ],
    ]);
  });
});

describe("the search", () => {
  const found = row({
    title: "Lanes wait",
    topic: "plan-lanes",
    body: "turn said no",
    resource_keys: ["qontinui/qontinui-web#12", "scripts/land.sh", "repo:a/b"],
  });

  it("needs every word, in any part, hyphen or not", () => {
    expect(matchesSearch(found, "Plan lanes")).toBe(true);
    expect(matchesSearch(found, "plan-lanes turn")).toBe(true);
    expect(matchesSearch(found, "qontinui-web#12")).toBe(true);
    expect(matchesSearch(found, "plan zebra")).toBe(false);
  });

  it("knows a repository from a file", () => {
    expect(reposOf([found])).toEqual(["qontinui/qontinui-web", "a/b"]);
  });

  it("asks for a repository, pull request and plan under each name they have", () => {
    const known = { repos: ["qontinui/qontinui-web"], topics: [] };
    const none = { repos: [], topics: [] };
    expect(exactNames("qontinui-web", known)?.resourceKeys.split(",")).toEqual([
      "qontinui-web",
      "repo:qontinui-web",
      "plan:qontinui-web",
      "dossier:qontinui-web",
      "pr:qontinui-web",
      "qontinui/qontinui-web",
      "repo:qontinui/qontinui-web",
    ]);
    expect(exactNames("qontinui-web#12", known)?.resourceKeys).toContain(
      "qontinui/qontinui-web#12"
    );
    expect(
      exactNames("https://github.com/a/b/pull/7", none)?.resourceKeys
    ).toContain("a/b#7");
    expect(exactNames("Flaky tests", none)?.topic).toBe("flaky-tests");
    expect(exactNames("#12", known)?.resourceKeys).toContain(
      "pr:qontinui/qontinui-web#12"
    );
    expect(
      exactNames("flaky-tests", { repos: [], topics: ["dossier:flaky-tests"] })
        ?.topic
    ).toBe("dossier:flaky-tests");
    expect(exactNames("a", none)).toBeNull();
    expect(exactNames("one, two", none)).toBeNull();
  });
});

describe("time", () => {
  it("says a span in the unit a person would use", () => {
    expect(spanWords(20_000)).toBe("1 minute");
    expect(spanWords(40 * 60_000)).toBe("40 minutes");
    expect(spanWords(5 * 3_600_000)).toBe("5 hours");
    expect(spanWords(3 * 86_400_000)).toBe("3 days");
  });

  it("keeps the last visit through a reload, and moves it after a pause", () => {
    const first = nextVisit(null, 1_000);
    expect(first.previous).toBeNull();
    const reload = nextVisit(first.store, 2_000);
    expect(reload.previous).toBeNull();
    const later = nextVisit(reload.store, 2_000 + VISIT_GAP_MS + 1);
    expect(later.previous).toBe(2_000);
    const laterReload = nextVisit(later.store, 2_000 + VISIT_GAP_MS + 5_000);
    expect(laterReload.previous).toBe(2_000);
    expect(nextVisit("{broken", 5).previous).toBeNull();
  });
});
