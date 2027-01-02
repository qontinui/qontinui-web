/** The library list: what a row says, and how much of the list shows at once. */

import { beforeEach, describe, expect, it, vi } from "vitest";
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
    patch: (...a: unknown[]) => patch(...a),
  },
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("./ArtifactDetailPanel", () => ({
  ArtifactDetailPanel: ({
    artifactId,
    correctKind,
  }: {
    artifactId: string;
    correctKind: (id: string, kind: string) => Promise<boolean>;
  }) => (
    <button
      data-testid="stub-panel"
      onClick={() => void correctKind(artifactId, "handoff")}
    />
  ),
}));

import { PlanLibraryList } from "./PlanLibraryList";

const ON_PAGE = "art-on-page";

function artifact(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    kind: "plan",
    slug: `2026-08-10-${id}`,
    title: `Title of ${id}`,
    status: "VETTED",
    source_repo: "qontinui-web",
    updated_at: "2026-08-19T12:00:00Z",
    ...overrides,
  };
}

beforeEach(() => {
  get.mockReset();
  get.mockResolvedValue({ items: [artifact(ON_PAGE)], total: 1 });
});

async function renderList() {
  render(<PlanLibraryList />);
  await screen.findByTestId(`artifact-row-${ON_PAGE}`);
}

describe("a row says what its reader needs", () => {
  it("leaves the kind out while every row has the same one", async () => {
    get.mockResolvedValue({
      items: [
        artifact(ON_PAGE, {
          kind: "investigation_report",
          status: "in_progress",
          created_at: "2026-08-10T12:00:00Z",
        }),
      ],
      total: 1,
    });
    await renderList();
    const row = screen.getByTestId(`artifact-row-${ON_PAGE}`);
    expect(row).not.toHaveTextContent("Investigation report");
    expect(row).toHaveTextContent("2026-08-10");
    expect(row).toHaveTextContent("in progress");
    // Rewritten nine days after it was added: the row says both.
    expect(row).toHaveTextContent(/updated .* ago/);
    expect(
      within(row).queryByTestId("artifact-row-currency")
    ).not.toBeInTheDocument();
  });

  it("says so when the added date was not served", async () => {
    await renderList();
    expect(screen.getByTestId(`artifact-row-${ON_PAGE}`)).toHaveTextContent(
      "no date"
    );
  });
});

describe("correcting the kind of an open document", () => {
  it("keeps the document open under its row, which shows the new kind", async () => {
    patch.mockResolvedValue({});
    get.mockResolvedValueOnce({
      items: [artifact(ON_PAGE, { kind: "investigation_report" })],
      total: 1,
    });
    // What the next read answers: no longer a report.
    get.mockResolvedValue({ items: [], total: 0 });
    await renderList();
    const row = screen.getByTestId(`artifact-row-${ON_PAGE}`);
    fireEvent.click(
      row.querySelector<HTMLElement>("[data-console-row]") ?? row
    );
    const panel = await screen.findByTestId("stub-panel");
    fireEvent.click(panel);
    await waitFor(() => expect(row).toHaveTextContent("Handoff"));
    expect(screen.getByTestId("stub-panel")).toBe(panel);
    expect(screen.queryByTestId("plan-library-pinned-detail")).toBeNull();
  });

  it("is not undone by a refresh that was already out", async () => {
    patch.mockResolvedValue({});
    const report = artifact(ON_PAGE, { kind: "investigation_report" });
    let answer: (v: unknown) => void = () => {};
    get.mockResolvedValueOnce({ items: [report], total: 1 });
    get.mockReturnValueOnce(new Promise((r) => (answer = r)));
    await renderList();
    const row = screen.getByTestId(`artifact-row-${ON_PAGE}`);
    fireEvent.click(
      row.querySelector<HTMLElement>("[data-console-row]") ?? row
    );
    fireEvent.click(screen.getByTestId("plan-library-refresh"));
    fireEvent.click(await screen.findByTestId("stub-panel"));
    await waitFor(() => expect(row).toHaveTextContent("Handoff"));
    await act(async () => answer({ items: [report], total: 1 }));
    expect(row).toHaveTextContent("Handoff");
    expect(screen.getByTestId("plan-library-refresh")).toBeEnabled();
  });

  it("reads what the filters ask for when the write returns", async () => {
    let written: (v: unknown) => void = () => {};
    patch.mockReturnValue(new Promise((r) => (written = r)));
    await renderList();
    const row = screen.getByTestId(`artifact-row-${ON_PAGE}`);
    fireEvent.click(
      row.querySelector<HTMLElement>("[data-console-row]") ?? row
    );
    fireEvent.click(await screen.findByTestId("stub-panel"));
    get.mockResolvedValue({ items: [], total: 0 });
    fireEvent.change(screen.getByTestId("plan-library-q"), {
      target: { value: "train" },
    });
    await screen.findByTestId("plan-library-empty");
    const before = get.mock.calls.length;
    await act(async () => written({}));
    await waitFor(() => expect(get.mock.calls.length).toBe(before + 1));
    expect(String(get.mock.calls.at(-1)?.[0])).toContain("q=train");
  });
});

describe("the list is short until asked", () => {
  const many = Array.from({ length: 14 }, (_, i) => artifact(`art-${i}`));

  it("shows ten rows, then the rest, and only then the next page", async () => {
    get.mockResolvedValue({
      items: many,
      total: 40,
      truncated: true,
      next_cursor: "c",
    });
    render(<PlanLibraryList />);
    fireEvent.click(await screen.findByText("Show 4 more"));
    expect(screen.getByTestId("artifact-row-art-13")).toBeInTheDocument();
    expect(screen.getByTestId("plan-library-range")).toHaveTextContent(
      "1–14 of 40"
    );
    // Refreshing the same page does not fold it again.
    fireEvent.click(screen.getByTestId("plan-library-refresh"));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.getByTestId("plan-library-next")).toBeEnabled()
    );
    expect(screen.getByTestId("artifact-row-art-13")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("plan-library-next"));
    await waitFor(() =>
      expect(String(get.mock.calls.at(-1)?.[0])).toContain("cursor=c")
    );
  });

  it("keeps the status and repository filters one press away", async () => {
    await renderList();
    expect(screen.queryByTestId("plan-library-repo")).toBeNull();
    fireEvent.click(screen.getByTestId("plan-library-more-filters"));
    fireEvent.click(screen.getByTestId("facet-repo-qontinui-web"));
    expect(screen.getByTestId("plan-library-repo")).toHaveValue("qontinui-web");
    fireEvent.click(screen.getByTestId("plan-library-more-filters"));
    // A hidden filter still narrows the list, so the button says it is on.
    expect(screen.getByTestId("plan-library-more-filters")).toHaveTextContent(
      "(on)"
    );
  });

  it("counts only what the controls ask for", async () => {
    await renderList();
    expect(screen.getByText(/1 of this kind/)).toBeInTheDocument();
    get.mockRejectedValue(new Error("504"));
    fireEvent.change(screen.getByTestId("plan-library-q"), {
      target: { value: "train" },
    });
    await screen.findByTestId("plan-library-error");
    expect(screen.queryByText(/1 of this kind/)).toBeNull();
  });

  it("does not call the library empty when only reports were read", async () => {
    get.mockResolvedValue({ items: [], total: 0 });
    render(<PlanLibraryList />);
    expect(await screen.findByTestId("plan-library-empty")).toHaveTextContent(
      "Other kinds may hold documents"
    );
  });
});
