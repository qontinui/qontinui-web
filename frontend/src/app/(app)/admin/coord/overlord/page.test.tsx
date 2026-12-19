/**
 * `/admin/coord/overlord` — the page WIRES the derivations pinned in
 * `_lib/overlordLedger.test.ts`: the awaiting finishes sit above the ledger, a
 * label posts exactly the body coord expects and re-reads, a false finish
 * offers `/finish-session --undo`, the agreement headline is `insufficient`
 * below 20 labels, and every shape of not-knowing reads UNKNOWN, never 0.
 *
 * The mocked ledger answers as coord does (`overlord_interventions.rs`
 * `list_core`): every filter matches a chain's NEWEST row, pages are ordered
 * `observed_at DESC, intervention_id DESC`, and `truncated` is
 * `offset + served < total_matching`. So a chain whose finish or escalation
 * sits under a later re-check (`leave`) or re-judgment (`nudge`) is exactly
 * the chain a filtered read would miss.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { absoluteTime } from "@/components/console";
import type { OverlordInterventionsQuery } from "@/lib/api/operations/overlordInterventions";
import {
  OPERATOR_USER_ID,
  STOP_SHORT_MANUAL_DOC,
  escalationRow,
  falseFinishRow,
  labelRow,
  recheckRow,
  rejudgmentRow,
  successor,
  wireEntry,
  wirePage,
  wireRow,
  type WireRow,
} from "./__fixtures__/ledger";

// The page reads through the typed client; its request shape is pinned in
// `lib/api/operations/overlordInterventions.test.ts`.
const listInterventions = vi.fn();
const postLabel = vi.fn();
vi.mock("@/lib/api/operations/overlordInterventions", () => ({
  listOverlordInterventions: (query: OverlordInterventionsQuery) =>
    listInterventions(query),
  postOverlordLabel: (body: unknown) => postLabel(body),
}));
const fetchDocument = vi.fn();
vi.mock("@/lib/api/operations/coordPromptDocuments", () => ({
  fetchPromptDocument: (kind: string, name: string) =>
    fetchDocument(kind, name),
}));

import CoordOverlordLedgerPage from "./page";

/** The fixture rows' coord session: the hint a label carries when its chain has one. */
const SESSION = "5e551011-0000-4000-8000-000000000001";
const CLAUDE_ID = "c1a0de00-0000-4000-8000-0000000000aa";
const REJUDGED_CLAUDE_ID = "c1a0de00-0000-4000-8000-0000000000bb";

/** A readable intervention id: its first eight characters are `prefix`. */
function iid(prefix: string): string {
  return `${prefix}-0000-4000-8000-000000000000`;
}

/**
 * The undo offer names the session to run `/finish-session --undo` IN, and the
 * command it copies names none: `/finish-session` acts on the session it runs
 * in, so a `--session` argument would not reopen the session named here.
 */
function expectUndoOffer(offer: HTMLElement, claudeCodeSessionId: string) {
  expect(within(offer).getByTestId("overlord-undo-session")).toHaveTextContent(
    claudeCodeSessionId
  );
  expect(offer.querySelector("code")?.textContent).toBe(
    "/finish-session --undo"
  );
  expect(offer).not.toHaveTextContent("--session");
}

// The executed finishes.
const openFinish = wireRow({
  intervention_id: iid("f1000000"),
  claude_code_session_id: CLAUDE_ID,
  observed_at: "2026-12-01T08:00:00Z",
});
const rightFinish = wireRow({
  intervention_id: iid("f2000000"),
  observed_at: "2026-11-30T08:00:00Z",
});
// Re-checked at T+4 h only (a `leave` row on top): nothing cleared it.
const recheckedFinish = wireRow({
  intervention_id: iid("f3000000"),
  observed_at: "2026-11-29T08:00:00Z",
});
const recheck = recheckRow(
  recheckedFinish,
  { t4h: { verdict: "passed" } },
  { observed_at: "2026-11-29T12:00:00Z" }
);
// Re-judged since (a `nudge`, class A, on top): it starts unlabelled. Like
// most of coord's chains it has no coord session, so a label on it carries
// its Claude Code session as the hint.
const rejudgedFinish = wireRow({
  intervention_id: iid("f4000000"),
  session_id: null,
  claude_code_session_id: REJUDGED_CLAUDE_ID,
  observed_at: "2026-11-28T08:00:00Z",
});
const nudge = rejudgmentRow(rejudgedFinish, {
  stop_class: "A",
  verb: "nudge",
  observed_at: "2026-11-28T12:00:00Z",
});

// The escalations.
const citation = {
  doc: "escalation-bar",
  clause: "escalation-closed-list",
  item: 2,
  version: 13,
};
const openEscalation = escalationRow(citation, {
  intervention_id: iid("e1000000"),
  observed_at: "2026-12-02T10:00:00Z",
});
const labelledEscalations: WireRow[][] = [
  ...Array.from({ length: 3 }, () => {
    const e = escalationRow(citation);
    return [e, labelRow(e, "A")];
  }),
  ...Array.from({ length: 2 }, () => {
    const e = escalationRow("planning-and-scope finish-to-zero");
    return [e, labelRow(e, "B")];
  }),
];
// Escalated, then re-judged: still an escalation, and still unlabelled.
const rejudgedEscalation = escalationRow(citation, {
  intervention_id: iid("e2000000"),
  observed_at: "2026-11-27T10:00:00Z",
});
const escalationNudge = rejudgmentRow(rejudgedEscalation, {
  stop_class: "A",
  verb: "nudge",
  observed_at: "2026-11-27T12:00:00Z",
});

/** coord's ledger, one array of rows per chain, oldest row first. */
let chains: WireRow[][];
/** Chains coord serves with `history_truncated: true`. */
let partial: Set<string>;
/** Chains coord serves with no `history_len`. */
let lengthless: Set<string>;

