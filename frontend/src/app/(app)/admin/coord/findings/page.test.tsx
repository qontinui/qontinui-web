/**
 * Component test for /admin/coord/findings.
 *
 * Plans `2026-09-15-the-console-names-a-finding-it-cannot-open` and
 * `2026-09-26-findings-console-reads-one-page-as-the-corpus`. Pinned here:
 *
 *  - the page opens on what was found: progress reports are left out, counted,
 *    and one press away; a sort the page does not know is never left out;
 *  - the search looks at the loaded findings by words AND asks coord for
 *    everything filed under exactly that name, and says how far each went;
 *  - what was written for the operator has its own read and stands first;
 *  - `?id=<uuid>` opens the linked finding (and does not scroll), by its OWN
 *    request, so the link survives a choice that leaves the row out and a
 *    keep-until date that has passed;
 *  - "expired" and "not found" are distinct, and the FIRST render says
 *    "looking", never "no such finding";
 *  - a malformed `?id=` is never sent, and a by-id answer is accepted only for
 *    the id asked for;
 *  - the walk to older pages never mixes two lists.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const httpGet = vi.fn();
/** The "Written for you" read, apart, so a test's rows do not fill it too. */
const forYouGet = vi.fn();
vi.mock("@/services/service-factory", () => ({
  // The page reads through `lib/api/operations/coordFindings.ts`, which calls
  // `httpClient.fetch`; route it through the same per-URL stub. A rejection
  // passes through exactly as `get`'s did.
  httpClient: {
    fetch: async (url: string) =>
      new Response(
        JSON.stringify(
          (await (url.includes("topic=operator-notify")
            ? forYouGet(url)
            : httpGet(url))) ?? null
        )
      ),
  },
}));

/** What the router says the address is; `null` outside one. */
let routed: URLSearchParams | null = null;
vi.mock("next/navigation", () => ({ useSearchParams: () => routed }));

import { dossierHref } from "../dossiers/_lib/dossierDeepLink";
import CoordFindingsPage from "./page";

/**
 * The empty state wraps "findings" in a `GlossaryTerm`, so its sentence spans
 * elements and a plain text matcher would find nothing — which would make the
 * `toBeNull()` assertions below pass vacuously. Match the paragraph's whole
 * text instead.
 */
function emptyStateText(re: RegExp) {
  return (_: string, el: Element | null) =>
    el?.tagName === "P" && re.test(el.textContent ?? "");
}

const ID_A = "fec41291-67ed-4cf8-b331-888ad1126b45";
const ID_B = "0f4d1a2b-6c8e-4f10-9a33-2b7c5d8e1f90";

/** Far enough ahead to be inside an ordinary retention window. */
const SOON = new Date(Date.now() + 9 * 86_400_000).toISOString();
/** Already lapsed. */
const LAPSED = new Date(Date.now() - 9 * 86_400_000).toISOString();
/** A dossier head's hundred-year TTL. */
const CENTURY = new Date(Date.now() + 100 * 365 * 86_400_000).toISOString();

function finding(over: Record<string, unknown> = {}) {
  const title = "A created document sends no notice";
  return {
    finding_id: ID_A,
    // Rows with one title are one row: another finding has another title.
    title: over.finding_id ? `${title} (${over.finding_id})` : title,
    body: "The console printed the uuid and nothing could open it.",
    kind: "observation",
    topic: "prompt-documents",
    scope: "tenant",
    resource_keys: ["repo:qontinui-web"],
    artifact_refs: null,
    author_session: "session:9f1e",
    created_at: new Date(Date.now() - 3 * 86_400_000).toISOString(),
    expires_at: SOON,
    triaged_at: null,
    triaged_by: null,
    supersedes: null,
    tenant_id: null,
    ...over,
  };
}

function page(
  rows: Record<string, unknown>[],
  over: Record<string, unknown> = {}
) {
  return {
    available: true,
    count: rows.length,
    findings: rows,
    // coord's shapes: a COUNT of applied resource keys, and the triage
    // filter's wire spelling ("any" | "false" | "true").
    finding_id_applied: null,
    kind_applied: null,
    limit: 50,
    resource_keys_applied: 0,
    resource_keys_truncated: false,
    triaged_applied: "any",
    ...over,
  };
}

/** Every URL the page read, in order. */
function urls(): string[] {
  return httpGet.mock.calls.map((c) => String(c[0]));
}

/** The MOST RECENT list read — the filters test asserts about the newest one. */
function listUrl(): string {
  return [...urls()].reverse().find((u) => !u.includes("finding_id=")) ?? "";
}

async function chooseView(label: string) {
  await userEvent.click(screen.getByTestId("coord-findings-view"));
  await userEvent.click(await screen.findByRole("option", { name: label }));
}

