import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { entry } from "../__fixtures__/documents";
import type { DocumentView } from "../_hooks/useOverlordDocument";
import {
  COMMENTS_DOCUMENT,
  RULES_DOCUMENT,
  type OverlordDocument,
} from "../_lib/ruleModel";
import { ReadState } from "./ReadState";

const refresh = vi.fn(async () => undefined);
type View = Pick<DocumentView, "state" | "error" | "entries" | "refresh">;
const READ: View = {
  state: "ready",
  error: null,
  entries: [entry("a")],
  refresh,
};

const VIEWS: Record<string, View> = {
  loading: { ...READ, state: "loading", entries: [] },
  failed: { ...READ, state: "failed", error: "coord is busy", entries: [] },
  stale: { ...READ, error: "coord is busy" },
  absent: { ...READ, state: "absent", entries: [] },
  none: { ...READ, entries: [] },
};

function show(view: View, document: OverlordDocument = RULES_DOCUMENT) {
  const { unmount } = render(
    <ReadState document={document} view={view}>
      <p>the page</p>
    </ReadState>
  );
  const line = screen.queryByTestId("overlord-read-state");
  const shown = {
    which: line?.getAttribute("data-state") ?? null,
    text: line?.querySelector("p")?.textContent ?? "",
    page: screen.queryByText("the page") !== null,
    again: screen.queryByTestId("overlord-read-again") !== null,
  };
  unmount();
  return shown;
}

describe("ReadState", () => {
  it("shows the page alone once the document was read", () => {
    expect(show(READ)).toEqual({
      which: null,
      text: "",
      page: true,
      again: false,
    });
  });

  it("says something else for each thing it can know, on both pages", () => {
    const both = [RULES_DOCUMENT, COMMENTS_DOCUMENT] as const;
    const texts = both.flatMap((document) =>
      Object.entries(VIEWS).map(([which, view]) => {
        const shown = show(view, document);
        expect(shown.which).toBe(which);
        return shown.text;
      })
    );
    expect(texts.every((text) => text.length > 10)).toBe(true);
    expect(new Set(texts).size).toBe(texts.length);
  });

  it("never calls a failed read an empty document", () => {
    for (const which of ["failed", "stale"] as const) {
      const shown = show(VIEWS[which] as View);
      expect(shown.text).toContain("could not be read");
      expect(shown.again).toBe(true);
    }
    expect(show(VIEWS.none as View)).toMatchObject({
      text: "There are no rules yet. Until you add one, the overlord works by the text of its commands.",
      again: false,
    });
  });

  it("keeps the page while older entries are shown, or none exist yet", () => {
    const shownOn = Object.entries(VIEWS)
      .filter(([, view]) => show(view).page)
      .map(([which]) => which);
    expect(shownOn).toEqual(["stale", "none"]);
  });

  it("reads again when asked, and shows why it failed", () => {
    render(
      <ReadState document={RULES_DOCUMENT} view={VIEWS.failed as View}>
        <p>the page</p>
      </ReadState>
    );
    expect(screen.getByText("coord is busy")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