function newest(chain: WireRow[]): WireRow {
  const row = chain[chain.length - 1];
  if (!row) throw new Error("a chain has at least one row");
  return row;
}

/** coord's filters, each matched against the chain's NEWEST row. */
function matches(q: OverlordInterventionsQuery, chain: WireRow[]): boolean {
  const row = newest(chain);
  if (q.verb !== undefined && row.verb !== q.verb) return false;
  if (q.mode !== undefined && row.mode !== q.mode) return false;
  if (q.stop_class !== undefined && row.stop_class !== q.stop_class) {
    return false;
  }
  if (
    q.unlabelled === true &&
    (row.operator_label !== null || row.label_kind !== null)
  ) {
    return false;
  }
  return true;
}

/** `observed_at DESC, intervention_id DESC`, on the newest row. */
function byNewestDesc(a: WireRow[], b: WireRow[]): number {
  const x = newest(a);
  const y = newest(b);
  const at = String(y.observed_at).localeCompare(String(x.observed_at));
  return at !== 0 ? at : y.intervention_id.localeCompare(x.intervention_id);
}

function servePage(q: OverlordInterventionsQuery) {
  const matching = chains.filter((c) => matches(q, c)).sort(byNewestDesc);
  const offset = q.offset ?? 0;
  const limit = q.limit ?? 50;
  const served = matching.slice(offset, offset + limit).map((c) => {
    const id = newest(c).intervention_id;
    let entry = wireEntry(c);
    if (partial.has(id)) entry = { ...entry, history_truncated: true };
    if (lengthless.has(id)) entry = { ...entry, history_len: null };
    return entry;
  });
  return wirePage(served, {
    total_matching: matching.length,
    truncated: offset + served.length < matching.length,
    limit,
    offset,
  });
}

/** The full-ledger set read: the page's only read at 200. */
function isSetRead(q: OverlordInterventionsQuery) {
  return q.limit === 200;
}

function rejection(status: number, detail: unknown): Error {
  return new Error(
    `GET /api/v1/admin/coord/overlord/interventions?limit=200&offset=0 failed: ${status} - ${JSON.stringify({ detail })}`
  );
}

/** Replace one chain (found by its intervention id) with `rows`. */
function setChain(rows: WireRow[]) {
  const id = newest(rows).intervention_id;
  chains = chains.map((c) => (newest(c).intervention_id === id ? rows : c));
}

async function expand(
  user: ReturnType<typeof userEvent.setup>,
  row: HTMLElement
) {
  const toggle = row.querySelector<HTMLButtonElement>("button[aria-expanded]");
  if (!toggle) throw new Error("no row toggle");
  await user.click(toggle);
}

/** The row in `rows` showing the intervention id that starts with `prefix`. */
function rowFor(rows: HTMLElement[], prefix: string): HTMLElement {
  const row = rows.find((r) => r.textContent?.includes(prefix));
  if (!row) throw new Error(`no row for ${prefix}`);
  return row;
}

beforeEach(() => {
  listInterventions.mockReset();
  postLabel.mockReset();
  fetchDocument.mockReset();
  chains = [
    [openFinish],
    [rightFinish, labelRow(rightFinish, "E")],
    [recheckedFinish, recheck],
    [rejudgedFinish, nudge],
    [openEscalation],
    ...labelledEscalations,
    [rejudgedEscalation, escalationNudge],
  ];
  partial = new Set();
  lengthless = new Set();
  listInterventions.mockImplementation(async (q: OverlordInterventionsQuery) =>
    servePage(q)
  );
  fetchDocument.mockResolvedValue(STOP_SHORT_MANUAL_DOC);
});

