/**
 * The TWO ANCHORS of the artifact detail — the sharpest piece of logic in the
 * Wave 5 migration, and the one a mechanical check cannot defend.
 *
 * The list lives at `/admin/coord/plan-library/artifacts` (every kind; plan
 * `2026-09-19-plan-library-cannot-answer-what-to-work-on-next`). Its detail
 * expands in place (R5). The trap is that `openArtifact(id)` is **not**
 * limited to rows on the current page: every `edge-peer-*` provenance click
 * inside the panel passes an id that may be anywhere in the corpus.
 *
 * The obvious refactor — hand `detailId` to `<RecordList expandedKey>` and let
 * it find the row — is ONE LINE, type-checks, and silently makes that
 * affordance **do nothing** whenever the artifact is off-page. There is no error, no empty state, no
 * console warning: the click just stops working.
 *
 * So the invariant is asserted from both sides here:
 *
 *   on-page id  → the detail renders INSIDE that row, and the pinned anchor
 *                 is absent (otherwise it would render twice);
 *   off-page id → the pinned anchor renders, carrying the same panel.
 *
 * One exception: an artifact a `?slug=` link opened is pinned either way, so
 * the reader never has to scroll to find it.
 *
 * `ArtifactDetailPanel` is stubbed. This file is about WHERE the panel is
 * anchored and nothing else; the panel's own behaviour — the four coord-link
 * states, the stale-resolution guard, the kind correction — is covered
 * exhaustively in `ArtifactDetailPanel.test.tsx`, and mounting the real one
 * here would only couple this test to that one's fetch mocking.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";

const get = vi.fn();
const patch = vi.fn();
vi.mock("@/services/service-factory", () => ({
  httpClient: {
    get: (...a: unknown[]) => get(...a),
    post: vi.fn(),
    patch: (...a: unknown[]) => patch(...a),
    delete: vi.fn(),
  },
}));

/** The page's query string; a test sets it before rendering. */
let search = "";
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(search),
}));

/**
 * The panel is stubbed — see the module doc for why. One button stands in for
 * an `edge-peer-*` click: it opens an artifact that is NOT on this page. The
 * other stands in for a kind correction.
 */
vi.mock("./ArtifactDetailPanel", () => ({
  ArtifactDetailPanel: ({
    artifactId,
    correctKind,
    onOpenArtifact,
  }: {
    artifactId: string | null;
    correctKind: (id: string, kind: string) => Promise<boolean>;
    onOpenArtifact: (id: string) => void;
  }) => (
    <div data-testid="stub-panel" data-artifact-id={artifactId ?? ""}>
      <button
        type="button"
        data-testid="stub-follow-edge"
        onClick={() => onOpenArtifact("art-somewhere-else")}
      >
        peer
      </button>
      <button
        type="button"
        data-testid="stub-correct-kind"
        onClick={() => void correctKind(artifactId ?? "", "handoff")}
      >
        correct
      </button>
    </div>
  ),
}));

import { PlanLibraryList } from "./PlanLibraryList";

const ON_PAGE = "art-on-page";
const OFF_PAGE = "art-somewhere-else";

function artifact(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    kind: "plan",
    kind_locked: false,
    slug: `2026-08-10-${id}`,
    spec_ref: null,
    title: `Title of ${id}`,
    status: "VETTED",
    source_repo: "qontinui-web",
    current_version: 2,
    captured_by: "runner_scan",
    updated_at: "2026-08-19T12:00:00Z",
    status_currency: {
      state: "fed_in_step",
      as_of: "2026-08-19T12:00:00Z",
      ref_sha: "c0ffee",
      ref_age_secs: 5,
      detail: "1 fresh reading(s) of 'qontinui-web' read a fresh ref",
    },
    ...overrides,
  };
}

beforeEach(() => {
  search = "";
  patch.mockReset();
  patch.mockResolvedValue({});
  get.mockReset();
  get.mockResolvedValue({ items: [artifact(ON_PAGE)], total: 1 });
});

async function renderList() {
  const r = render(<PlanLibraryList />);
  await waitFor(() =>
    expect(screen.getByTestId(`artifact-row-${ON_PAGE}`)).toBeInTheDocument()
  );
  return r;
}

function openOnPageRow() {
  const row = screen.getByTestId(`artifact-row-${ON_PAGE}`);
  fireEvent.click(row.querySelector("button")!);
  return row;
}

