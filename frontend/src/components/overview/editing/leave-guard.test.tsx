import { cleanup, render, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mayLeave, useLeaveGuard } from "./leave-guard";

function Guarded({
  active,
  message = "Leave?",
}: {
  active: boolean;
  message?: string;
}) {
  useLeaveGuard(active, message);
  return null;
}

const MARK = "__overviewLeaveGuard";

/** Back from the guard entry: the browser has already moved to the page's
 *  own entry (same URL, the router's state) when `popstate` fires. */
function pressBack(state: unknown = { router: true }) {
  window.dispatchEvent(new PopStateEvent("popstate", { state }));
}

let push: ReturnType<typeof vi.spyOn>;
let back: ReturnType<typeof vi.spyOn>;
let confirm: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  window.history.replaceState({ router: true }, "", "/overview/team/edit");
  push = vi.spyOn(window.history, "pushState");
  back = vi.spyOn(window.history, "back").mockImplementation(() => {});
  confirm = vi.spyOn(window, "confirm");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the leave guard on the browser's Back", () => {
  it("pushes no history entry while nothing is unsaved", () => {
    render(<Guarded active={false} />);
    expect(push).not.toHaveBeenCalled();
  });

  it("parks one guard entry, a copy of the router's, when armed", () => {
    const { rerender } = render(<Guarded active={false} />);
    rerender(<Guarded active />);
    rerender(<Guarded active message="Other words" />);
    expect(push).toHaveBeenCalledTimes(1);
    expect(window.history.state).toEqual({ router: true, [MARK]: true });
    expect(window.location.pathname).toBe("/overview/team/edit");
  });

  it("asks on Back, and staying brings back the address that was on screen, every time", async () => {
    back.mockRestore(); // The real history, with its real addresses.
    window.history.replaceState({ router: true }, "", "/rules?rule=first");
    render(<Guarded active message="You have unsaved changes." />);
    // The page changes its address as you go on, and the mark is lost with it.
    window.history.replaceState({ router: true }, "", "/rules?rule=second");
    const askedAt: string[] = [];
    confirm.mockImplementation(() => {
      askedAt.push(window.location.search);
      return false;
    });

    for (const times of [1, 2]) {
      window.history.back();
      await waitFor(() => expect(askedAt).toHaveLength(times));
      await waitFor(() => expect(window.location.search).toBe("?rule=second"));
    }
    expect(askedAt).toEqual(["?rule=first", "?rule=first"]);
    expect(confirm).toHaveBeenCalledWith("You have unsaved changes.");
  });

  it("asks on Back, and leaving finishes the trip", () => {
    render(<Guarded active />);
    confirm.mockReturnValue(true);
    pressBack();
    expect(back).toHaveBeenCalledTimes(1);
  });

  it("skips a spent guard entry without asking once the work is saved", () => {
    const { rerender } = render(<Guarded active />);
    rerender(<Guarded active={false} />);
    pressBack();
    expect(confirm).not.toHaveBeenCalled();
    expect(back).toHaveBeenCalledTimes(1);
  });

  it("does not try to stop a jump of several entries", () => {
    render(<Guarded active />);
    window.history.replaceState({ router: true }, "", "/overview");
    pressBack();
    expect(confirm).not.toHaveBeenCalled();
    expect(back).not.toHaveBeenCalled();
  });

  it("guards again after Forward onto its entry", () => {
    render(<Guarded active />);
    confirm.mockReturnValue(true);
    pressBack();
    pressBack({ router: true, [MARK]: true }); // Forward
    pressBack();
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it("asks once for two armed editors on one page", () => {
    render(
      <>
        <Guarded active message="First" />
        <Guarded active message="Second" />
      </>
    );
    expect(push).toHaveBeenCalledTimes(1);
    confirm.mockReturnValue(false);
    pressBack();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledWith("First");
  });

  it("knows a guard entry it arrives on, and does not push another", () => {
    window.history.replaceState(
      { router: true, [MARK]: true },
      "",
      "/overview/team/edit"
    );
    render(<Guarded active />);
    expect(push).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    pressBack();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(back).toHaveBeenCalledTimes(1);
  });

  it("parks one entry under StrictMode's double mount", () => {
    render(
      <StrictMode>
        <Guarded active />
      </StrictMode>
    );
    expect(push).toHaveBeenCalledTimes(1);
    confirm.mockReturnValue(false);
    pressBack();
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("puts its mark back when the router rewrites the entry", () => {
    const { rerender } = render(<Guarded active />);
    window.history.replaceState({ router: true }, "", "/overview/team/edit");
    rerender(<Guarded active message="Changed" />);
    expect(window.history.state).toEqual({ router: true, [MARK]: true });
  });

  it("does not ask again on unload once Back was confirmed", () => {
    render(<Guarded active />);
    confirm.mockReturnValue(true);
    pressBack();
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(false);
  });

  it("prompts on unload again when a confirmed Back went nowhere", () => {
    vi.useFakeTimers();
    try {
      render(<Guarded active />);
      confirm.mockReturnValue(true);
      pressBack(); // back() is a no-op here, as in a fresh tab
      vi.advanceTimersByTime(1000);
      const unload = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(unload);
      expect(unload.defaultPrevented).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops listening once unmounted", () => {
    const { unmount } = render(<Guarded active />);
    unmount();
    pressBack();
    expect(confirm).not.toHaveBeenCalled();
    expect(back).not.toHaveBeenCalled();
  });
});

describe("mayLeave, for code that leaves by itself", () => {
  const unload = () => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event;
  };

  it("asks nothing while nothing is unsaved", () => {
    render(<Guarded active={false} />);
    expect(mayLeave()).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("asks once, and the browser does not ask again about the same trip", () => {
    render(<Guarded active message="Lose it?" />);
    confirm.mockReturnValue(false);
    expect(mayLeave()).toBe(false);
    expect(unload().defaultPrevented).toBe(true);

    confirm.mockReturnValue(true);
    expect(mayLeave()).toBe(true);
    expect(unload().defaultPrevented).toBe(false);
    expect(confirm.mock.calls).toEqual([["Lose it?"], ["Lose it?"]]);
  });
});

describe("the leave guard on links and unload", () => {
  it("asks before an in-app link and cancels it on stay", () => {
    render(<Guarded active message="Sure?" />);
    const link = document.createElement("a");
    link.href = "/overview";
    document.body.appendChild(link);
    confirm.mockReturnValue(false);
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    link.dispatchEvent(click);
    expect(confirm).toHaveBeenCalledWith("Sure?");
    expect(click.defaultPrevented).toBe(true);
    link.remove();
  });

  it("lets a link to a place on the same page through", () => {
    render(<Guarded active />);
    const link = document.createElement("a");
    link.href = "#costs";
    document.body.appendChild(link);
    link.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true })
    );
    expect(confirm).not.toHaveBeenCalled();
    link.remove();
  });

  it("holds an unload only while armed", () => {
    const { rerender } = render(<Guarded active />);
    const armedUnload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(armedUnload);
    expect(armedUnload.defaultPrevented).toBe(true);
    rerender(<Guarded active={false} />);
    const idleUnload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(idleUnload);
    expect(idleUnload.defaultPrevented).toBe(false);
  });
});