describe("CoordFindingsPage", () => {
  beforeEach(() => {
    httpGet.mockReset();
    forYouGet.mockReset();
    forYouGet.mockResolvedValue(page([]));
    window.localStorage.clear();
    routed = null;
    window.history.replaceState({}, "", "/");
  });

  it("renders a row per finding, with the title and no uuid in the default view", async () => {
    httpGet.mockResolvedValue(
      page([finding(), finding({ finding_id: ID_B, title: "Second" })])
    );
    render(<CoordFindingsPage />);

    expect(await screen.findAllByTestId("coord-finding-row")).toHaveLength(2);
    expect(
      screen.getByText("A created document sends no notice")
    ).toBeInTheDocument();
    // R8: the raw id lives in the expanded detail, not on the row.
    expect(screen.queryByTestId(`coord-finding-id-${ID_A}`)).toBeNull();
  });

  it("sends only the six accepted keys, and only the ones set", async () => {
    httpGet.mockResolvedValue(page([]));
    render(<CoordFindingsPage />);
    await waitFor(() => expect(httpGet).toHaveBeenCalled());

    const query = new URLSearchParams(listUrl().split("?")[1] ?? "");
    expect([...query.keys()]).toEqual(["limit"]);

    await userEvent.type(screen.getByTestId("coord-findings-search"), "coord");
    await waitFor(() => expect(listUrl()).toMatch(/topic=coord/));
    const after = new URLSearchParams(listUrl().split("?")[1] ?? "");
    for (const key of after.keys()) {
      expect([
        "finding_id",
        "resource_keys",
        "topic",
        "kind",
        "limit",
        "triaged",
      ]).toContain(key);
    }
  });

  it("sends triaged=false for the steward's unread ones, and says what that means", async () => {
    httpGet.mockResolvedValue(page([finding()]));
    render(<CoordFindingsPage />);
    await waitFor(() => expect(httpGet).toHaveBeenCalled());

    expect(screen.queryByTestId("coord-findings-triage-caveat")).toBeNull();

    await chooseView("Not yet read by the steward");

    await waitFor(() => expect(listUrl()).toMatch(/triaged=false/));
    const caveat = await screen.findByTestId("coord-findings-triage-caveat");
    expect(caveat).toHaveTextContent(/dossiers/i);
    expect(caveat).toHaveTextContent(/other tenants/i);
  });

  it("says nothing about keeping on a live row, and the date once opened", async () => {
    httpGet.mockResolvedValue(
      page([finding({ kind: "dossier", expires_at: CENTURY })])
    );
    render(<CoordFindingsPage />);

    const row = await screen.findByTestId("coord-finding-row");
    // The same words on every row say nothing.
    expect(row.querySelector("[data-status-kind]")).toBeNull();
    await userEvent.click(within(row).getByRole("button"));
    const kept = screen.getByTestId(`coord-finding-retention-${ID_A}`);
    // A dossier's hundred years are never a countdown.
    expect(kept).toHaveTextContent(/without an end date/i);
    expect(kept).not.toHaveTextContent(/kept until/i);
  });

  it("states expiry as a fact on an expired row rather than hiding it", async () => {
    httpGet.mockResolvedValue(page([finding({ expires_at: LAPSED })]));
    render(<CoordFindingsPage />);

    const row = await screen.findByTestId("coord-finding-row");
    const badge = row.querySelector("[data-status-kind]");
    expect(badge).toHaveAttribute("data-status-kind", "expired");
    expect(badge).toHaveTextContent(/expired/i);
  });

  describe("what the page opens on", () => {
    const progress = finding({
      finding_id: ID_B,
      kind: "status",
      title: "Lane auto-4 re-armed a seventh time",
    });

    it("leaves progress reports out, counts them, and shows them on a press", async () => {
      httpGet.mockResolvedValue(
        page([finding({ kind: "gotcha" }), progress], { limit: 100 })
      );
      render(<CoordFindingsPage />);

      expect(await screen.findAllByTestId("coord-finding-row")).toHaveLength(1);
      expect(screen.getByTestId("coord-findings-health")).toHaveTextContent(
        /^1 finding, all that are kept/
      );
      await userEvent.click(screen.getByTestId("coord-findings-show-progress"));
      expect(await screen.findByText(/re-armed a seventh/)).toBeInTheDocument();
      expect(window.location.search).toBe("?view=all");
    });

    it("never leaves out a sort it does not know", async () => {
      httpGet.mockResolvedValue(
        page([
          finding({ kind: "newly-invented" }),
          finding({ finding_id: ID_B, kind: null }),
        ])
      );
      render(<CoordFindingsPage />);
      expect(await screen.findAllByTestId("coord-finding-row")).toHaveLength(2);
    });

    it("draws 25 rows, then more on a press", async () => {
      httpGet.mockResolvedValue(
        page(
          Array.from({ length: 30 }, (_, i) =>
            finding({
              finding_id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
            })
          ),
          { limit: 100 }
        )
      );
      render(<CoordFindingsPage />);
      expect(await screen.findAllByTestId("coord-finding-row")).toHaveLength(
        25
      );
      const more = screen.getByTestId("coord-findings-show-more");
      expect(more).toHaveTextContent("Show 5 more");
      await userEvent.click(more);
      expect(screen.getAllByTestId("coord-finding-row")).toHaveLength(30);
      expect(screen.queryByTestId("coord-findings-show-more")).toBeNull();
    });

    it("says how many are new since the last visit", async () => {
      const day = 86_400_000;
      window.localStorage.setItem(
        "qontinui.coord-findings.visit",
        JSON.stringify({ previous: null, current: Date.now() - 2 * day })
      );
      httpGet.mockResolvedValue(
        page([
          finding({ created_at: new Date(Date.now() - day).toISOString() }),
          finding({ finding_id: ID_B }),
        ])
      );
      render(<CoordFindingsPage />);
      await waitFor(() =>
        expect(screen.getByTestId("coord-findings-health")).toHaveTextContent(
          /1 new since you last looked, 2 days ago/
        )
      );
    });
  });

  it("makes findings with one title one row, each still to be read", async () => {
    const again = (i: number, hours: number) =>
      finding({
        finding_id: `00000000-0000-4000-8000-00000000000${i}`,
        title: i === 1 ? "Main is red" : "main is red",
        body: `Text number ${i}.`,
        created_at: new Date(Date.now() - hours * 3_600_000).toISOString(),
      });
    httpGet.mockResolvedValue(
      page([again(1, 1), finding(), again(2, 2), again(3, 3)])
    );
    render(<CoordFindingsPage />);
    const rows = await screen.findAllByTestId("coord-finding-row");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("3 times");
    expect(rows[1]).not.toHaveTextContent("times");
    // The line on top counts findings, not rows.
    expect(screen.getByTestId("coord-findings-health")).toHaveTextContent(
      /^4 findings/
    );

    await userEvent.click(within(rows[0]!).getByRole("button"));
    expect(rows[0]).toHaveTextContent("Text number 1.");
    await userEvent.click(
      within(screen.getByTestId("coord-finding-members")).getAllByRole(
        "button"
      )[2]!
    );
    expect(rows[0]).toHaveTextContent("Text number 3.");
    expect(
      within(screen.getByTestId("coord-finding-members")).getAllByRole(
        "button"
      )[2]
    ).toHaveFocus();
  });

  it("keeps the open finding when a newer one with its title arrives", async () => {
    const red = (id: string, hours: number) =>
      finding({
        finding_id: id,
        title: "Main is red",
        body: `Text of ${id}.`,
        created_at: new Date(Date.now() - hours * 3_600_000).toISOString(),
      });
    httpGet.mockResolvedValue(page([red(ID_A, 2)]));
    render(<CoordFindingsPage />);
    const row = await screen.findByTestId("coord-finding-row");
    await userEvent.click(within(row).getByRole("button"));
    expect(row).toHaveTextContent(`Text of ${ID_A}.`);

    httpGet.mockResolvedValue(page([red(ID_B, 1), red(ID_A, 2)]));
    await userEvent.click(screen.getByTestId("coord-findings-refresh"));
    await waitFor(() => expect(row).toHaveTextContent("2 times"));
    expect(row).toHaveTextContent(`Text of ${ID_A}.`);
    // Closing it keeps the same row, and so the focus.
    const button = row.querySelector<HTMLElement>("button[data-console-row]")!;
    button.focus();
    await userEvent.click(button);
    expect(button).toBeInTheDocument();
    expect(button).toHaveFocus();
  });

  it("follows its address while it is open", async () => {
    window.history.replaceState({}, "", "/?q=train&view=all");
    routed = new URLSearchParams(window.location.search);
    httpGet.mockResolvedValue(page([finding()]));
    const { rerender } = render(<CoordFindingsPage />);
    const box = screen.getByTestId("coord-findings-search");
    await waitFor(() => expect(box).toHaveValue("train"));

    // "Findings" pressed in the menu.
    window.history.replaceState({}, "", "/");
    routed = new URLSearchParams();
    rerender(<CoordFindingsPage />);
    await waitFor(() => expect(box).toHaveValue(""));
    expect(screen.getByTestId("coord-findings-view")).toHaveTextContent(
      "What was found"
    );
  });

  describe("written for you", () => {
    const note = (i: number, over: Record<string, unknown> = {}) =>
      finding({
        finding_id: `00000000-0000-4000-9000-${String(i).padStart(12, "0")}`,
        topic: "operator-notify",
        kind: "status",
        title: `Decision ${i}`,
        ...over,
      });

    it("stands first, three of them, with all behind a press", async () => {
      httpGet.mockResolvedValue(page([finding()]));
      forYouGet.mockResolvedValue(page([1, 2, 3, 4].map((i) => note(i))));
      render(<CoordFindingsPage />);

      const group = await screen.findByTestId("coord-findings-for-you");
      expect(within(group).getAllByTestId("coord-finding-row")).toHaveLength(3);
      await userEvent.click(
        within(group).getByTestId("coord-findings-for-you-all")
      );
      expect(screen.queryByTestId("coord-findings-for-you")).toBeNull();
      await waitFor(() =>
        expect(screen.getAllByTestId("coord-finding-row")).toHaveLength(4)
      );
    });

    it("stands after the search and before the list", async () => {
      httpGet.mockResolvedValue(page([finding()]));
      forYouGet.mockResolvedValue(page([note(1)]));
      render(<CoordFindingsPage />);
      const group = await screen.findByTestId("coord-findings-for-you");
      const own = await screen.findByText("A created document sends no notice");
      const follows = (a: Element, b: Element) =>
        (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
      expect(follows(screen.getByTestId("coord-findings-search"), group)).toBe(
        true
      );
      expect(follows(group, own)).toBe(true);
    });

    it("shows a finding once when the list holds it too", async () => {
      const both = note(1, { kind: "investigation" });
      httpGet.mockResolvedValue(page([both, finding()]));
      forYouGet.mockResolvedValue(page([both]));
      render(<CoordFindingsPage />);
      await screen.findByTestId("coord-findings-for-you");
      await waitFor(() =>
        expect(screen.getAllByTestId("coord-finding-row")).toHaveLength(2)
      );
    });

    it("does not repeat the linked finding, nor lose findings when a refresh fails", async () => {
      const linked = note(1);
      window.history.replaceState({}, "", `/?id=${linked.finding_id}`);
      httpGet.mockImplementation((url: string) =>
        Promise.resolve(
          String(url).includes("finding_id=") ? page([linked]) : page([])
        )
      );
      forYouGet.mockResolvedValueOnce(page([linked, note(2)]));
      render(<CoordFindingsPage />);
      await screen.findByText("Decision 2");
      await waitFor(() =>
        expect(screen.getAllByTestId("coord-finding-row")).toHaveLength(2)
      );
      expect(
        screen.getByTestId("coord-findings-for-you-count")
      ).toHaveTextContent("2 written for you");

      forYouGet.mockRejectedValue(new Error("GET … failed: 500 - boom"));
      await userEvent.click(screen.getByTestId("coord-findings-refresh"));
      expect(
        await screen.findByTestId("coord-findings-for-you-unknown")
      ).toHaveTextContent(/earlier read/i);
      expect(screen.getByText("Decision 2")).toBeInTheDocument();
    });

    it("says where the only one is when the link opened it", async () => {
      const linked = note(1);
      window.history.replaceState({}, "", `/?id=${linked.finding_id}`);
      httpGet.mockImplementation((url: string) =>
        Promise.resolve(
          String(url).includes("finding_id=") ? page([linked]) : page([])
        )
      );
      forYouGet.mockResolvedValue(page([linked]));
      render(<CoordFindingsPage />);
      await waitFor(() =>
        expect(screen.getByTestId("coord-findings-for-you")).toHaveTextContent(
          "the new one stands above"
        )
      );
    });

    it("folds to one line when none is new", async () => {
      window.localStorage.setItem(
        "qontinui.coord-findings.visit",
        JSON.stringify({ previous: null, current: Date.now() - 3_600_000 })
      );
      httpGet.mockResolvedValue(page([]));
      forYouGet.mockResolvedValue(page([note(1)]));
      render(<CoordFindingsPage />);
      const group = await screen.findByTestId("coord-findings-for-you");
      await waitFor(() =>
        expect(group).toHaveTextContent(/none new since you last looked/i)
      );
      expect(within(group).queryByTestId("coord-finding-row")).toBeNull();
      expect(
        within(group).getByTestId("coord-findings-for-you-all")
      ).toHaveTextContent("See all 1");
    });

    it("says so when they could not be read, and nothing when there are none", async () => {
      httpGet.mockResolvedValue(page([finding()]));
      const { unmount } = render(<CoordFindingsPage />);
      await screen.findByTestId("coord-finding-row");
      expect(screen.queryByTestId("coord-findings-for-you")).toBeNull();
      expect(screen.queryByTestId("coord-findings-for-you-unknown")).toBeNull();
      unmount();

      forYouGet.mockRejectedValue(new Error("GET … failed: 500 - boom"));
      render(<CoordFindingsPage />);
      expect(
        await screen.findByTestId("coord-findings-for-you-unknown")
      ).toHaveTextContent(/could not be read/i);
      const strip = screen.getByTestId("coord-findings-health");
      expect(strip).toHaveAttribute("data-health-level", "amber");
      expect(strip).toHaveTextContent(
        "What was written for you could not be read."
      );
    });
  });

  describe("the search", () => {
    const old = finding({
      finding_id: ID_B,
      title: "An old one under the name",
      created_at: new Date(Date.now() - 6 * 86_400_000).toISOString(),
    });

    it("looks at the loaded ones by words and asks for the exact name", async () => {
      httpGet.mockImplementation((url: string) =>
        Promise.resolve(
          String(url).includes("resource_keys=")
            ? page([old], { bound_kind: "complete", truncated: false })
            : page([
                finding({ title: "Lanes wait", topic: "plan-lanes" }),
                finding({
                  finding_id: "00000000-0000-4000-8000-000000000009",
                  title: "Unrelated",
                  body: "",
                }),
              ])
        )
      );
      render(<CoordFindingsPage />);
      await screen.findByText("Unrelated");
      await userEvent.type(
        screen.getByTestId("coord-findings-search"),
        "plan lanes"
      );

      expect(
        await screen.findByText("An old one under the name")
      ).toBeInTheDocument();
      expect(screen.getByText("Lanes wait")).toBeInTheDocument();
      expect(screen.queryByText("Unrelated")).toBeNull();
      const asked = new URLSearchParams(listUrl().split("?")[1] ?? "");
      expect(asked.get("topic")).toBe("plan-lanes");
      expect(window.location.search).toBe("?q=plan+lanes");
      expect(screen.getByTestId("coord-findings-health")).toHaveTextContent(
        /2 findings found for “plan lanes”/
      );
    });

    it.each([
      ["says so when older ones came with the name", "investigation", true],
      ["not when all it brought is left out", "status", false],
    ])("%s", async (_, kind, said) => {
      httpGet.mockImplementation((url: string) =>
        Promise.resolve(
          String(url).includes("resource_keys=")
            ? page([{ ...old, kind }], {
                bound_kind: "complete",
                truncated: false,
              })
            : page([finding({ title: "Lanes wait", topic: "plan-lanes" })], {
                bound_kind: "at_least",
                truncated: true,
                next_cursor: "c1",
              })
        )
      );
      window.history.replaceState({}, "", "/?q=plan+lanes");
      render(<CoordFindingsPage />);
      const strip = screen.getByTestId("coord-findings-health");
      await waitFor(() =>
        expect(strip).toHaveTextContent(
          `${said ? "2 findings" : "1 finding"} found for`
        )
      );
      await waitFor(() => expect(strip).not.toHaveTextContent("Still looking"));
      expect(strip.textContent?.includes("Also older ones")).toBe(said);
    });

    it("does not call an empty search over part of the store an all-clear", async () => {
      httpGet.mockImplementation((url: string) =>
        Promise.resolve(
          String(url).includes("resource_keys=")
            ? page([])
            : page([finding()], {
                truncated: true,
                bound_kind: "at_least",
                next_cursor: "c1",
              })
        )
      );
      render(<CoordFindingsPage />);
      await screen.findByTestId("coord-finding-row");
      await userEvent.type(
        screen.getByTestId("coord-findings-search"),
        "zebra"
      );
      const empty = await screen.findByTestId("coord-findings-empty");
      expect(empty).toHaveTextContent(/among the ones loaded so far/i);
      const strip = screen.getByTestId("coord-findings-health");
      expect(strip).toHaveAttribute("data-health-level", "amber");
      expect(strip).toHaveTextContent(/searched back 3 days/i);
      expect(screen.getByTestId("coord-findings-load-older")).toHaveTextContent(
        "Search further back"
      );
    });

    it("counts the progress reports that match, and searches back five pages a press", async () => {
      const cursors: string[] = [];
      httpGet.mockImplementation((url: string) => {
        const q = new URLSearchParams(String(url).split("?")[1] ?? "");
        if (q.has("resource_keys")) return Promise.resolve(page([]));
        const at = Number(q.get("cursor") ?? 0);
        if (q.has("cursor")) cursors.push(q.get("cursor") as string);
        return Promise.resolve(
          page(
            [
              finding({
                finding_id: `00000000-0000-4000-8000-${String(at).padStart(12, "0")}`,
                kind: "status",
                title: `Zebra ${at}`,
              }),
            ],
            {
              truncated: true,
              bound_kind: "at_least",
              next_cursor: String(at + 1),
            }
          )
        );
      });
      render(<CoordFindingsPage />);
      await screen.findByTestId("coord-findings-empty");
      await userEvent.type(
        screen.getByTestId("coord-findings-search"),
        "zebra"
      );
      await waitFor(() =>
        expect(
          screen.getByTestId("coord-findings-show-progress")
        ).toHaveTextContent("show 1 progress report too")
      );
      await userEvent.click(
        await screen.findByRole("button", { name: "Search further back" })
      );
      await waitFor(() =>
        expect(
          screen.getByTestId("coord-findings-show-progress")
        ).toHaveTextContent("show 6 progress reports too")
      );
      expect(cursors).toEqual(["1", "2", "3", "4", "5"]);
    });

    it("opens a pasted finding id", async () => {
      httpGet.mockImplementation((url: string) =>
        Promise.resolve(
          String(url).includes("finding_id=") ? page([finding()]) : page([])
        )
      );
      render(<CoordFindingsPage />);
      await waitFor(() => expect(httpGet).toHaveBeenCalled());
      await userEvent.click(screen.getByTestId("coord-findings-search"));
      await userEvent.paste(ID_A);
      expect(
        await screen.findByTestId(`coord-finding-detail-${ID_A}`)
      ).toBeInTheDocument();
      expect(window.location.search).toBe(`?id=${ID_A}`);
      expect(screen.getByTestId("coord-findings-search")).toHaveValue("");

      await userEvent.click(screen.getByTestId("coord-findings-linked-close"));
      expect(screen.queryByTestId("coord-findings-linked")).toBeNull();
      expect(window.location.search).toBe("");
      expect(screen.queryByTestId("coord-finding-row")).toBeNull();
    });

    it("keeps the search and the choice from the address", async () => {
      window.history.replaceState({}, "", "/?q=console&view=gotcha");
      httpGet.mockResolvedValue(page([finding({ kind: "gotcha" })]));
      render(<CoordFindingsPage />);
      await screen.findByTestId("coord-finding-row");
      expect(screen.getByTestId("coord-findings-search")).toHaveValue(
        "console"
      );
      expect(urls().every((u) => u.includes("kind=gotcha"))).toBe(true);
    });

    it("says when the exact-name read failed", async () => {
      httpGet.mockImplementation((url: string) =>
        String(url).includes("resource_keys=")
          ? Promise.reject(new Error("GET … failed: 504 - late"))
          : Promise.resolve(
              page([finding()], {
                truncated: true,
                bound_kind: "at_least",
                next_cursor: "c1",
              })
            )
      );
      render(<CoordFindingsPage />);
      await screen.findByTestId("coord-finding-row");
      await userEvent.type(
        screen.getByTestId("coord-findings-search"),
        "console"
      );
      await waitFor(() =>
        expect(screen.getByTestId("coord-findings-health")).toHaveTextContent(
          /could not be read/i
        )
      );
    });

    it("searches the subject from an opened finding", async () => {
      httpGet.mockResolvedValue(page([finding()]));
      render(<CoordFindingsPage />);
      await userEvent.click(
        within(await screen.findByTestId("coord-finding-row")).getByRole(
          "button"
        )
      );
      await userEvent.click(
        screen.getByRole("button", { name: "More about prompt-documents" })
      );
      expect(screen.getByTestId("coord-findings-search")).toHaveValue(
        "prompt-documents"
      );
      await waitFor(() => expect(listUrl()).toMatch(/topic=prompt-documents/));
    });
  });

  it("puts the raw ids, the kind and the routed dossier in the expanded detail", async () => {
    httpGet.mockResolvedValue(
      page([
        finding({
          artifact_refs: { dossier_slug: "worktree-siblings" },
          triaged_at: new Date().toISOString(),
          triaged_by: "findings-steward",
        }),
      ])
    );
    render(<CoordFindingsPage />);

    await userEvent.click(
      within(await screen.findByTestId("coord-finding-row")).getByRole("button")
    );

    const detail = await screen.findByTestId(`coord-finding-detail-${ID_A}`);
    expect(
      within(detail).getByTestId(`coord-finding-id-${ID_A}`)
    ).toHaveTextContent(ID_A);
    expect(
      within(detail).getByTestId(`coord-finding-retention-${ID_A}`)
    ).toHaveTextContent(
      /Filed in the worktree-siblings dossier by findings-steward/
    );
    expect(
      within(detail).getByRole("link", { name: "Dossier: worktree siblings" })
    ).toHaveAttribute("href", dossierHref("worktree-siblings"));
  });

  it("keeps the finding's kind enum off the screen and in a data attribute", async () => {
    httpGet.mockResolvedValue(page([finding({ kind: "observation" })]));
    render(<CoordFindingsPage />);

    const row = await screen.findByTestId("coord-finding-row");
    expect(
      row.querySelector('[data-finding-kind="observation"]')
    ).not.toBeNull();
    // The collapsed row says the topic, not the kind.
    expect(row).toHaveTextContent("prompt-documents");
    expect(row).not.toHaveTextContent("observation");
  });

  describe("the ?id= deep link", () => {
    function withLinkedId(id = ID_A) {
      window.history.replaceState({}, "", `/?id=${id}`);
    }

    const originalScrollIntoView = Element.prototype.scrollIntoView;
    afterEach(() => {
      Element.prototype.scrollIntoView = originalScrollIntoView;
    });

    it("reads the finding BY ID, separately from the filtered list", async () => {
      withLinkedId();
      httpGet.mockImplementation((url: string) =>
        Promise.resolve(
          String(url).includes("finding_id=") ? page([finding()]) : page([])
        )
      );
      render(<CoordFindingsPage />);

      await waitFor(() =>
        expect(urls().some((u) => u.includes(`finding_id=${ID_A}`))).toBe(true)
      );
    });

    it("EXPANDS the linked row — it does not scroll", async () => {
      withLinkedId();
      // The list read excludes it (an empty page); the by-id read serves it.
      // That is the case the separate request exists for.
      httpGet.mockImplementation((url: string) =>
        Promise.resolve(
          String(url).includes("finding_id=") ? page([finding()]) : page([])
        )
      );
      const scrollIntoView = vi.fn();
      Element.prototype.scrollIntoView = scrollIntoView;

      render(<CoordFindingsPage />);

      await waitFor(() =>
        expect(
          screen.getByRole("button", { expanded: true })
        ).toBeInTheDocument()
      );
      expect(
        screen.getByTestId(`coord-finding-detail-${ID_A}`)
      ).toBeInTheDocument();
      expect(scrollIntoView).not.toHaveBeenCalled();
      expect(screen.getByTestId("coord-findings-linked")).toHaveTextContent(
        /open below/i
      );
    });

    it("says 'looking', not 'not found', on the first render", async () => {
      withLinkedId();
      // A read that never settles: the first paint is exactly the state the
      // banner's arm order exists to get right.
      httpGet.mockImplementation(() => new Promise(() => {}));
      render(<CoordFindingsPage />);

      const banner = await screen.findByTestId("coord-findings-linked");
      expect(banner).toHaveTextContent(/looking for the linked finding/i);
      expect(banner).not.toHaveTextContent(/another tenant/i);
      expect(banner).not.toHaveTextContent(/no finding/i);
    });

    it("keeps the EXPIRED and NOT-FOUND arms distinct, one boolean apart", async () => {
      // The mutation. Same page, same request, and the only difference is
      // whether coord served a row — an expired row IS found, and reporting it
      // as missing while it sits expanded on screen is the failure this arm
      // was added for.
      withLinkedId();
      httpGet.mockImplementation((url: string) =>
        Promise.resolve(
          String(url).includes("finding_id=")
            ? page([finding({ expires_at: LAPSED })])
            : page([])
        )
      );
      const expiredView = render(<CoordFindingsPage />);
      const expiredLine = (await screen.findByTestId("coord-findings-linked"))
        .textContent;
      expect(expiredLine).toMatch(/open below/i);
      expect(expiredLine).toMatch(/past its keep-until date/i);
      expiredView.unmount();

      httpGet.mockReset();
      httpGet.mockResolvedValue(page([]));
      render(<CoordFindingsPage />);
      await waitFor(() =>
        expect(screen.getByTestId("coord-findings-linked")).toHaveTextContent(
          /another tenant/i
        )
      );
      const missingLine = screen.getByTestId(
        "coord-findings-linked"
      ).textContent;
      expect(missingLine).not.toMatch(/open below/i);
      expect(missingLine).not.toEqual(expiredLine);
    });

    it("blames the read, not the id, when the by-id look-up throws", async () => {
      withLinkedId();
      httpGet.mockImplementation((url: string) =>
        String(url).includes("finding_id=")
          ? Promise.reject(new Error("GET … failed: 500 - boom"))
          : Promise.resolve(page([]))
      );
      render(<CoordFindingsPage />);

      await waitFor(() =>
        expect(screen.getByTestId("coord-findings-linked")).toHaveTextContent(
          /read failed/i
        )
      );
      expect(screen.getByTestId("coord-findings-linked")).not.toHaveTextContent(
        /another tenant/i
      );
    });

    it("never sends a malformed id, and names the LINK as the problem", async () => {
      withLinkedId("not-a-uuid");
      httpGet.mockResolvedValue(page([]));
      render(<CoordFindingsPage />);

      const banner = await screen.findByTestId("coord-findings-linked");
      expect(banner).toHaveTextContent(/not a finding id/i);
      expect(banner).not.toHaveTextContent(/read failed/i);
      await waitFor(() => expect(httpGet).toHaveBeenCalled());
      expect(urls().some((u) => u.includes("finding_id="))).toBe(false);
    });

    it("accepts a by-id answer only for the id it asked for", async () => {
      // A door that IGNORED `finding_id` still answers with a well-formed page.
      // Taking its first row on trust would expand some other finding under a
      // banner saying it is the linked one.
      withLinkedId();
      httpGet.mockResolvedValue(page([finding({ finding_id: ID_B })]));
      render(<CoordFindingsPage />);

      await waitFor(() =>
        expect(screen.getByTestId("coord-findings-linked")).toHaveTextContent(
          /no finding with that id/i
        )
      );
      expect(screen.queryByRole("button", { expanded: true })).toBeNull();
    });

    it("reports the BY-ID read's own degrade, even while the list is still out", async () => {
      withLinkedId();
      httpGet.mockImplementation((url: string) =>
        String(url).includes("finding_id=")
          ? Promise.resolve({
              available: false,
              count: 0,
              findings: [],
              unavailable:
                "coord did not answer the findings store (HTTP 503).",
              unavailable_kind: "unreachable",
            })
          : new Promise(() => {})
      );
      render(<CoordFindingsPage />);

      await waitFor(() =>
        expect(screen.getByTestId("coord-findings-linked")).toHaveTextContent(
          /not answering/i
        )
      );
      expect(screen.getByTestId("coord-findings-linked")).not.toHaveTextContent(
        /another tenant/i
      );
    });

    it("names an unprovisioned store on the BY-ID degrade, not 'not answering'", async () => {
      withLinkedId();
      httpGet.mockImplementation((url: string) =>
        String(url).includes("finding_id=")
          ? Promise.resolve({
              available: false,
              count: 0,
              findings: [],
              unavailable:
                "coord reports its findings store is not provisioned (`available: false`).",
              unavailable_kind: "unprovisioned",
            })
          : new Promise(() => {})
      );
      render(<CoordFindingsPage />);

      await waitFor(() =>
        expect(screen.getByTestId("coord-findings-linked")).toHaveTextContent(
          /not provisioned/i
        )
      );
      expect(screen.getByTestId("coord-findings-linked")).not.toHaveTextContent(
        /not answering/i
      );
    });

    it("names the LIST degrade's kind while the by-id read is still out", async () => {
      withLinkedId();
      httpGet.mockImplementation((url: string) =>
        String(url).includes("finding_id=")
          ? new Promise(() => {})
          : Promise.resolve({
              available: false,
              count: 0,
              findings: [],
              unavailable:
                "coord reports its findings store is not provisioned (`available: false`).",
              unavailable_kind: "unprovisioned",
            })
      );
      render(<CoordFindingsPage />);

      await screen.findByTestId("coord-findings-unavailable");
      await waitFor(() =>
        expect(screen.getByTestId("coord-findings-linked")).toHaveTextContent(
          /not provisioned/i
        )
      );
    });

    it("lets the BY-ID degrade's kind outrank the list's once it answers", async () => {
      withLinkedId();
      httpGet.mockImplementation((url: string) =>
        Promise.resolve(
          String(url).includes("finding_id=")
            ? {
                available: false,
                count: 0,
                findings: [],
                unavailable: "coord's findings reader is not answering.",
                unavailable_kind: "not_deployed",
              }
            : {
                available: false,
                count: 0,
                findings: [],
                unavailable:
                  "coord reports its findings store is not provisioned (`available: false`).",
                unavailable_kind: "unprovisioned",
              }
        )
      );
      render(<CoordFindingsPage />);

      await screen.findByTestId("coord-findings-unavailable");
      await waitFor(() =>
        expect(screen.getByTestId("coord-findings-linked")).toHaveTextContent(
          /not answering/i
        )
      );
      expect(screen.getByTestId("coord-findings-linked")).not.toHaveTextContent(
        /not provisioned/i
      );
    });

    it("styles a BY-ID degrade as severe when it is the only degrade on screen", async () => {
      withLinkedId();
      httpGet.mockImplementation((url: string) =>
        Promise.resolve(
          String(url).includes("finding_id=")
            ? {
                available: false,
                count: 0,
                findings: [],
                unavailable:
                  "coord did not answer the findings store (HTTP 503).",
                unavailable_kind: "unreachable",
              }
            : page([finding({ finding_id: ID_B })])
        )
      );
      render(<CoordFindingsPage />);

      await waitFor(() =>
        expect(screen.getByTestId("coord-findings-linked")).toHaveTextContent(
          /not answering/i
        )
      );
      expect(screen.queryByTestId("coord-findings-unavailable")).toBeNull();
      expect(
        screen.getByTestId("coord-findings-linked").getAttribute("data-severe")
      ).toBe("true");
    });

    it("keeps a not_deployed BY-ID degrade muted — the one benign kind", async () => {
      withLinkedId();
      httpGet.mockImplementation((url: string) =>
        Promise.resolve(
          String(url).includes("finding_id=")
            ? {
                available: false,
                count: 0,
                findings: [],
                unavailable: "coord's findings reader is not answering.",
                unavailable_kind: "not_deployed",
              }
            : page([finding({ finding_id: ID_B })])
        )
      );
      render(<CoordFindingsPage />);

      await waitFor(() =>
        expect(screen.getByTestId("coord-findings-linked")).toHaveTextContent(
          /not answering/i
        )
      );
      expect(
        screen.getByTestId("coord-findings-linked").getAttribute("data-severe")
      ).toBe("false");
    });

    it("follows the LIST degrade's severity while the by-id read is still out", async () => {
      withLinkedId();
      httpGet.mockImplementation((url: string) =>
        String(url).includes("finding_id=")
          ? new Promise(() => {})
          : Promise.resolve({
              available: false,
              count: 0,
              findings: [],
              unavailable: "coord's findings reader is not answering.",
              unavailable_kind: "not_deployed",
            })
      );
      render(<CoordFindingsPage />);

      await screen.findByTestId("coord-findings-unavailable");
      await waitFor(() =>
        expect(screen.getByTestId("coord-findings-linked")).toHaveTextContent(
          /cannot be looked up/i
        )
      );
      expect(
        screen.getByTestId("coord-findings-linked").getAttribute("data-severe")
      ).toBe("false");
    });

    it("never styles a malformed id as a degrade, even under a severe list degrade", async () => {
      withLinkedId("not-a-uuid");
      httpGet.mockResolvedValue({
        available: false,
        count: 0,
        findings: [],
        unavailable: "coord did not answer the findings store (HTTP 503).",
        unavailable_kind: "unreachable",
      });
      render(<CoordFindingsPage />);

      await screen.findByTestId("coord-findings-unavailable");
      const banner = screen.getByTestId("coord-findings-linked");
      expect(banner).toHaveTextContent(/not a finding id/i);
      expect(banner.getAttribute("data-severe")).toBe("false");
    });

    it("does not style an authoritative by-id answer as a degrade, whatever the list did", async () => {
      withLinkedId();
      httpGet.mockImplementation((url: string) =>
        Promise.resolve(
          String(url).includes("finding_id=")
            ? page([])
            : {
                available: false,
                count: 0,
                findings: [],
                unavailable:
                  "coord did not answer the findings store (HTTP 503).",
                unavailable_kind: "unreachable",
              }
        )
      );
      render(<CoordFindingsPage />);

      await screen.findByTestId("coord-findings-unavailable");
      await waitFor(() =>
        expect(
          screen.getByTestId("coord-findings-linked")
        ).not.toHaveTextContent(/cannot be looked up|looking for/i)
      );
      expect(
        screen.getByTestId("coord-findings-linked").getAttribute("data-severe")
      ).toBe("false");
    });

    it("does not call a linked row beyond a FULL page 'outside the filters'", async () => {
      // One page, no paging: 50 newer rows prove nothing about the rows past
      // them, so the linked row may match the filters and simply sit beyond.
      withLinkedId();
      const full = Array.from({ length: 50 }, (_, i) =>
        finding({
          finding_id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
        })
      );
      httpGet.mockImplementation((url: string) =>
        Promise.resolve(
          String(url).includes("finding_id=") ? page([finding()]) : page(full)
        )
      );
      render(<CoordFindingsPage />);

      await waitFor(() =>
        expect(screen.getByTestId("coord-findings-linked")).toHaveTextContent(
          /not among the findings loaded/i
        )
      );
      expect(screen.getByTestId("coord-findings-linked")).not.toHaveTextContent(
        /leaves it out of the list/i
      );
    });

    it("a by-id throw after a by-id degrade names the failure, not the degrade", async () => {
      withLinkedId();
      httpGet.mockImplementation((url: string) =>
        Promise.resolve(
          String(url).includes("finding_id=")
            ? {
                available: false,
                count: 0,
                findings: [],
                unavailable:
                  "coord did not answer the findings store (HTTP 503).",
                unavailable_kind: "unreachable",
              }
            : page([])
        )
      );
      render(<CoordFindingsPage />);
      await waitFor(() =>
        expect(screen.getByTestId("coord-findings-linked")).toHaveTextContent(
          /not answering/i
        )
      );

      httpGet.mockImplementation((url: string) =>
        String(url).includes("finding_id=")
          ? Promise.reject(new Error("GET … failed: 500 - boom"))
          : Promise.resolve(page([]))
      );
      await userEvent.click(
        screen.getByRole("button", { name: /refresh findings/i })
      );

      await waitFor(() =>
        expect(screen.getByTestId("coord-findings-linked")).toHaveTextContent(
          /refresh to retry/i
        )
      );
    });

    it("keeps the linked row expanded across a filter change", async () => {
      withLinkedId();
      httpGet.mockImplementation((url: string) =>
        Promise.resolve(
          String(url).includes("finding_id=") ? page([finding()]) : page([])
        )
      );
      render(<CoordFindingsPage />);
      await waitFor(() =>
        expect(
          screen.getByTestId(`coord-finding-detail-${ID_A}`)
        ).toBeInTheDocument()
      );

      await chooseView("Pitfalls");
      await waitFor(() => expect(listUrl()).toMatch(/kind=gotcha/));

      expect(
        screen.getByTestId(`coord-finding-detail-${ID_A}`)
      ).toBeInTheDocument();
      expect(screen.getByTestId("coord-findings-linked")).toHaveTextContent(
        /open below/i
      );
      // A filter IS set and the page is short: now "outside" is licensed.
      await waitFor(() =>
        expect(screen.getByTestId("coord-findings-linked")).toHaveTextContent(
          /leaves it out of the list/i
        )
      );
    });

    it("with NO filter set, never claims the row is outside the filters", async () => {
      withLinkedId();
      httpGet.mockImplementation((url: string) =>
        Promise.resolve(
          String(url).includes("finding_id=") ? page([finding()]) : page([])
        )
      );
      render(<CoordFindingsPage />);

      await waitFor(() =>
        expect(screen.getByTestId("coord-findings-linked")).toHaveTextContent(
          /not among the findings loaded/i
        )
      );
      expect(screen.getByTestId("coord-findings-linked")).not.toHaveTextContent(
        /leaves it out of the list/i
      );
    });

    it("names expiry for an expired linked row the list leaves out", async () => {
      withLinkedId();
      httpGet.mockImplementation((url: string) =>
        Promise.resolve(
          String(url).includes("finding_id=")
            ? page([finding({ expires_at: LAPSED })])
            : page([])
        )
      );
      render(<CoordFindingsPage />);

      await waitFor(() =>
        expect(screen.getByTestId("coord-findings-linked")).toHaveTextContent(
          /lists leave it out/i
        )
      );
      expect(screen.getByTestId("coord-findings-linked")).not.toHaveTextContent(
        /leaves it out of the list/i
      );
    });

    it("says NOT FOUND when the by-id read answered, even if the list degraded", async () => {
      withLinkedId();
      httpGet.mockImplementation((url: string) =>
        Promise.resolve(
          String(url).includes("finding_id=")
            ? page([])
            : {
                available: false,
                count: 0,
                findings: [],
                unavailable:
                  "coord did not answer the findings store (HTTP 503).",
                unavailable_kind: "unreachable",
              }
        )
      );
      render(<CoordFindingsPage />);

      // The setup this test is about: the LIST degrade is on screen.
      await screen.findByTestId("coord-findings-unavailable");
      await waitFor(() =>
        expect(screen.getByTestId("coord-findings-linked")).toHaveTextContent(
          /no finding with that id/i
        )
      );
      expect(
        screen.getByTestId("coord-findings-unavailable")
      ).toBeInTheDocument();
    });

    it("re-issues the by-id read from the refresh control", async () => {
      withLinkedId();
      httpGet.mockImplementation((url: string) =>
        String(url).includes("finding_id=")
          ? Promise.reject(new Error("GET … failed: 500 - boom"))
          : Promise.resolve(page([]))
      );
      render(<CoordFindingsPage />);
      await waitFor(() =>
        expect(screen.getByTestId("coord-findings-linked")).toHaveTextContent(
          /refresh to retry/i
        )
      );
      const before = urls().filter((u) => u.includes("finding_id=")).length;

      httpGet.mockImplementation((url: string) =>
        Promise.resolve(
          String(url).includes("finding_id=") ? page([finding()]) : page([])
        )
      );
      await userEvent.click(
        screen.getByRole("button", { name: /refresh findings/i })
      );

      await waitFor(() =>
        expect(screen.getByTestId("coord-findings-linked")).toHaveTextContent(
          /open below/i
        )
      );
      expect(urls().filter((u) => u.includes("finding_id=")).length).toBe(
        before + 1
      );
    });
  });

  describe("degraded reads", () => {
    it("says coord is not answering rather than showing an empty store", async () => {
      httpGet.mockResolvedValue({
        available: false,
        count: 0,
        findings: [],
        unavailable:
          "coord has no findings reader yet — its route has not deployed.",
        unavailable_kind: "not_deployed",
      });
      render(<CoordFindingsPage />);

      const banner = await screen.findByTestId("coord-findings-unavailable");
      expect(banner).toHaveTextContent(/has not deployed/i);
      // `not_deployed` is the one benign reading — no amber/severe chrome.
      expect(banner.getAttribute("data-severe")).toBe("false");
      expect(screen.getByTestId("coord-findings-health")).toHaveTextContent(
        /could not be read/i
      );
      // The empty state must not contradict the banner above it.
      expect(
        screen.queryByText(emptyStateText(/no findings (here|match)/i))
      ).toBeNull();
      expect(screen.getByTestId("coord-findings-unknown")).toHaveTextContent(
        /unknown/i
      );
    });

    it("shows an unreachable coord as the severe (amber) case, not the calm one", async () => {
      httpGet.mockResolvedValue({
        available: false,
        count: 0,
        findings: [],
        unavailable: "coord did not answer the findings store (HTTP 503).",
        unavailable_kind: "unreachable",
      });
      render(<CoordFindingsPage />);

      const banner = await screen.findByTestId("coord-findings-unavailable");
      expect(banner.getAttribute("data-severe")).toBe("true");
    });

    it("shows an unprovisioned store as severe — R3's floor for UNKNOWN, never calm", async () => {
      httpGet.mockResolvedValue({
        available: false,
        count: 0,
        findings: [],
        unavailable:
          "coord reports its findings store is not provisioned (`available: false`).",
        unavailable_kind: "unprovisioned",
      });
      render(<CoordFindingsPage />);

      const banner = await screen.findByTestId("coord-findings-unavailable");
      expect(banner.getAttribute("data-severe")).toBe("true");
    });

    it("defaults to severe when an older backend omits unavailable_kind", async () => {
      httpGet.mockResolvedValue({
        available: false,
        count: 0,
        findings: [],
        unavailable: "coord did not answer the findings store (HTTP 500).",
      });
      render(<CoordFindingsPage />);

      const banner = await screen.findByTestId("coord-findings-unavailable");
      expect(banner.getAttribute("data-severe")).toBe("true");
    });

    it("says UNKNOWN, not 'no findings match', after a failed first read", async () => {
      httpGet.mockRejectedValue(new Error("GET … failed: 500 - boom"));
      render(<CoordFindingsPage />);

      expect(
        await screen.findByTestId("coord-findings-unknown")
      ).toHaveTextContent(/unknown, not none/i);
    });

    it("says UNKNOWN, not 'no findings match', when a NEW filter's read fails", async () => {
      // First read lands; the operator types a filter; that read fails. The
      // cleared list must read as unknown for the new query — `loaded` from the
      // previous query must not make it claim "no findings match".
      httpGet.mockResolvedValueOnce(page([finding()]));
      render(<CoordFindingsPage />);
      await screen.findByTestId("coord-finding-row");

      httpGet.mockRejectedValue(new Error("GET … failed: 400 - unknown kind"));
      await chooseView("Pitfalls");

      expect(
        await screen.findByTestId("coord-findings-unknown")
      ).toHaveTextContent(/unknown, not none/i);
      expect(
        screen.queryByText(emptyStateText(/no findings (here|match)/i))
      ).toBeNull();
      expect(screen.getByTestId("coord-findings-health")).toHaveTextContent(
        /could not read the findings/i
      );
    });

    it("does not carry an OLD query's degrade over to a new filter's failure", async () => {
      httpGet.mockResolvedValueOnce({
        available: false,
        count: 0,
        findings: [],
        unavailable: "coord did not answer the findings store (HTTP 503).",
        unavailable_kind: "unreachable",
      });
      render(<CoordFindingsPage />);
      await screen.findByTestId("coord-findings-unavailable");

      httpGet.mockRejectedValue(new Error("GET … failed: 400 - unknown kind"));
      await chooseView("Pitfalls");

      await waitFor(() =>
        expect(screen.getByTestId("coord-findings-health")).toHaveTextContent(
          /could not read the findings/i
        )
      );
      expect(screen.getByTestId("coord-findings-health")).not.toHaveTextContent(
        /HTTP 503/
      );
      expect(screen.queryByTestId("coord-findings-unavailable")).toBeNull();
    });

    it("does not keep an earlier degrade's cause when a REFRESH then throws", async () => {
      httpGet.mockResolvedValueOnce({
        available: false,
        count: 0,
        findings: [],
        unavailable: "coord did not answer the findings store (HTTP 503).",
        unavailable_kind: "unreachable",
      });
      render(<CoordFindingsPage />);
      await screen.findByTestId("coord-findings-unavailable");

      httpGet.mockRejectedValue(new Error("GET … failed: 401 - unauthorized"));
      await userEvent.click(screen.getByTestId("coord-findings-refresh"));

      await waitFor(() =>
        expect(screen.queryByTestId("coord-findings-unavailable")).toBeNull()
      );
      expect(screen.getByTestId("coord-findings-health")).not.toHaveTextContent(
        /HTTP 503/
      );
      expect(screen.getByTestId("coord-findings-health")).toHaveTextContent(
        /could not read the findings/i
      );
    });

    it("reads UNKNOWN after success, then degrade, then a throw on the same query", async () => {
      httpGet.mockResolvedValueOnce(page([finding()]));
      render(<CoordFindingsPage />);
      await screen.findByTestId("coord-finding-row");

      httpGet.mockResolvedValueOnce({
        available: false,
        count: 0,
        findings: [],
        unavailable: "coord did not answer the findings store (HTTP 503).",
        unavailable_kind: "unreachable",
      });
      await userEvent.click(screen.getByTestId("coord-findings-refresh"));
      await screen.findByTestId("coord-findings-unavailable");

      httpGet.mockRejectedValue(new Error("GET … failed: 401 - unauthorized"));
      await userEvent.click(screen.getByTestId("coord-findings-refresh"));

      expect(
        await screen.findByTestId("coord-findings-unknown")
      ).toHaveTextContent(/unknown, not none/i);
      expect(
        screen.queryByText(emptyStateText(/no findings here/i))
      ).toBeNull();
      expect(screen.getByTestId("coord-findings-health")).toHaveTextContent(
        /could not read the findings/i
      );
    });

    it("renders an honest empty state when coord CONFIRMS nothing matches", async () => {
      httpGet.mockResolvedValue(page([]));
      render(<CoordFindingsPage />);

      expect(
        await screen.findByText(emptyStateText(/no findings here/i))
      ).toBeInTheDocument();
      expect(screen.queryByTestId("coord-findings-unknown")).toBeNull();
    });
  });

  /**
   * Plan `2026-09-26-findings-console-reads-one-page-as-the-corpus`: the page
   * follows coord's `next_cursor` on click, and says what the loaded rows are
   * known to cover. Shaped on `notifications/page.test.tsx`'s walk tests.
   */
  describe("Load older (the keyset walk)", () => {
    /** A distinct, well-formed finding id per index. */
    const fid = (i: number) =>
      `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
    const rowsFrom = (from: number, n: number) =>
      Array.from({ length: n }, (_, k) =>
        finding({ finding_id: fid(from + k), title: `Finding ${from + k}` })
      );
    /** The envelope a coord carrying the bounded-read contract sends. */
    const more = (cursor: string) => ({
      truncated: true,
      bound_kind: "at_least",
      next_cursor: cursor,
    });
    const done = {
      truncated: false,
      bound_kind: "complete",
      next_cursor: null,
    };
    const cursorUrls = () => urls().filter((u) => u.includes("cursor="));

    /** A promise the test settles by hand — to hold a page in flight. */
    function deferred<T>() {
      let resolve!: (v: T) => void;
      let reject!: (e: unknown) => void;
      const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    }

    it("hides the control when truncated is false, even with a cursor", async () => {
      httpGet.mockResolvedValue(
        page(rowsFrom(0, 2), { truncated: false, next_cursor: "c1" })
      );
      render(<CoordFindingsPage />);
      await screen.findAllByTestId("coord-finding-row");
      expect(screen.queryByTestId("coord-findings-load-older")).toBeNull();
    });

    it("hides the control when next_cursor is null, even if truncated", async () => {
      httpGet.mockResolvedValue(
        page(rowsFrom(0, 2), { truncated: true, next_cursor: null })
      );
      render(<CoordFindingsPage />);
      await screen.findAllByTestId("coord-finding-row");
      expect(screen.queryByTestId("coord-findings-load-older")).toBeNull();
    });

    it("hides the control when both keys are ABSENT — today's coord", async () => {
      httpGet.mockResolvedValue(page(rowsFrom(0, 50)));
      render(<CoordFindingsPage />);
      await screen.findAllByTestId("coord-finding-row");
      expect(screen.queryByTestId("coord-findings-load-older")).toBeNull();
      // A full page with no envelope is not the corpus: the strip says UNKNOWN,
      // never "all".
      const strip = screen.getByTestId("coord-findings-health");
      expect(strip).toHaveTextContent(/unknown/i);
      expect(strip).not.toHaveTextContent(/all that are kept/i);
    });

    it("says 'all that are kept' on a SHORT page with no envelope", async () => {
      httpGet.mockResolvedValue(page(rowsFrom(0, 3)));
      render(<CoordFindingsPage />);
      await waitFor(() =>
        expect(screen.getByTestId("coord-findings-health")).toHaveTextContent(
          /^3 findings, all that are kept/
        )
      );
    });

    it("walks two pages, appends in order and dedupes by finding_id", async () => {
      httpGet.mockImplementation((url: string) => {
        const u = String(url);
        if (u.includes("cursor=c1")) {
          // Page 2 repeats the head's last row — dedupe must drop it.
          return Promise.resolve(
            page([...rowsFrom(1, 1), ...rowsFrom(2, 2)], done)
          );
        }
        return Promise.resolve(page(rowsFrom(0, 2), more("c1")));
      });
      render(<CoordFindingsPage />);

      expect(await screen.findAllByTestId("coord-finding-row")).toHaveLength(2);
      expect(screen.getByTestId("coord-findings-health")).toHaveTextContent(
        /^2 findings from the last/
      );

      await userEvent.click(screen.getByTestId("coord-findings-load-older"));

      await waitFor(() =>
        expect(screen.getAllByTestId("coord-finding-row")).toHaveLength(4)
      );
      expect(
        screen
          .getAllByTestId("coord-finding-row")
          .map((r) => r.querySelector('[title^="Finding"]')?.textContent)
      ).toEqual(["Finding 0", "Finding 1", "Finding 2", "Finding 3"]);
      // The last page said complete and handed back no cursor: the walk is
      // over, and the count is every row LOADED, not the last page's 3.
      expect(screen.queryByTestId("coord-findings-load-older")).toBeNull();
      expect(screen.getByTestId("coord-findings-health")).toHaveTextContent(
        /^4 findings, all that are kept/
      );
      expect(cursorUrls()).toHaveLength(1);
    });

    it("carries the filters with the cursor", async () => {
      httpGet.mockImplementation((url: string) =>
        Promise.resolve(
          String(url).includes("cursor=")
            ? page(rowsFrom(5, 1), done)
            : page(rowsFrom(0, 1), more("c1"))
        )
      );
      render(<CoordFindingsPage />);
      await chooseView("Pitfalls");
      await waitFor(() => expect(listUrl()).toMatch(/kind=gotcha/));
      await userEvent.click(
        await screen.findByTestId("coord-findings-load-older")
      );
      await waitFor(() => expect(cursorUrls()).toHaveLength(1));
      const q = new URLSearchParams(cursorUrls()[0].split("?")[1] ?? "");
      expect(q.get("cursor")).toBe("c1");
      expect(q.get("kind")).toBe("gotcha");
      expect(q.get("limit")).toBe("100");
    });

    it("ends the walk on an EMPTY page even when coord still hands back a cursor", async () => {
      httpGet.mockImplementation((url: string) =>
        Promise.resolve(
          String(url).includes("cursor=")
            ? page([], more("c2"))
            : page(rowsFrom(0, 2), more("c1"))
        )
      );
      render(<CoordFindingsPage />);
      await userEvent.click(
        await screen.findByTestId("coord-findings-load-older")
      );

      await waitFor(() =>
        expect(screen.queryByTestId("coord-findings-load-older")).toBeNull()
      );
      expect(screen.getAllByTestId("coord-finding-row")).toHaveLength(2);
      expect(cursorUrls()).toHaveLength(1);
    });

    it("ends the walk when a proxy that drops the cursor serves page 1 again", async () => {
      // A proxy predating the cursor forward answers the SAME page 1 — every
      // row a duplicate. That must stop the walk, not loop it.
      httpGet.mockResolvedValue(page(rowsFrom(0, 2), more("c1")));
      render(<CoordFindingsPage />);
      await userEvent.click(
        await screen.findByTestId("coord-findings-load-older")
      );
      await waitFor(() =>
        expect(screen.queryByTestId("coord-findings-load-older")).toBeNull()
      );
      expect(screen.getAllByTestId("coord-finding-row")).toHaveLength(2);
      // coord still says more exist; the page must not leave that a dead end.
      expect(
        screen.getByTestId("coord-findings-walk-stalled")
      ).toHaveTextContent(/added nothing new.*refresh/i);
    });

    it("shows no stall note when the walk ends on coord's own 'complete'", async () => {
      httpGet.mockImplementation((url: string) =>
        Promise.resolve(
          String(url).includes("cursor=")
            ? page([], done)
            : page(rowsFrom(0, 2), more("c1"))
        )
      );
      render(<CoordFindingsPage />);
      await userEvent.click(
        await screen.findByTestId("coord-findings-load-older")
      );
      await waitFor(() =>
        expect(screen.getByTestId("coord-findings-health")).toHaveTextContent(
          /^2 findings, all that are kept/
        )
      );
      expect(screen.queryByTestId("coord-findings-walk-stalled")).toBeNull();
    });

    it("never appends an OLD walk's page onto a Refresh's new head", async () => {
      // The race: page 2 of walk 1 is in flight, a Refresh starts walk 2, walk
      // 2's head lands with its own cursor, THEN walk 1's page 2 lands.
      const oldPage = deferred<unknown>();
      const newHead = deferred<unknown>();
      let heads = 0;
      httpGet.mockImplementation((url: string) => {
        const u = String(url);
        if (u.includes("cursor=c1")) return oldPage.promise;
        if (u.includes("cursor=")) return Promise.resolve(page([], done));
        heads += 1;
        return heads === 1
          ? Promise.resolve(page(rowsFrom(0, 2), more("c1")))
          : newHead.promise;
      });
      render(<CoordFindingsPage />);
      await userEvent.click(
        await screen.findByTestId("coord-findings-load-older")
      );
      await waitFor(() => expect(cursorUrls()).toHaveLength(1));

      await userEvent.click(
        screen.getByRole("button", { name: /refresh findings/i })
      );
      // The head read in flight retires walk 1's cursor at once.
      expect(screen.queryByTestId("coord-findings-load-older")).toBeNull();

      await act(async () => {
        newHead.resolve(page(rowsFrom(10, 2), more("c-new")));
      });
      await act(async () => {
        oldPage.resolve(page(rowsFrom(2, 2), done));
      });

      // Walk 1's page did not land: only the new head's rows…
      expect(
        screen
          .getAllByTestId("coord-finding-row")
          .map((r) => r.querySelector('[title^="Finding"]')?.textContent)
      ).toEqual(["Finding 10", "Finding 11"]);
      // …its cursor did not overwrite walk 2's, and the spinner reset.
      const button = screen.getByTestId("coord-findings-load-older");
      expect(button).toHaveTextContent("Load older");
      expect(button).not.toBeDisabled();
      expect(screen.getByTestId("coord-findings-health")).toHaveTextContent(
        /^2 findings from the last/
      );
      await userEvent.click(button);
      await waitFor(() =>
        expect(cursorUrls().some((u) => u.includes("cursor=c-new"))).toBe(true)
      );
    });

    it("a failed Refresh leaves no old cursor to append onto stale rows", async () => {
      let heads = 0;
      httpGet.mockImplementation((url: string) => {
        if (String(url).includes("cursor=")) {
          return Promise.resolve(page(rowsFrom(2, 2), done));
        }
        heads += 1;
        return heads === 1
          ? Promise.resolve(page(rowsFrom(0, 2), more("c1")))
          : Promise.reject(new Error("GET … failed: 503 - down"));
      });
      render(<CoordFindingsPage />);
      await screen.findByTestId("coord-findings-load-older");

      await userEvent.click(
        screen.getByRole("button", { name: /refresh findings/i })
      );
      await waitFor(() =>
        expect(screen.getByTestId("coord-findings-health")).toHaveTextContent(
          /stopped updating/i
        )
      );
      // The last read that landed stays on screen, and nothing pages from it.
      expect(screen.getAllByTestId("coord-finding-row")).toHaveLength(2);
      expect(screen.queryByTestId("coord-findings-load-older")).toBeNull();
      expect(cursorUrls()).toHaveLength(0);
    });

    it("shows coord's total only when it sends a number", async () => {
      window.history.replaceState({}, "", "/?view=all");
      httpGet.mockResolvedValue(
        page(rowsFrom(0, 2), { ...more("c1"), total: 240 })
      );
      const { unmount } = render(<CoordFindingsPage />);
      expect(
        await screen.findByTestId("coord-findings-total")
      ).toHaveTextContent("240 in total");
      unmount();

      httpGet.mockResolvedValue(
        page(rowsFrom(0, 2), { ...more("c1"), total: null })
      );
      render(<CoordFindingsPage />);
      await screen.findAllByTestId("coord-finding-row");
      await waitFor(() =>
        expect(screen.getByTestId("coord-findings-health")).toHaveTextContent(
          /^2 findings from the last/
        )
      );
      expect(screen.queryByTestId("coord-findings-total")).toBeNull();
    });

    it("turns the strip amber on an UNKNOWN bound, and neutral on a complete one", async () => {
      httpGet.mockResolvedValue(page(rowsFrom(0, 50)));
      const { unmount } = render(<CoordFindingsPage />);
      await screen.findAllByTestId("coord-finding-row");
      await waitFor(() =>
        expect(screen.getByTestId("coord-findings-health")).toHaveAttribute(
          "data-health-level",
          "amber"
        )
      );
      expect(screen.getByTestId("coord-findings-health")).toHaveTextContent(
        /whether there are older ones is unknown/i
      );
      unmount();

      httpGet.mockResolvedValue(page(rowsFrom(0, 3)));
      render(<CoordFindingsPage />);
      await waitFor(() =>
        expect(screen.getByTestId("coord-findings-health")).toHaveAttribute(
          "data-health-level",
          "neutral"
        )
      );
    });

    it("resets the walk on a filter change and discards the OLD filter's page in flight", async () => {
      const stale = deferred<unknown>();
      httpGet.mockImplementation((url: string) => {
        const u = String(url);
        if (u.includes("cursor=c1")) return stale.promise;
        if (u.includes("kind=gotcha")) {
          return Promise.resolve(page(rowsFrom(20, 1), done));
        }
        return Promise.resolve(page(rowsFrom(0, 2), more("c1")));
      });
      render(<CoordFindingsPage />);
      await userEvent.click(
        await screen.findByTestId("coord-findings-load-older")
      );
      await waitFor(() => expect(cursorUrls()).toHaveLength(1));

      await chooseView("Pitfalls");
      await waitFor(() =>
        expect(screen.getByText("Finding 20")).toBeInTheDocument()
      );
      // The new filter's head carried no cursor: no control.
      expect(screen.queryByTestId("coord-findings-load-older")).toBeNull();

      // Filter A's page lands late. It must not append into filter B's list.
      await act(async () => {
        stale.resolve(page(rowsFrom(2, 2), done));
      });
      expect(screen.getAllByTestId("coord-finding-row")).toHaveLength(1);
      expect(screen.queryByText("Finding 2")).toBeNull();
      expect(screen.getByTestId("coord-findings-health")).toHaveTextContent(
        /^1 pitfall, all that are kept/
      );
    });

    it("Refresh re-reads page 1 and drops the appended pages", async () => {
      httpGet.mockImplementation((url: string) =>
        Promise.resolve(
          String(url).includes("cursor=")
            ? page(rowsFrom(2, 2), done)
            : page(rowsFrom(0, 2), more("c1"))
        )
      );
      render(<CoordFindingsPage />);
      await userEvent.click(
        await screen.findByTestId("coord-findings-load-older")
      );
      await waitFor(() =>
        expect(screen.getAllByTestId("coord-finding-row")).toHaveLength(4)
      );

      await userEvent.click(
        screen.getByRole("button", { name: /refresh findings/i })
      );

      await waitFor(() =>
        expect(screen.getAllByTestId("coord-finding-row")).toHaveLength(2)
      );
      // Back at the top of a fresh walk: the head's cursor is offered again.
      expect(
        screen.getByTestId("coord-findings-load-older")
      ).toBeInTheDocument();
      expect(screen.getByTestId("coord-findings-health")).toHaveTextContent(
        /^2 findings from the last/
      );
    });

    it("renders a refused cursor's refusal envelope structured, not as a JSON dump", async () => {
      const body = JSON.stringify({
        error: "workspace_root_unresolved",
        refusal: {
          code: "workspace_root_unresolved",
          next_action: { kind: "set_setting", target: "workspace_root" },
          glossary_terms: [],
          observed_at: "2026-09-29T00:00:00Z",
          source: "web_backend",
        },
      });
      httpGet.mockImplementation((url: string) =>
        String(url).includes("cursor=")
          ? Promise.reject(
              new Error(
                `GET /api/v1/operations/coord/findings failed: 409 - ${body}`
              )
            )
          : Promise.resolve(page(rowsFrom(0, 2), more("c1")))
      );
      render(<CoordFindingsPage />);
      await userEvent.click(
        await screen.findByTestId("coord-findings-load-older")
      );

      const err = await screen.findByTestId("coord-findings-paging-error");
      const refusal = err.querySelector('[data-refusal="structured"]');
      expect(refusal?.getAttribute("data-refusal-code")).toBe(
        "workspace_root_unresolved"
      );
      expect(err).toHaveTextContent(/No workspace folder could be found/);
      expect(err.textContent).not.toContain('"refusal"');
      expect(screen.getAllByTestId("coord-finding-row")).toHaveLength(2);
    });

    it("on a refused cursor keeps the rows, shows coord's message, and restarts on request", async () => {
      httpGet.mockImplementation((url: string) =>
        String(url).includes("cursor=")
          ? Promise.reject(
              new Error(
                "GET /api/v1/operations/coord/findings failed: 400 - cursor does not match this query"
              )
            )
          : Promise.resolve(page(rowsFrom(0, 2), more("c1")))
      );
      render(<CoordFindingsPage />);
      await userEvent.click(
        await screen.findByTestId("coord-findings-load-older")
      );

      const err = await screen.findByTestId("coord-findings-paging-error");
      expect(err).toHaveTextContent(/cursor does not match this query/);
      // The loaded rows are still coord's answer: kept, and the LIST is not
      // stale or UNKNOWN because an append failed.
      expect(screen.getAllByTestId("coord-finding-row")).toHaveLength(2);
      expect(screen.getByTestId("coord-findings-health")).not.toHaveTextContent(
        /stopped updating|could not read/i
      );
      expect(screen.getByTestId("coord-findings-health")).toHaveTextContent(
        /^2 findings from the last/
      );
      // No silent retry.
      expect(cursorUrls()).toHaveLength(1);
      // Still retryable by hand.
      expect(
        screen.getByTestId("coord-findings-load-older")
      ).toBeInTheDocument();

      const heads = urls().filter((u) => !u.includes("cursor=")).length;
      await userEvent.click(screen.getByTestId("coord-findings-restart"));
      await waitFor(() =>
        expect(screen.queryByTestId("coord-findings-paging-error")).toBeNull()
      );
      expect(urls().filter((u) => !u.includes("cursor=")).length).toBe(
        heads + 1
      );
      expect(cursorUrls()).toHaveLength(1);
    });

    it("names a degraded PAGE as a failed append, not a degraded list", async () => {
      httpGet.mockImplementation((url: string) =>
        Promise.resolve(
          String(url).includes("cursor=")
            ? {
                available: false,
                count: 0,
                findings: [],
                unavailable:
                  "coord did not answer the findings store (HTTP 503).",
                unavailable_kind: "unreachable",
              }
            : page(rowsFrom(0, 2), more("c1"))
        )
      );
      render(<CoordFindingsPage />);
      await userEvent.click(
        await screen.findByTestId("coord-findings-load-older")
      );
      expect(
        await screen.findByTestId("coord-findings-paging-error")
      ).toHaveTextContent(/HTTP 503/);
      expect(screen.getAllByTestId("coord-finding-row")).toHaveLength(2);
      expect(screen.queryByTestId("coord-findings-unavailable")).toBeNull();
    });

    describe("the linked-row banner reads the bound", () => {
      function withLinkedId() {
        window.history.replaceState({}, "", `/?id=${ID_A}`);
      }

      it("says 'outside the filters' only once the walk reaches a COMPLETE bound", async () => {
        withLinkedId();
        httpGet.mockImplementation((url: string) => {
          const u = String(url);
          if (u.includes("finding_id="))
            return Promise.resolve(page([finding()]));
          if (u.includes("cursor=c1")) {
            return Promise.resolve(page(rowsFrom(60, 1), done));
          }
          return Promise.resolve(page(rowsFrom(10, 2), more("c1")));
        });
        render(<CoordFindingsPage />);
        await chooseView("Pitfalls");
        await waitFor(() => expect(listUrl()).toMatch(/kind=gotcha/));

        // at_least: the row may sit past what is loaded.
        await waitFor(() =>
          expect(screen.getByTestId("coord-findings-linked")).toHaveTextContent(
            /not among the findings loaded/i
          )
        );
        expect(
          screen.getByTestId("coord-findings-linked")
        ).not.toHaveTextContent(/leaves it out of the list/i);

        await userEvent.click(screen.getByTestId("coord-findings-load-older"));

        // complete: every matching row is loaded, and the linked one is not.
        await waitFor(() =>
          expect(screen.getByTestId("coord-findings-linked")).toHaveTextContent(
            /leaves it out of the list/i
          )
        );
      });

      it("never says 'outside the filters' on an explicit UNKNOWN bound, however short", async () => {
        withLinkedId();
        httpGet.mockImplementation((url: string) =>
          Promise.resolve(
            String(url).includes("finding_id=")
              ? page([finding()])
              : page(rowsFrom(10, 1), {
                  bound_kind: "unknown",
                  truncated: null,
                  next_cursor: null,
                })
          )
        );
        render(<CoordFindingsPage />);
        await chooseView("Pitfalls");
        await waitFor(() => expect(listUrl()).toMatch(/kind=gotcha/));

        await waitFor(() =>
          expect(screen.getByTestId("coord-findings-linked")).toHaveTextContent(
            /not among the findings loaded/i
          )
        );
        expect(
          screen.getByTestId("coord-findings-linked")
        ).not.toHaveTextContent(/leaves it out of the list/i);
      });
    });
  });
});