describe("the artifact detail is anchored in one of two places, never neither", () => {
  it("expands INSIDE the row when the artifact is on this page", async () => {
    await renderList();
    // Nothing open yet.
    expect(screen.queryByTestId("stub-panel")).toBeNull();

    const row = openOnPageRow();
    const panel = screen.getByTestId("stub-panel");
    expect(panel).toHaveAttribute("data-artifact-id", ON_PAGE);
    // Inside the row, not floating beside it — this is what "expand in place"
    // means and it is the half a `RecordList` refactor would keep working,
    // which is exactly why the other half needs its own assertion.
    expect(row).toContainElement(panel);
    // ...and the pinned anchor must NOT also fire, or the panel renders twice.
    expect(screen.queryByTestId("plan-library-pinned-detail")).toBeNull();
  });

  it("pins the panel above the list when a provenance peer is NOT on this page", async () => {
    await renderList();
    openOnPageRow();
    fireEvent.click(screen.getByTestId("stub-follow-edge"));

    const pinned = await screen.findByTestId("plan-library-pinned-detail");
    const panel = screen.getByTestId("stub-panel");
    expect(panel).toHaveAttribute("data-artifact-id", OFF_PAGE);
    expect(pinned).toContainElement(panel);
    // Exactly ONE panel: the anchor moved, it did not duplicate.
    expect(screen.getAllByTestId("stub-panel")).toHaveLength(1);

    // The row on this page collapsed — it is a different artifact.
    const row = screen.getByTestId(`artifact-row-${ON_PAGE}`);
    expect(row).not.toContainElement(panel);
  });
});

describe("every kind is browsable", () => {
  it("asks for no kind by default and renders a non-plan artifact", async () => {
    get.mockResolvedValue({
      items: [artifact(ON_PAGE, { kind: "handoff" })],
      total: 1,
    });
    await renderList();
    // `/admin/coord/plans` reads kind=plan only; this list must not.
    expect(String(get.mock.calls[0]?.[0])).not.toContain("kind=");
    expect(screen.getByTestId(`artifact-row-${ON_PAGE}`)).toHaveTextContent(
      /handoff/i
    );
  });
});

describe("every row states the currency of its own status", () => {
  it("renders the served state, with its detail as the tooltip", async () => {
    await renderList();
    const badge = within(
      screen.getByTestId(`artifact-row-${ON_PAGE}`)
    ).getByTestId("artifact-row-currency");
    expect(badge).toHaveAttribute("data-state", "fed_in_step");
    expect(badge).toHaveTextContent("Fed, in step");
    expect(badge).toHaveAttribute(
      "title",
      "1 fresh reading(s) of 'qontinui-web' read a fresh ref"
    );
  });

  it("renders an unserved currency as UNKNOWN, never as nothing", async () => {
    get.mockResolvedValue({
      items: [artifact(ON_PAGE, { status_currency: undefined })],
      total: 1,
    });
    await renderList();
    const badge = within(
      screen.getByTestId(`artifact-row-${ON_PAGE}`)
    ).getByTestId("artifact-row-currency");
    expect(badge).toHaveAttribute("data-state", "unknown");
    expect(badge).toHaveTextContent("Currency unknown");
  });

  it("renders a state this console does not know as UNKNOWN, not blank", async () => {
    get.mockResolvedValue({
      items: [
        artifact(ON_PAGE, {
          status_currency: {
            state: "fed_from_the_future",
            as_of: null,
            ref_sha: null,
            ref_age_secs: null,
            detail: null,
          },
        }),
      ],
      total: 1,
    });
    await renderList();
    const badge = within(
      screen.getByTestId(`artifact-row-${ON_PAGE}`)
    ).getByTestId("artifact-row-currency");
    expect(badge).toHaveAttribute("data-state", "unknown");
    expect(badge).toHaveTextContent("Currency unknown");
    expect(badge.getAttribute("title")).toContain("fed_from_the_future");
  });
});

