/** An opened document is its text; the record is one press away. */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ArtifactDetailPanel } from "./ArtifactDetailPanel";
import { ArtifactReader, headingAnchor } from "./ArtifactReader";
import type { WorkArtifactDetail } from "../types";

const BODY = [
  "# Return digest — 2026-12-30",
  "- **Waiting on you:** 81 decisions ([counted](#how-this-page-counted)).",
  "- [ledger](https://example.com/ledger)",
  "<script>alert(1)</script>",
  "",
  "## How this page counted",
  "Once each.",
].join("\n");

function detail(over: Partial<WorkArtifactDetail> = {}): WorkArtifactDetail {
  return {
    id: "r-1",
    kind: "investigation_report",
    kind_locked: true,
    slug: "operator-return-digest-latest",
    title: "Return digest — latest",
    status: "published",
    source_repo: "notes",
    repos: [],
    current_version: 2,
    created_at: "2026-12-30T12:00:00Z",
    updated_at: "2026-12-30T12:00:00Z",
    tenant_source: "declared",
    tenant_id: "t-1",
    body: BODY,
    versions: [],
    edges: [],
    coord: {
      work_unit_slug: null,
      work_unit_state: "unlinked",
      linked_prs_state: "unlinked",
      linked_prs: [],
    },
    ...over,
  } as unknown as WorkArtifactDetail;
}

const onClose = vi.fn();
async function open(over: Partial<WorkArtifactDetail> = {}, inRow = true) {
  render(
    <ArtifactDetailPanel
      artifactId="r-1"
      fetchDetail={vi.fn().mockResolvedValue(detail(over))}
      correctKind={vi.fn()}
      onOpenArtifact={vi.fn()}
      onClose={onClose}
      textFirst
      inRow={inRow}
    />
  );
  return screen.findByTestId("artifact-reader-text");
}

const scrolled = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled(this.textContent);
  };
});

describe("the text comes first", () => {
  it("renders the markdown, and raw HTML only as words", async () => {
    const text = await open();
    expect(
      screen.getByRole("heading", { name: "Return digest — 2026-12-30" })
    ).toBeInTheDocument();
    expect(text.querySelector("pre, script")).toBeNull();
    expect(text).toHaveTextContent("<script>alert(1)</script>");
    expect(screen.queryByTestId("artifact-kind-select")).toBeNull();
  });

  it("opens other sites beside the report", async () => {
    await open();
    expect(screen.getByRole("link", { name: "ledger" })).toHaveAttribute(
      "target",
      "_blank"
    );
  });

  it("folds the checking record of a plan, and nothing of another kind", async () => {
    const body = `> **Status: SHIPPED 2026-12-01.**\n> Vetted-by: subagent 2026-12-02\n> Checks: ${"routes ".repeat(50)}\n\n## Why\n\nText.`;
    const { unmount } = render(
      <ArtifactReader
        detail={detail({ kind: "plan", body })}
        inRow
        onShowRecord={vi.fn()}
        onClose={onClose}
      />
    );
    expect(screen.getByTestId("plan-text-record")).toBeInTheDocument();
    unmount();
    await open({ body });
    expect(screen.queryByTestId("plan-text-record")).toBeNull();
    expect(screen.getByText(/Vetted-by/)).toBeVisible();
  });

  it("starts at its top when another document follows", async () => {
    const props = {
      fetchDetail: vi.fn(async (id: string) => detail({ id })),
      correctKind: vi.fn(),
      onOpenArtifact: vi.fn(),
      onClose,
      textFirst: true,
      inRow: true,
    };
    const { rerender } = render(
      <ArtifactDetailPanel artifactId="r-1" {...props} />
    );
    (await screen.findByTestId("artifact-reader-text")).scrollTop = 500;
    rerender(<ArtifactDetailPanel artifactId="r-2" {...props} />);
    await waitFor(() => expect(props.fetchDetail).toHaveBeenCalledWith("r-2"));
    await waitFor(() =>
      expect(screen.getByTestId("artifact-reader-text").scrollTop).toBe(0)
    );
  });

  it("opens on the record when asked to", async () => {
    render(
      <ArtifactDetailPanel
        artifactId="r-1"
        fetchDetail={vi.fn().mockResolvedValue(detail())}
        correctKind={vi.fn()}
        onOpenArtifact={vi.fn()}
        onClose={onClose}
        textFirst
        recordFirst
        inRow
      />
    );
    expect(await screen.findByTestId("artifact-kind-select")).toBeVisible();
  });

  it("moves to the heading a link inside the page names", async () => {
    const text = await open();
    const heading = screen.getByRole("heading", {
      name: "How this page counted",
    });
    heading.getBoundingClientRect = () => ({ top: 900 }) as DOMRect;
    text.getBoundingClientRect = () => ({ top: 100 }) as DOMRect;
    heading.scrollIntoView = vi.fn();
    fireEvent.click(screen.getByRole("link", { name: "counted" }));
    expect(heading).toHaveFocus();
    expect(text.scrollTop).toBe(788);
    expect(heading.scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
  });

  it.each([
    [700, "start"],
    [100, "nearest"],
  ])("moves its row up only for a text at %i px", async (top, block) => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
      top,
    } as DOMRect);
    const moved = vi.fn();
    Element.prototype.scrollIntoView = moved;
    render(
      <div data-row-key="r">
        <button data-console-row="">row</button>
        <ArtifactDetailPanel
          artifactId="r-1"
          fetchDetail={vi.fn().mockResolvedValue(detail())}
          correctKind={vi.fn()}
          onOpenArtifact={vi.fn()}
          onClose={onClose}
          textFirst
          inRow
        />
      </div>
    );
    await screen.findByTestId("artifact-reader-text");
    await waitFor(() => expect(moved).toHaveBeenCalledWith({ block }));
    vi.restoreAllMocks();
  });

  it("names itself and comes into view when it has no row", async () => {
    await open({}, false);
    expect(
      screen.getByRole("heading", { name: "Return digest — latest" })
    ).toBeInTheDocument();
    expect(scrolled).toHaveBeenCalled();
  });

  it("shows the full record and comes back to the text", async () => {
    await open();
    fireEvent.click(screen.getByTestId("artifact-reader-record"));
    expect(screen.getByTestId("artifact-kind-select")).toBeInTheDocument();
    expect(screen.getByTestId("artifact-body")).toHaveTextContent(
      "**Waiting on you:**"
    );
    fireEvent.click(screen.getByTestId("artifact-detail-back-to-text"));
    expect(screen.getByTestId("artifact-reader-text")).toBeInTheDocument();
  });

  it("copies the text as it was written", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    await open();
    fireEvent.click(screen.getByTestId("artifact-reader-copy"));
    expect(writeText).toHaveBeenCalledWith(BODY);
    vi.unstubAllGlobals();
  });

  it("says that a document is empty", async () => {
    expect(await open({ body: "" })).toHaveTextContent("has no text");
  });

  it("closes", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

it("spells an anchor as GitHub does", () => {
  expect(headingAnchor("Reached you, though policy may answer it")).toBe(
    "reached-you-though-policy-may-answer-it"
  );
});
