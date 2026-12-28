/**
 * The sub-space drawer gives the focus back to what opened it. It has no
 * `DialogTrigger`, so Radix returns the focus nowhere, and the keyboard's
 * place on a 70-cell page was lost on every close. The buttons that lead
 * elsewhere leave the focus where they lead. The Dialog is the real one;
 * `SubspaceDetail.navigation.test.tsx` stubs it.
 */

import { useEffect, useRef, useState } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ProbeAttempt } from "../_lib/probe-read";
import manifest from "../_lib/subspaces.manifest.json";
import { TwinNavigationContext } from "../_lib/twin-navigation";
import type { ResolvedSubspace, SubspaceManifestEntry } from "../_lib/types";

vi.mock("@qontinui/ui-bridge/react", () => ({
  useUIElement: () => ({ ref: () => {} }),
}));
vi.mock("../_hooks/useSubspaceRaw", () => ({
  useSubspaceRaw: () => ({
    data: undefined,
    isLoading: false,
    isError: false,
    error: null,
  }),
}));

import { SubspaceDetail } from "./SubspaceDetail";

const PROBE: ProbeAttempt = {
  failed: false,
  refreshFailed: false,
  error: null,
  degraded: null,
  unanswered: null,
  asOf: Date.parse("2026-10-23T12:00:00Z"),
  failedAt: null,
};

/** `gates`: a row with an "Ask the Twin about this" button. */
const GATES: ResolvedSubspace = {
  ...(manifest.subspaces as SubspaceManifestEntry[]).find(
    (r) => r.id === "gates"
  )!,
  cellStatus: "interactive",
};

/**
 * A page with two cells, a fallback control and a question box. `askFocuses`
 * is false while the box cannot take the focus yet (no runner chosen).
 */
function Page({
  cellGoes = false,
  askFocuses = true,
}: {
  cellGoes?: boolean;
  askFocuses?: boolean;
}) {
  const [row, setRow] = useState<ResolvedSubspace | null>(null);
  const fallback = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLInputElement>(null);
  // As the page does: the box takes the focus once the question is in it.
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    if (asked && askFocuses) box.current?.focus();
  }, [asked, askFocuses]);
  return (
    <TwinNavigationContext.Provider
      value={{ askTheTwin: () => setAsked(true), openTab: () => {} }}
    >
      <button ref={fallback}>all parts</button>
      <button>first cell</button>
      {!(cellGoes && row) && (
        <button onClick={() => setRow(GATES)}>second cell</button>
      )}
      <input ref={box} aria-label="question" />
      <SubspaceDetail
        row={row}
        probe={PROBE}
        onOpenChange={(open) => !open && setRow(null)}
        fallbackFocusRef={fallback}
      />
    </TwinNavigationContext.Provider>
  );
}

const closed = () =>
  waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

describe("the sub-space drawer's focus", () => {
  it("returns to the cell that opened it, each time", async () => {
    const user = userEvent.setup();
    render(<Page />);
    for (let i = 0; i < 2; i += 1) {
      await user.click(screen.getByRole("button", { name: "second cell" }));
      await screen.findByRole("dialog");
      await user.keyboard("{Escape}");
      await closed();
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "second cell" })
        ).toHaveFocus()
      );
    }
  });

  it("goes to the fallback when what opened it has left the page", async () => {
    const user = userEvent.setup();
    render(<Page cellGoes />);
    await user.click(screen.getByRole("button", { name: "second cell" }));
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    await closed();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "all parts" })).toHaveFocus()
    );
  });

  it("stays where a button of the drawer led it", async () => {
    const user = userEvent.setup();
    render(<Page />);
    await user.click(screen.getByRole("button", { name: "second cell" }));
    await user.click(
      await screen.findByRole("button", { name: /ask the twin about this/i })
    );
    await closed();
    // Radix hands the focus back in a timer after the close.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByRole("textbox", { name: "question" })).toHaveFocus();
  });

  it("does not go back to the cell when where a button led has no focus yet", async () => {
    const user = userEvent.setup();
    render(<Page askFocuses={false} />);
    await user.click(screen.getByRole("button", { name: "second cell" }));
    await user.click(
      await screen.findByRole("button", { name: /ask the twin about this/i })
    );
    await closed();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(document.body).toHaveFocus();
  });
});
