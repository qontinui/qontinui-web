/**
 * `CollapsiblePanel` — a close request while `forceOpen` is true is ignored
 * and never persisted.
 *
 * The render ORs `forceOpen` into `open`, so a close click during a forced
 * open changed nothing visible — but it used to write "0" to `storageKey`,
 * silently collapsing the panel on the operator's next visit.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { CollapsiblePanel } from "./CollapsiblePanel";

const KEY = "collapsible-panel-test";

function panel(forceOpen: boolean) {
  return (
    <CollapsiblePanel
      title="Retired"
      storageKey={KEY}
      defaultOpen={false}
      forceOpen={forceOpen}
      data-testid="panel"
    >
      <p data-testid="panel-body">body</p>
    </CollapsiblePanel>
  );
}

const trigger = () => screen.getByRole("button", { name: /Retired/ });

beforeEach(() => {
  window.localStorage.clear();
});

describe("CollapsiblePanel forceOpen", () => {
  it("ignores a close request while forced open, and persists nothing", () => {
    const { rerender } = render(panel(true));
    expect(screen.getByTestId("panel-body")).toBeInTheDocument();

    fireEvent.click(trigger());

    expect(screen.getByTestId("panel-body")).toBeInTheDocument();
    expect(window.localStorage.getItem(KEY)).toBeNull();

    // The caller lets go: the latched open survives, because the ignored
    // close never reached state either.
    rerender(panel(false));
    expect(screen.getByTestId("panel-body")).toBeInTheDocument();
  });

  it("closes and persists normally once no longer forced", () => {
    const { rerender } = render(panel(true));
    rerender(panel(false));

    fireEvent.click(trigger());

    expect(screen.queryByTestId("panel-body")).not.toBeInTheDocument();
    expect(window.localStorage.getItem(KEY)).toBe("0");
  });

  it('does not overwrite a stored "closed" merely by being forced open', () => {
    window.localStorage.setItem(KEY, "0");
    render(panel(true));
    expect(screen.getByTestId("panel-body")).toBeInTheDocument();
    expect(window.localStorage.getItem(KEY)).toBe("0");
  });
});

describe("CollapsiblePanel summaryWraps", () => {
  const head = (summaryWraps?: boolean) => {
    const { unmount } = render(
      <CollapsiblePanel
        title="Pull requests"
        summary={<span>10 landed, 3 closed without landing</span>}
        summaryWraps={summaryWraps}
        defaultOpen={false}
      >
        body
      </CollapsiblePanel>
    );
    const button = screen.getByRole("button", { name: /Pull requests/ });
    const summary = screen.getByText(/10 landed/);
    const seen = {
      wraps: button.className.split(" ").includes("flex-wrap"),
      direct: summary.parentElement === button,
      name: button.textContent,
    };
    unmount();
    return seen;
  };

  it("lets the closed line wrap only where it is asked to", () => {
    const name = "Pull requests10 landed, 3 closed without landing";
    expect(head(true)).toEqual({ wraps: true, direct: false, name });
    expect(head()).toEqual({ wraps: false, direct: true, name });
  });
});