describe("?slug= in the URL opens that artifact", () => {
  const SLUG = "operator-return-digest-latest";

  /** Route the slug lookup and the page list to their own answers. */
  function serve(lookup: () => Promise<unknown>, rows = [artifact(ON_PAGE)]) {
    get.mockImplementation((url: string) =>
      new URLSearchParams(url.split("?")[1]).has("slug")
        ? lookup()
        : Promise.resolve({ items: rows, total: rows.length })
    );
  }
  const lookups = () =>
    get.mock.calls
      .map((c) => new URLSearchParams(String(c[0]).split("?")[1]))
      .filter((q) => q.has("slug"));
  const found = (...items: unknown[]) =>
    Promise.resolve({ items, total: items.length, truncated: false });

  it("looks nothing up, and opens nothing, without one", async () => {
    await renderList();
    expect(lookups()).toHaveLength(0);
    expect(screen.queryByTestId("stub-panel")).toBeNull();
  });

  it("treats a blank slug as no slug", async () => {
    search = "slug=%20";
    await renderList();
    expect(lookups()).toHaveLength(0);
    expect(screen.queryByTestId("slug-link-not-found")).toBeNull();
  });

  it("pins an artifact that is not on this page, by exact slug", async () => {
    search = `slug=${SLUG}`;
    serve(() => found(artifact(OFF_PAGE, { slug: SLUG })));
    await renderList();
    const pinned = await screen.findByTestId("plan-library-pinned-detail");
    expect(within(pinned).getByTestId("stub-panel")).toHaveAttribute(
      "data-artifact-id",
      OFF_PAGE
    );
    expect(lookups()[0]?.get("slug")).toBe(SLUG);
    // The list itself is not narrowed by the link.
    expect(screen.getByTestId(`artifact-row-${ON_PAGE}`)).toBeInTheDocument();
  });

  it("pins it even when it is a row on this page, until the row is clicked", async () => {
    search = `slug=${SLUG}`;
    serve(() => found(artifact(ON_PAGE)));
    await renderList();
    const pinned = await screen.findByTestId("plan-library-pinned-detail");
    expect(pinned).toContainElement(screen.getByTestId("stub-panel"));
    expect(screen.getAllByTestId("stub-panel")).toHaveLength(1);

    const row = openOnPageRow();
    expect(row).toContainElement(screen.getByTestId("stub-panel"));
    expect(screen.queryByTestId("plan-library-pinned-detail")).toBeNull();
  });

  it("does not call a peer followed from the linked artifact linked", async () => {
    search = `slug=${SLUG}`;
    serve(() => found(artifact(ON_PAGE)));
    await renderList();
    const pinned = await screen.findByTestId("plan-library-pinned-detail");
    expect(pinned).toHaveTextContent("Opened from the link.");
    fireEvent.click(screen.getByTestId("stub-follow-edge"));
    expect(screen.getByTestId("plan-library-pinned-detail")).toHaveTextContent(
      "Opened from elsewhere"
    );
  });

  it("says no artifact has the slug when the library answers with none", async () => {
    search = "slug=no-such-thing";
    serve(() => found());
    await renderList();
    expect(await screen.findByTestId("slug-link-not-found")).toHaveTextContent(
      "No artifact with this slug: no-such-thing"
    );
    expect(screen.queryByTestId("slug-link-failed")).toBeNull();
    expect(screen.queryByTestId("stub-panel")).toBeNull();
  });

  it("says a failed read is unknown, not absent, and can retry it", async () => {
    search = `slug=${SLUG}`;
    let fail = true;
    serve(() =>
      fail
        ? Promise.reject(new Error("503 upstream"))
        : found(artifact(OFF_PAGE, { slug: SLUG }))
    );
    await renderList();
    const failed = await screen.findByTestId("slug-link-failed");
    expect(failed).toHaveTextContent("503 upstream");
    expect(failed).toHaveTextContent(/unknown whether/);
    expect(screen.queryByTestId("slug-link-not-found")).toBeNull();

    fail = false;
    fireEvent.click(screen.getByTestId("slug-link-retry"));
    expect(await screen.findByTestId("stub-panel")).toHaveAttribute(
      "data-artifact-id",
      OFF_PAGE
    );
    expect(screen.queryByTestId("slug-link-failed")).toBeNull();
  });

  it("treats an answer without a list as a failed read", async () => {
    search = `slug=${SLUG}`;
    serve(() => Promise.resolve({}));
    await renderList();
    expect(await screen.findByTestId("slug-link-failed")).toBeInTheDocument();
    expect(screen.queryByTestId("slug-link-not-found")).toBeNull();
  });

  it("offers every holder of a shared slug and opens only the chosen one", async () => {
    search = `slug=${SLUG}`;
    serve(() =>
      found(
        artifact("art-a", { kind: "plan", source_repo: "repo-a" }),
        artifact("art-b", { kind: "handoff", source_repo: "repo-b" })
      )
    );
    await renderList();
    const a = await screen.findByTestId("slug-link-choice-art-a");
    const b = screen.getByTestId("slug-link-choice-art-b");
    expect(a).toHaveTextContent(/plan.*repo-a/i);
    expect(b).toHaveTextContent(/handoff.*repo-b/i);
    expect(screen.queryByTestId("stub-panel")).toBeNull();

    fireEvent.click(b);
    expect(screen.getByTestId("stub-panel")).toHaveAttribute(
      "data-artifact-id",
      "art-b"
    );
    expect(b).toHaveAttribute("aria-pressed", "true");
  });

  it("relabels a choice only once its kind correction is saved", async () => {
    search = `slug=${SLUG}`;
    serve(() => found(artifact("art-a"), artifact("art-b")));
    await renderList();
    const a = await screen.findByTestId("slug-link-choice-art-a");
    fireEvent.click(a);

    patch.mockRejectedValueOnce(new Error("422"));
    await act(async () => {
      fireEvent.click(screen.getByTestId("stub-correct-kind"));
    });
    expect(patch).toHaveBeenCalledTimes(1);
    expect(a).not.toHaveTextContent(/handoff/i);

    await act(async () => {
      fireEvent.click(screen.getByTestId("stub-correct-kind"));
    });
    expect(a).toHaveTextContent(/handoff/i);
    expect(screen.getByTestId("slug-link-choice-art-b")).not.toHaveTextContent(
      /handoff/i
    );
  });

  it("pins a chosen holder that is also a row on this page", async () => {
    search = `slug=${SLUG}`;
    serve(() => found(artifact(ON_PAGE), artifact("art-b")));
    await renderList();
    fireEvent.click(await screen.findByTestId(`slug-link-choice-${ON_PAGE}`));
    expect(screen.getByTestId("plan-library-pinned-detail")).toContainElement(
      screen.getByTestId("stub-panel")
    );
  });

  it("opens the linked artifact over a row opened while the lookup was out", async () => {
    search = `slug=${SLUG}`;
    let answer: (v: unknown) => void = () => {};
    serve(() => new Promise((r) => (answer = r)));
    await renderList();
    openOnPageRow();
    await act(async () => answer({ items: [artifact(OFF_PAGE)], total: 1 }));
    expect(screen.getByTestId("stub-panel")).toHaveAttribute(
      "data-artifact-id",
      OFF_PAGE
    );
  });

  it("says when more artifacts hold the slug than are listed", async () => {
    search = `slug=${SLUG}`;
    serve(() =>
      Promise.resolve({
        items: [artifact("art-a"), artifact("art-b")],
        total: 9,
        truncated: true,
      })
    );
    await renderList();
    expect(await screen.findByTestId("slug-link-ambiguous")).toHaveTextContent(
      "More than 2 artifacts"
    );
  });

  it("opens the linked artifact over a row opened before a retry", async () => {
    search = `slug=${SLUG}`;
    let fail = true;
    serve(() =>
      fail ? Promise.reject(new Error("503")) : found(artifact(OFF_PAGE))
    );
    await renderList();
    await screen.findByTestId("slug-link-failed");
    openOnPageRow();
    fail = false;
    fireEvent.click(screen.getByTestId("slug-link-retry"));
    await waitFor(() =>
      expect(screen.getByTestId("stub-panel")).toHaveAttribute(
        "data-artifact-id",
        OFF_PAGE
      )
    );
  });

  it("follows a changed slug and ignores the previous one's late answer", async () => {
    const answers: Record<string, (v: unknown) => void> = {};
    get.mockImplementation((url: string) => {
      const q = new URLSearchParams(url.split("?")[1]).get("slug");
      return q === null
        ? Promise.resolve({ items: [artifact(ON_PAGE)], total: 1 })
        : new Promise((r) => (answers[q] = r));
    });
    const answer = (slug: string) =>
      act(async () => {
        answers[slug]?.({ items: [artifact(`art-${slug}`)], total: 1 });
      });
    search = "slug=first";
    const { rerender } = await renderList();
    openOnPageRow();
    search = "slug=second";
    rerender(<PlanLibraryList />);
    await waitFor(() => expect(answers.second).toBeDefined());
    // The new link closed what was open...
    expect(screen.queryByTestId("stub-panel")).toBeNull();
    // ...and the old link's answer, arriving first, opens nothing.
    await answer("first");
    expect(screen.queryByTestId("stub-panel")).toBeNull();
    await answer("second");
    expect(screen.getByTestId("stub-panel")).toHaveAttribute(
      "data-artifact-id",
      "art-second"
    );
  });
});