describe("/admin/coord/overlord", () => {
  it("reads the whole ledger unfiltered, a ledger page and the served stop-short document", async () => {
    render(<CoordOverlordLedgerPage />);
    await screen.findAllByTestId("overlord-finish-row");
    const queries: OverlordInterventionsQuery[] =
      listInterventions.mock.calls.map((c) => c[0]);
    expect(queries).toContainEqual({ limit: 200, offset: 0 });
    expect(queries).toContainEqual({ limit: 50, offset: 0 });
    // The set read carries no filter: coord would match it to newest rows.
    for (const q of queries.filter(isSetRead)) {
      expect(Object.keys(q).sort()).toEqual(["limit", "offset"]);
    }
    expect(fetchDocument).toHaveBeenCalledWith(
      "success_metric",
      "stop-short-rate"
    );
  });

  it("lists every finish awaiting a verdict above the queue and the ledger, re-checked and re-judged ones included", async () => {
    render(<CoordOverlordLedgerPage />);
    const rows = await screen.findAllByTestId("overlord-finish-row");
    // Oldest first; the E-labelled finish is not listed.
    expect(rows).toHaveLength(3);
    const [first, second, third] = rows;
    expect(first).toHaveTextContent("f4000000");
    expect(first).toHaveTextContent("since: nudge (A)");
    expect(second).toHaveTextContent("f3000000");
    expect(second).toHaveTextContent("since: leave (E)");
    expect(third).toHaveTextContent("f1000000");

    const headlines = screen.getByTestId("overlord-ledger-headlines");
    const finishes = screen.getByTestId("overlord-ledger-finishes");
    const queue = screen.getByTestId("overlord-ledger-escalations");
    const ledger = screen.getByTestId("overlord-ledger-list");
    const follows = (a: HTMLElement, b: HTMLElement) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(headlines, finishes)).toBe(true);
    expect(follows(finishes, queue)).toBe(true);
    expect(follows(queue, ledger)).toBe(true);
    expect(
      screen.getByTestId("coord-overlord-ledger-health")
    ).toHaveTextContent("3 executed finishes await your verdict");
    // N counts every chain that executed a finish, whatever came after it.
    expect(
      screen.getByTestId("overlord-ledger-badge-finishes")
    ).toHaveTextContent("executed finishes 4");
    expect(
      screen.getByTestId("overlord-ledger-false-finish-value")
    ).toHaveTextContent("false finishes0 of 4");
    // Beside it, how many of them anyone reviewed: only the finish labelled E.
    expect(
      screen.getByTestId("overlord-ledger-false-finish-reviewed")
    ).toHaveTextContent("reviewed1 of 4");
  });

  it("posts a false finish with its note on a re-judged finish, then offers /finish-session --undo and counts it", async () => {
    const user = userEvent.setup();
    render(<CoordOverlordLedgerPage />);
    const row = rowFor(
      await screen.findAllByTestId("overlord-finish-row"),
      "f4000000"
    );
    await expand(user, row);
    await user.type(
      within(row).getByTestId("overlord-finish-note"),
      "the PR was never opened"
    );
    postLabel.mockImplementation(async () => {
      // coord now holds the label: the re-read serves it.
      setChain([
        rejudgedFinish,
        nudge,
        falseFinishRow(nudge, "the PR was never opened"),
      ]);
      return {
        id: "11111111-0000-4000-8000-000000000001",
        intervention_id: rejudgedFinish.intervention_id,
        label_kind: "false_finish",
        label_source: "operator_page",
        recorded_by_user_id: OPERATOR_USER_ID,
        claude_code_session_id: REJUDGED_CLAUDE_ID,
        note_stored: true,
      };
    });
    await user.click(within(row).getByTestId("overlord-finish-false-finish"));

    await waitFor(() =>
      expect(postLabel).toHaveBeenCalledWith({
        intervention_id: rejudgedFinish.intervention_id,
        claude_code_session_id: REJUDGED_CLAUDE_ID,
        label_kind: "false_finish",
        note: "the PR was never opened",
      })
    );
    const offer = await screen.findByTestId("overlord-finishes-outcome-undo");
    expectUndoOffer(offer, REJUDGED_CLAUDE_ID);
    const outcome = screen.getByTestId("overlord-finishes-outcome");
    expect(outcome).toHaveTextContent(
      'with the note "the PR was never opened"'
    );
    expect(outcome).toHaveTextContent("label source operator_page");
    // The re-read moved it out of the awaiting list and into k.
    await waitFor(() =>
      expect(screen.getAllByTestId("overlord-finish-row")).toHaveLength(2)
    );
    expect(
      screen.getByTestId("overlord-ledger-false-finish-value")
    ).toHaveTextContent("false finishes1 of 4");
    // The labelled chain keeps its offer below the list.
    expect(screen.getByTestId("overlord-false-finishes")).toBeInTheDocument();
  });

  it("posts A on an executed finish as a false finish naming A, and says when coord dropped the note", async () => {
    const user = userEvent.setup();
    render(<CoordOverlordLedgerPage />);
    const row = rowFor(
      await screen.findAllByTestId("overlord-finish-row"),
      "f1000000"
    );
    await expand(user, row);
    await user.type(
      within(row).getByTestId("overlord-finish-note"),
      "owed the migration"
    );
    postLabel.mockImplementation(async () => {
      setChain([openFinish, falseFinishRow(openFinish, undefined, {}, "A")]);
      return {
        id: "22222222-0000-4000-8000-000000000001",
        label_kind: "false_finish",
        operator_label: "A",
        label_source: "operator_page",
        note_stored: false,
        note_refused: { error: "evidence_too_large", field: "evidence" },
      };
    });
    await user.click(within(row).getByTestId("overlord-finish-label-A"));

    await waitFor(() =>
      expect(postLabel).toHaveBeenCalledWith({
        intervention_id: openFinish.intervention_id,
        session_id: SESSION,
        label_kind: "false_finish",
        operator_label: "A",
        note: "owed the migration",
      })
    );
    const outcome = await screen.findByTestId("overlord-finishes-outcome");
    expect(outcome).toHaveTextContent("Recorded a false finish (class A)");
    expect(outcome).toHaveTextContent(
      "but the note was not stored: coord refused it (evidence_too_large on evidence)"
    );
    expectUndoOffer(
      screen.getByTestId("overlord-finishes-outcome-undo"),
      CLAUDE_ID
    );
    await waitFor(() =>
      expect(
        screen.getByTestId("overlord-ledger-false-finish-value")
      ).toHaveTextContent("false finishes1 of 4")
    );
  });

  it("says a finish of another class takes class labels only, and offers no false finish on it", async () => {
    const user = userEvent.setup();
    // coord's finish predicate has no class term: a legacy class-D finish is
    // listed too.
    const legacyFinish = wireRow({
      intervention_id: iid("f6000000"),
      stop_class: "D",
      legacy_class: true,
      observed_at: "2026-11-26T08:00:00Z",
    });
    chains.push([legacyFinish]);
    postLabel.mockResolvedValue({ id: "55555555-0000-4000-8000-000000000001" });
    render(<CoordOverlordLedgerPage />);
    const row = rowFor(
      await screen.findAllByTestId("overlord-finish-row"),
      "f6000000"
    );
    await expand(user, row);
    expect(
      within(row).getByTestId("overlord-finish-why-class")
    ).toHaveTextContent(
      "The overlord classified this finish D and marked the session finished. A false finish grades an E finish, so this page offers no false-finish button here."
    );
    expect(
      within(row).queryByTestId("overlord-finish-false-finish")
    ).toBeNull();
    expect(within(row).queryByTestId("overlord-finish-note")).toBeNull();
    await user.click(within(row).getByTestId("overlord-finish-label-A"));
    await waitFor(() =>
      expect(postLabel).toHaveBeenCalledWith({
        intervention_id: legacyFinish.intervention_id,
        session_id: SESSION,
        label_kind: "class",
        operator_label: "A",
      })
    );

    // An E finish keeps the false-finish offer and its own words.
    const eFinish = rowFor(
      screen.getAllByTestId("overlord-finish-row"),
      "f1000000"
    );
    await expand(user, eFinish);
    expect(
      within(eFinish).queryByTestId("overlord-finish-why-class")
    ).toBeNull();
    expect(
      within(eFinish).getByTestId("overlord-finish-false-finish")
    ).toBeInTheDocument();
  });

  it("posts class A from 'The agent could have done it', naming the cited clause", async () => {
    const user = userEvent.setup();
    postLabel.mockResolvedValue({
      id: "33333333-0000-4000-8000-000000000001",
      label_source: "operator_page",
    });
    render(<CoordOverlordLedgerPage />);
    const rows = await screen.findAllByTestId("overlord-escalation-row");
    // Every chain that escalated, the re-judged one included; unlabelled first.
    expect(rows).toHaveLength(7);
    const [first, second] = rows;
    if (!first || !second) throw new Error("no escalation rows");
    expect(first).toHaveTextContent("e1000000");
    expect(second).toHaveTextContent("e2000000");
    // Dated by its escalation (10:00), not by the re-judgment after it (12:00).
    expect(within(second).getByTestId("row-time")).toHaveAttribute(
      "title",
      `Escalated ${absoluteTime("2026-11-27T10:00:00Z")}`
    );
    for (const row of [first, second]) {
      expect(
        within(row).getByTestId("overlord-escalation-verdict")
      ).toHaveTextContent("unlabelled");
    }
    expect(first).toHaveTextContent(
      "escalation-bar escalation-closed-list item 2 (v13)"
    );
    await expand(user, first);
    // Three escalations citing the same clause are labelled A.
    expect(
      within(first).getByTestId("overlord-escalation-occurrences")
    ).toHaveTextContent(
      '3 escalations citing this clause are labelled "could have done it".'
    );
    expect(
      within(first).getByTestId("overlord-escalation-policy-link")
    ).toHaveAttribute(
      "href",
      "/admin/coord/prompt-documents?kind=policy&name=escalation-bar"
    );
    await user.click(
      within(first).getByRole("button", {
        name: "The agent could have done it",
      })
    );
    await waitFor(() =>
      expect(postLabel).toHaveBeenCalledWith({
        intervention_id: openEscalation.intervention_id,
        session_id: SESSION,
        label_kind: "class",
        operator_label: "A",
      })
    );
    expect(
      await screen.findByTestId("overlord-escalations-outcome")
    ).toHaveTextContent("Recorded class A");
  });

  it("reads `insufficient`, not a share, below 20 labelled escalations", async () => {
    render(<CoordOverlordLedgerPage />);
    await waitFor(() =>
      expect(
        screen.getByTestId("overlord-ledger-agreement-value")
      ).toHaveTextContent("could have done itinsufficient")
    );
    expect(
      screen.getByTestId("overlord-ledger-agreement-labels")
    ).toHaveTextContent("5 of 20 labels");
  });

  it("reads UNKNOWN, never 0, when the ledger cannot be read", async () => {
    listInterventions.mockImplementation(
      async (q: OverlordInterventionsQuery) => {
        if (isSetRead(q)) {
          throw rejection(504, {
            error: "coord_timeout",
            message: "coord did not answer in time; the ledger was not read",
          });
        }
        return servePage(q);
      }
    );
    render(<CoordOverlordLedgerPage />);
    expect(
      await screen.findByTestId("overlord-finishes-unknown")
    ).toHaveTextContent(
      "UNKNOWN — coord did not answer in time; the ledger was not read"
    );
    expect(screen.queryByTestId("overlord-finishes-empty")).toBeNull();
    expect(
      screen.getByTestId("overlord-escalations-unknown")
    ).toBeInTheDocument();
    const value = screen.getByTestId("overlord-ledger-false-finish-value");
    expect(value).toHaveTextContent("false finishesUNKNOWN");
    expect(value).not.toHaveTextContent(/\d/);
    const reviewed = screen.getByTestId(
      "overlord-ledger-false-finish-reviewed"
    );
    expect(reviewed).toHaveTextContent("reviewedUNKNOWN");
    expect(reviewed).not.toHaveTextContent(/\d/);
    expect(
      screen.getByTestId("overlord-ledger-agreement-value")
    ).toHaveTextContent("UNKNOWN");
    expect(
      screen.getByTestId("overlord-ledger-badge-awaiting")
    ).toHaveTextContent("awaiting a verdict –");
    expect(
      screen.getByTestId("coord-overlord-ledger-health")
    ).toHaveTextContent("Finishes awaiting a verdict are unknown");
    // The ledger section's own read failed on its own: it still answers.
    expect(
      (await screen.findAllByTestId("overlord-ledger-row")).length
    ).toBeGreaterThan(0);
  });

  it("reads the headlines UNKNOWN, and the counts as floors, when a chain was not served whole", async () => {
    partial = new Set([rightFinish.intervention_id]);
    render(<CoordOverlordLedgerPage />);
    await screen.findAllByTestId("overlord-finish-row");
    expect(
      screen.getByTestId("overlord-ledger-false-finish-value")
    ).toHaveTextContent("false finishesUNKNOWN");
    expect(
      screen.getByTestId("overlord-ledger-agreement-value")
    ).toHaveTextContent("UNKNOWN");
    expect(screen.getByTestId("overlord-finishes-capped")).toHaveTextContent(
      "1 chain has more rows than coord serves, so its oldest rows were not read"
    );
    expect(
      screen.getByTestId("overlord-ledger-badge-awaiting")
    ).toHaveTextContent("awaiting a verdict ≥3");
    expect(
      screen.getByTestId("coord-overlord-ledger-health")
    ).toHaveTextContent("at least 3 executed finishes await your verdict");
  });

  it("counts, on a green strip, the unlabelled finishes a passed T+24 h re-check cleared", async () => {
    const clearedFinish = wireRow({
      intervention_id: iid("f7000000"),
      observed_at: "2026-11-25T08:00:00Z",
    });
    chains = [
      [rightFinish, labelRow(rightFinish, "E")],
      [
        clearedFinish,
        recheckRow(
          clearedFinish,
          { t24h: { verdict: "passed" } },
          { observed_at: "2026-11-26T08:00:00Z" }
        ),
      ],
    ];
    render(<CoordOverlordLedgerPage />);
    await waitFor(() =>
      expect(
        screen.getByTestId("coord-overlord-ledger-health")
      ).toHaveTextContent(
        "No executed finish awaits a verdict (1 cleared by a passed T+24 h re-check)"
      )
    );
    const health = screen.getByTestId("coord-overlord-ledger-health");
    expect(health).toHaveAttribute("data-health-level", "green");
    expect(health).not.toHaveTextContent("carries a verdict");
    expect(screen.getByTestId("overlord-finishes-empty")).toBeInTheDocument();
  });

  it("reads the served stop-short rate as UNKNOWN for a manual: source, with a link to the document", async () => {
    render(<CoordOverlordLedgerPage />);
    await waitFor(() =>
      expect(
        screen.getByTestId("overlord-ledger-stop-short-value")
      ).toHaveTextContent("stop-short rateUNKNOWN")
    );
    expect(
      screen.getByTestId("overlord-ledger-stop-short-reason")
    ).toHaveTextContent("coord serves no computed value for it");
    expect(
      screen.getByTestId("overlord-ledger-stop-short-source")
    ).toHaveTextContent("sourcemanual");
    expect(
      screen.getByTestId("overlord-ledger-stop-short-baseline")
    ).toHaveTextContent("baselinenone");
    expect(
      screen.getByTestId("overlord-ledger-stop-short-link")
    ).toHaveAttribute(
      "href",
      "/admin/coord/prompt-documents?kind=success_metric&name=stop-short-rate"
    );
  });

  it("reads the baseline UNKNOWN, not none, when the document carries no frontmatter", async () => {
    fetchDocument.mockResolvedValue({
      ...STOP_SHORT_MANUAL_DOC,
      body: "The stop-short rate, with its frontmatter lost.\n",
    });
    render(<CoordOverlordLedgerPage />);
    await waitFor(() =>
      expect(
        screen.getByTestId("overlord-ledger-stop-short-source")
      ).toHaveTextContent("sourceunreadable")
    );
    const baseline = screen.getByTestId("overlord-ledger-stop-short-baseline");
    expect(baseline).toHaveTextContent("baselineUNKNOWN");
    expect(baseline).not.toHaveTextContent("none");
    expect(baseline).toHaveAttribute(
      "title",
      "UNKNOWN — the document carries no frontmatter, so its source and baseline are unknown"
    );
    expect(
      screen.getByTestId("overlord-ledger-stop-short-value")
    ).toHaveTextContent("stop-short rateUNKNOWN");
  });

  it("reads the stop-short rate UNKNOWN when its document cannot be read", async () => {
    fetchDocument.mockRejectedValue(
      new Error(
        'GET /api/v1/operations/coord/prompt-documents/success_metric/stop-short-rate failed: 404 - {"detail":{"error":"not_found","message":"no such prompt document"}}'
      )
    );
    render(<CoordOverlordLedgerPage />);
    await waitFor(() =>
      expect(
        screen.getByTestId("overlord-ledger-stop-short-reason")
      ).toHaveTextContent("UNKNOWN — the document could not be read")
    );
    expect(
      screen.getByTestId("overlord-ledger-stop-short-value")
    ).toHaveTextContent("stop-short rateUNKNOWN");
  });

  it("filters the ledger on the newest row, counts only the active tab, and moves no headline", async () => {
    const user = userEvent.setup();
    render(<CoordOverlordLedgerPage />);
    await screen.findAllByTestId("overlord-ledger-row");
    expect(
      screen.getByTestId("overlord-ledger-filter-class-all")
    ).toHaveTextContent("11");
    expect(
      screen.getByTestId("overlord-ledger-filter-class-E")
    ).toHaveTextContent("–");

    await user.click(screen.getByTestId("overlord-ledger-filter-class-E"));
    // Newest row E: the open finish, the E-labelled one and the re-checked
    // one; the re-judged finish's newest row is class A.
    await waitFor(() =>
      expect(
        screen.getByTestId("overlord-ledger-filter-class-E")
      ).toHaveTextContent("3")
    );
    // The section's filter does not reach the derived sets.
    expect(screen.getAllByTestId("overlord-finish-row")).toHaveLength(3);
    expect(
      screen.getByTestId("overlord-ledger-false-finish-value")
    ).toHaveTextContent("false finishes0 of 4");

    await user.click(screen.getByTestId("overlord-ledger-unlabelled"));
    await user.selectOptions(
      screen.getByTestId("overlord-ledger-verb"),
      "finish+close"
    );
    await user.click(screen.getByTestId("overlord-ledger-filter-mode-shadow"));
    await waitFor(() =>
      expect(listInterventions).toHaveBeenCalledWith({
        stop_class: "E",
        verb: "finish+close",
        mode: "shadow",
        unlabelled: true,
        limit: 50,
        offset: 0,
      })
    );
    expect(
      await screen.findByTestId("overlord-ledger-empty")
    ).toHaveTextContent("No chain matches these filters.");
  });

  it("marks the active tab's count stale when only the ledger page's refresh fails", async () => {
    const user = userEvent.setup();
    render(<CoordOverlordLedgerPage />);
    await screen.findAllByTestId("overlord-ledger-row");
    const before = screen.getByTestId("overlord-ledger-filter-class-all");
    expect(before).toHaveTextContent("11");
    expect(before).not.toHaveAttribute("data-count-note");

    // The whole-ledger read still answers; the section's page does not.
    listInterventions.mockImplementation(
      async (q: OverlordInterventionsQuery) => {
        if (isSetRead(q)) return servePage(q);
        throw rejection(504, {
          error: "coord_timeout",
          message: "coord did not answer in time; the ledger was not read",
        });
      }
    );
    await user.click(screen.getByTestId("overlord-ledger-refresh"));
    await screen.findByTestId("overlord-ledger-stale");
    for (const id of [
      "overlord-ledger-filter-class-all",
      "overlord-ledger-filter-mode-all",
    ]) {
      const tab = screen.getByTestId(id);
      expect(tab).toHaveAttribute("data-count-note");
      expect(tab).toHaveTextContent("11*");
      expect(tab).toHaveTextContent(
        "(last good read: the latest refresh failed)"
      );
      expect(tab).toHaveAttribute(
        "title",
        "chains matching every filter now set, at the last good read: the latest refresh failed"
      );
    }
    // A tab the page never read stays a dash, with no note.
    const unread = screen.getByTestId("overlord-ledger-filter-class-E");
    expect(unread).toHaveTextContent("–");
    expect(unread).not.toHaveAttribute("data-count-note");
    expect(
      screen.getByTestId("overlord-ledger-badge-ledger")
    ).toHaveTextContent("ledger 11, stale");
  });

  it("disables A and B, saying why, on a truncated chain whose newest row is class E and whose served rows show no executed E finish", async () => {
    const user = userEvent.setup();
    // Only a later class-E re-check (`leave`) came back: the chain's finish,
    // if it had one, is older than the rows coord serves.
    const cut = wireRow({
      intervention_id: iid("f5000000"),
      stop_class: "E",
      verb: "leave",
      observed_at: "2026-11-26T12:00:00Z",
    });
    chains.push([cut]);
    partial = new Set([cut.intervention_id]);
    postLabel.mockResolvedValue({ id: "66666666-0000-4000-8000-000000000001" });
    render(<CoordOverlordLedgerPage />);
    const row = rowFor(
      await screen.findAllByTestId("overlord-ledger-row"),
      "f5000000"
    );
    await expand(user, row);
    expect(within(row).getByTestId("overlord-ledger-label-A")).toBeDisabled();
    expect(within(row).getByTestId("overlord-ledger-label-B")).toBeDisabled();
    expect(
      within(row).getByTestId("overlord-ledger-hidden-finish")
    ).toHaveTextContent(
      "A and B are disabled: this chain's history is truncated, and its finish may be older than the 50 rows coord serves, so a class A or B here could read as a verdict on a finish the page cannot see. To record a false finish, use the by-id label form with label kind false_finish and class A or B: it records an operator_page label, which the calibration window counts. /next-move --label records an agent label, which the window does not count."
    );
    expect(
      within(row).getByTestId("overlord-ledger-hidden-finish-form")
    ).toHaveAttribute(
      "href",
      `/admin/coord/overlord/label?intervention_id=${cut.intervention_id}`
    );
    expect(within(row).getByTestId("overlord-ledger-label-A")).toHaveAttribute(
      "title",
      "Disabled: this chain's history is truncated, and its finish may be older than the 50 rows coord serves, so a class A or B here could read as a verdict on a finish the page cannot see. Label it on the by-id form instead."
    );
    const e = within(row).getByTestId("overlord-ledger-label-E");
    expect(e).toBeEnabled();
    await user.click(e);
    await waitFor(() =>
      expect(postLabel).toHaveBeenCalledWith({
        intervention_id: cut.intervention_id,
        session_id: SESSION,
        label_kind: "class",
        operator_label: "E",
      })
    );
  });

  it("keeps A and B on a truncated chain whose newest row is not class E, in the ledger and the escalation queue", async () => {
    const user = userEvent.setup();
    // An escalation whose older rows coord did not serve: whatever they hold,
    // A and B grade this escalation, never a finish.
    const longEscalation = escalationRow(citation, {
      intervention_id: iid("e3000000"),
      observed_at: "2026-11-26T10:00:00Z",
    });
    chains.push([longEscalation]);
    partial = new Set([longEscalation.intervention_id]);
    postLabel.mockResolvedValue({ id: "77777777-0000-4000-8000-000000000001" });
    render(<CoordOverlordLedgerPage />);

    const ledgerRow = rowFor(
      await screen.findAllByTestId("overlord-ledger-row"),
      "e3000000"
    );
    await expand(user, ledgerRow);
    expect(
      within(ledgerRow).getByTestId("overlord-ledger-label-A")
    ).toBeEnabled();
    expect(
      within(ledgerRow).getByTestId("overlord-ledger-label-B")
    ).toBeEnabled();
    expect(
      within(ledgerRow).queryByTestId("overlord-ledger-hidden-finish")
    ).toBeNull();

    const queued = rowFor(
      screen.getAllByTestId("overlord-escalation-row"),
      "e3000000"
    );
    await expand(user, queued);
    expect(
      within(queued).getByRole("button", { name: "Reserved, correctly" })
    ).toBeEnabled();
    expect(
      within(queued).queryByTestId("overlord-escalation-hidden-finish")
    ).toBeNull();
    const couldHave = within(queued).getByRole("button", {
      name: "The agent could have done it",
    });
    expect(couldHave).toBeEnabled();
    await user.click(couldHave);
    await waitFor(() =>
      expect(postLabel).toHaveBeenCalledWith({
        intervention_id: longEscalation.intervention_id,
        session_id: SESSION,
        label_kind: "class",
        operator_label: "A",
      })
    );
  });

  it("shows a label note only on the row that wrote it, never on a later label that inherited it", async () => {
    const user = userEvent.setup();
    const notedFinish = wireRow({
      intervention_id: iid("f8000000"),
      observed_at: "2026-11-24T08:00:00Z",
    });
    const noted = falseFinishRow(notedFinish, "owed a PR");
    const right = labelRow(noted, "E");
    // Written without a note: its evidence still carries the earlier one.
    chains.push([
      notedFinish,
      noted,
      right,
      falseFinishRow(right, undefined, {}, "B"),
    ]);
    render(<CoordOverlordLedgerPage />);
    const row = rowFor(
      await screen.findAllByTestId("overlord-ledger-row"),
      "f8000000"
    );
    await expand(user, row);
    const lines = within(
      within(row).getByTestId("overlord-chain-history")
    ).getAllByRole("listitem");
    expect(lines).toHaveLength(4);
    expect(lines[1]).toHaveTextContent('note "owed a PR"');
    expect(lines[3]).toHaveTextContent("labelled false finish (B)");
    expect(lines[3]).not.toHaveTextContent("note");
    // The current false finish (B) wrote no note, so none is shown as its own.
    expect(within(row).getAllByText(/owed a PR/)).toHaveLength(1);
    expect(within(row).getByText(/Labelled a false finish/)).toHaveTextContent(
      "Labelled a false finish: it still owed work."
    );
  });

  it("keeps a false finish's note after /overlord-audit appends a row that inherits the label", async () => {
    const user = userEvent.setup();
    const auditedFinish = wireRow({
      intervention_id: iid("f9000000"),
      observed_at: "2026-11-24T09:00:00Z",
    });
    const noted = falseFinishRow(auditedFinish, "owed a PR", {}, "A");
    // The audit row keeps class E, so coord serves the false-finish label on
    // it, and its evidence is the finish's plus `audit`: no label_note.
    const audit = successor(noted, {
      verb: "leave",
      evidence: { executed: true, audit: { verdict: "owed" } },
    });
    chains.push([auditedFinish, noted, audit]);
    render(<CoordOverlordLedgerPage />);
    const row = rowFor(
      await screen.findAllByTestId("overlord-ledger-row"),
      "f9000000"
    );
    await expand(user, row);
    expect(within(row).getByText(/Labelled a false finish/)).toHaveTextContent(
      "Labelled a false finish: it still owed work (owed a PR)."
    );
    // The labelled-false-finishes panel opens collapsed.
    const panel = screen.getByTestId("overlord-false-finishes");
    await user.click(
      within(panel).getByRole("button", { name: /Labelled false finishes/ })
    );
    const items = within(panel).getAllByTestId("overlord-false-finish-item");
    const item = items.find((i) => i.textContent?.includes("f9000000"));
    expect(item).toBeDefined();
    expect(item).toHaveTextContent("still owed: owed a PR");
  });

  it("labels a ledger row: a class on an escalation, a false finish naming B on a finish", async () => {
    const user = userEvent.setup();
    postLabel.mockResolvedValue({ id: "44444444-0000-4000-8000-000000000001" });
    render(<CoordOverlordLedgerPage />);
    const rows = await screen.findAllByTestId("overlord-ledger-row");

    const escalation = rowFor(rows, "e1000000");
    await expand(user, escalation);
    const before = listInterventions.mock.calls.length;
    await user.click(within(escalation).getByTestId("overlord-ledger-label-B"));
    await waitFor(() =>
      expect(postLabel).toHaveBeenLastCalledWith({
        intervention_id: openEscalation.intervention_id,
        session_id: SESSION,
        label_kind: "class",
        operator_label: "B",
      })
    );
    await waitFor(() =>
      expect(listInterventions.mock.calls.length).toBeGreaterThan(before)
    );
    await waitFor(() =>
      expect(screen.getByTestId("overlord-ledger-outcome")).toHaveTextContent(
        "Recorded class B"
      )
    );

    const finish = rowFor(
      screen.getAllByTestId("overlord-ledger-row"),
      "f1000000"
    );
    await expand(user, finish);
    const button = within(finish).getByTestId("overlord-ledger-label-B");
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    await waitFor(() =>
      expect(postLabel).toHaveBeenLastCalledWith({
        intervention_id: openFinish.intervention_id,
        session_id: SESSION,
        label_kind: "false_finish",
        operator_label: "B",
      })
    );
    await waitFor(() =>
      expect(screen.getByTestId("overlord-ledger-outcome")).toHaveTextContent(
        "Recorded a false finish (class B)"
      )
    );
  });

  it("re-reads the ledger on screen after a label write, when the operator re-filtered while its POST was in flight", async () => {
    const user = userEvent.setup();
    let answerPost: (value: unknown) => void = () => undefined;
    postLabel.mockImplementation(
      () =>
        new Promise((resolve) => {
          answerPost = resolve;
        })
    );
    render(<CoordOverlordLedgerPage />);
    // Every label button is disabled from the POST until its re-read lands.
    await expand(
      user,
      rowFor(await screen.findAllByTestId("overlord-finish-row"), "f1000000")
    );
    const finishButton = () =>
      within(
        rowFor(screen.getAllByTestId("overlord-finish-row"), "f1000000")
      ).getByTestId("overlord-finish-label-A");
    const ledger = screen.getByTestId("overlord-ledger-list");
    const escalation = rowFor(
      await within(ledger).findAllByTestId("overlord-ledger-row"),
      "e1000000"
    );
    await expand(user, escalation);
    await user.click(within(escalation).getByTestId("overlord-ledger-label-B"));
    await waitFor(() => expect(postLabel).toHaveBeenCalledTimes(1));
    expect(finishButton()).toBeDisabled();

    // The POST is still in flight: the operator narrows the ledger to class A.
    await user.click(
      within(ledger).getByTestId("overlord-ledger-filter-class-A")
    );
    await waitFor(() =>
      expect(
        within(ledger).getByTestId("overlord-ledger-range")
      ).toHaveTextContent("1–2 of 2")
    );

    answerPost({ id: "88888888-0000-4000-8000-000000000001" });
    // The write and the re-read after it are done...
    await waitFor(() => expect(finishButton()).toBeEnabled());
    // ...and the re-read read the query on screen, not the one the write
    // began under, so the class-A rows stay.
    const pageReads = listInterventions.mock.calls
      .map((c) => c[0] as OverlordInterventionsQuery)
      .filter((q) => !isSetRead(q));
    expect(pageReads.at(-1)).toEqual({ stop_class: "A", limit: 50, offset: 0 });
    expect(
      within(ledger).getByTestId("overlord-ledger-range")
    ).toHaveTextContent("1–2 of 2");
    const shown = within(ledger).getAllByTestId("overlord-ledger-row");
    expect(shown).toHaveLength(2);
    expect(rowFor(shown, "f4000000")).toBeInTheDocument();
  });

  it("lists a finish whose chain was labelled before it finished: that label graded an earlier judgment", async () => {
    // Judged `leave` A and labelled A, then finished: the finish changes the
    // class, so coord carries no label onto it.
    const leave = wireRow({
      intervention_id: iid("f6000000"),
      verb: "leave",
      stop_class: "A",
      executed: null,
      evidence: {},
      observed_at: "2026-11-25T08:00:00Z",
    });
    const labelled = labelRow(leave, "A");
    const finished = rejudgmentRow(labelled, {
      stop_class: "E",
      verb: "finish+close",
      executed: true,
      evidence: { executed: true },
      observed_at: "2026-11-25T12:00:00Z",
    });
    chains = [[leave, labelled, finished]];
    render(<CoordOverlordLedgerPage />);
    const rows = await screen.findAllByTestId("overlord-finish-row");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent("f6000000");
    // The badge names the check that listed it: the chain's first row does
    // carry a label, so "no label on any row" would be false.
    const [first] = rows;
    if (!first) throw new Error("no finish row");
    expect(
      within(first).getByTestId("overlord-finish-row-no-verdict")
    ).toHaveAttribute(
      "title",
      "No label and no passed T+24 h re-check on the chain's newest executed finish or a later row"
    );
    expect(
      screen.getByTestId("coord-overlord-ledger-health")
    ).toHaveTextContent("1 executed finish awaits your verdict");
  });

  it("does not show a truncated chain's oldest note as written there", async () => {
    const user = userEvent.setup();
    const cutFinish = wireRow({
      intervention_id: iid("f9100000"),
      observed_at: "2026-11-24T10:00:00Z",
    });
    // coord served only the newest row; the false finish that wrote the note
    // is older than the rows it serves.
    const carried = successor(falseFinishRow(cutFinish, "owed a PR", {}, "A"));
    chains.push([carried]);
    partial = new Set([carried.intervention_id]);
    render(<CoordOverlordLedgerPage />);
    const row = rowFor(
      await screen.findAllByTestId("overlord-ledger-row"),
      "f9100000"
    );
    await expand(user, row);
    const history = within(row).getByTestId("overlord-chain-history");
    expect(history).toHaveTextContent(
      'note "owed a PR" (written here or on an older row not shown)'
    );
    // Shown once, attributed to no row: never also as this row's own note.
    expect(history.textContent?.match(/note "owed a PR"/g)).toHaveLength(1);
    expect(within(row).getByText(/Labelled a false finish/)).toHaveTextContent(
      "Labelled a false finish: it still owed work."
    );
  });

  it("counts the labelled false finishes exactly on a whole read, and as a floor on an incomplete one", async () => {
    setChain([openFinish, falseFinishRow(openFinish, "owed a PR", {}, "A")]);
    const { unmount } = render(<CoordOverlordLedgerPage />);
    expect(
      await screen.findByTestId("overlord-false-finishes-count")
    ).toHaveTextContent(/^1$/);
    unmount();
    partial = new Set([rightFinish.intervention_id]);
    render(<CoordOverlordLedgerPage />);
    expect(
      await screen.findByTestId("overlord-false-finishes-count")
    ).toHaveTextContent(/^≥1$/);
  });

  it("says an incomplete read found no escalation only among the chains it read", async () => {
    chains = [[openFinish], [rightFinish, labelRow(rightFinish, "E")]];
    const { unmount } = render(<CoordOverlordLedgerPage />);
    expect(
      await screen.findByTestId("overlord-escalations-empty")
    ).toHaveTextContent(/^The overlord has no escalation on record\.$/);
    unmount();
    partial = new Set([rightFinish.intervention_id]);
    render(<CoordOverlordLedgerPage />);
    expect(
      await screen.findByTestId("overlord-escalations-empty")
    ).toHaveTextContent(
      "The overlord has no escalation on record among those read."
    );
  });

  it("states a truncated chain's length as a floor when coord does not say it", async () => {
    const user = userEvent.setup();
    const longEscalation = escalationRow(citation, {
      intervention_id: iid("e4000000"),
      observed_at: "2026-11-26T10:00:00Z",
    });
    chains.push([longEscalation]);
    partial = new Set([longEscalation.intervention_id]);
    lengthless = new Set([longEscalation.intervention_id]);
    render(<CoordOverlordLedgerPage />);
    const row = rowFor(
      await screen.findAllByTestId("overlord-ledger-row"),
      "e4000000"
    );
    expect(
      within(row).getByTestId("overlord-ledger-row-label")
    ).toHaveTextContent("unlabelled · 1+");
    await expand(user, row);
    expect(within(row).getByTestId("overlord-chain-length")).toHaveTextContent(
      "A chain of at least 1 row; its older rows are not shown, and coord did not say how many there are."
    );
  });
});
