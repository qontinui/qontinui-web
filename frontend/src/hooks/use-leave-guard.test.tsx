import { cleanup, render } from "@testing-library/react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { useRouter } from "next/navigation";
import { StrictMode, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  guardUnload,
  leaveUnasked,
  mayLeave,
  useGuardedRouter,
  useLeaveGuard,
} from "./use-leave-guard";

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

  it("asks on Back, and staying puts the guard entry back", () => {
    render(<Guarded active message="You have unsaved changes." />);
    confirm.mockReturnValue(false);
    pressBack();
    expect(confirm).toHaveBeenCalledWith("You have unsaved changes.");
    expect(back).not.toHaveBeenCalled();
    expect(push).toHaveBeenCalledTimes(2);
    expect(window.history.state).toMatchObject({ [MARK]: true });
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

describe("the leave guard with a dialog of the page's own", () => {
  let go: ReturnType<typeof vi.spyOn>;
  let answer: (leave: boolean) => void;
  const ask = vi.fn(
    () => new Promise<boolean>((resolve) => (answer = resolve))
  );
  const navigate = vi.fn();
  const options = {
    ask,
    navigate,
    staysHere: (url: URL) => url.pathname.startsWith("/overview/team"),
  };
  function WithDialog() {
    useLeaveGuard(true, "unused", options);
    return null;
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  beforeEach(() => {
    vi.clearAllMocks();
    go = vi.spyOn(window.history, "go").mockImplementation(() => {});
  });

  it("holds Back until the answer, then passes both entries", async () => {
    render(<WithDialog />);
    pressBack();
    pressBack();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();
    expect(window.history.state).toMatchObject({ [MARK]: true });
    expect(go).not.toHaveBeenCalled();
    answer(true);
    await settle();
    expect(go).toHaveBeenCalledWith(-2);
  });

  it("stays on Back when the answer is to stay", async () => {
    render(<WithDialog />);
    pressBack();
    answer(false);
    await settle();
    expect(go).not.toHaveBeenCalled();
    expect(window.history.state).toMatchObject({ [MARK]: true });
  });

  it("follows a link only after the answer, and lets a safe one through", async () => {
    render(<WithDialog />);
    const click = (href: string) => {
      const link = document.createElement("a");
      link.href = href;
      document.body.appendChild(link);
      const event = new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
      });
      link.dispatchEvent(event);
      link.remove();
      return event;
    };
    click("/overview/team");
    expect(ask).not.toHaveBeenCalled();
    expect(click("/library?a=1#b").defaultPrevented).toBe(true);
    expect(navigate).not.toHaveBeenCalled();
    answer(true);
    await settle();
    expect(navigate).toHaveBeenCalledWith("/library?a=1#b");
  });
});

describe("the leave guard on a button's way out", () => {
  const real = {
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    refresh: vi.fn(),
    prefetch: vi.fn(),
  } as unknown as NonNullable<React.ContextType<typeof AppRouterContext>>;
  let router: ReturnType<typeof useRouter>;
  /** The guarded router above, a button that uses it below. */
  function Shell({ children }: { children: ReactNode }) {
    return (
      <AppRouterContext.Provider value={useGuardedRouter()}>
        {children}
      </AppRouterContext.Provider>
    );
  }
  function Button() {
    router = useRouter();
    return null;
  }
  const show = (guarded: ReactNode) =>
    render(
      <AppRouterContext.Provider value={real}>
        <Shell>
          <Button />
          {guarded}
        </Shell>
      </AppRouterContext.Provider>
    );
  beforeEach(() => {
    vi.mocked(real.push).mockClear();
    vi.mocked(real.replace).mockClear();
  });

  it.each(["push", "replace"] as const)("asks on %s", (way) => {
    show(<Guarded active message="Unsaved." />);
    confirm.mockReturnValue(false);
    router[way]("/overview");
    expect(confirm).toHaveBeenCalledWith("Unsaved.");
    expect(real[way]).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    router[way]("/overview", { scroll: false });
    expect(real[way]).toHaveBeenCalledWith("/overview", { scroll: false });
  });

  it("asks nothing without unsaved work, or on the page's own address", () => {
    const { unmount } = show(<Guarded active={false} />);
    router.push("/overview");
    unmount();
    show(<Guarded active />);
    router.replace("/overview/team/edit?tab=2");
    leaveUnasked(() => router.push("/login"));
    expect(confirm).not.toHaveBeenCalled();
    expect(real.push).toHaveBeenCalledTimes(2);
    expect(real.replace).toHaveBeenCalledTimes(1);
  });

  it("asks in the page's own way, once", async () => {
    const ask = vi.fn(async () => false);
    const options = {
      ask,
      navigate: (href: string) => router.push(href),
      staysHere: (url: URL) => url.pathname.startsWith("/overview/"),
    };
    function Page() {
      useLeaveGuard(true, "Leave?", options);
      return null;
    }
    show(<Page />);
    router.push("/overview/team");
    expect(ask).not.toHaveBeenCalled();
    router.push("/build");
    await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
    expect(real.push).toHaveBeenCalledTimes(1);
    expect(await mayLeave()).toBe(false);

    ask.mockResolvedValue(true);
    router.push("/build");
    await vi.waitFor(() =>
      expect(real.push).toHaveBeenCalledWith("/build", undefined)
    );
    expect(ask).toHaveBeenCalledTimes(3);
    expect(confirm).not.toHaveBeenCalled();
  });
});

it("closing the tab and signing out ask on every page while edits wait elsewhere", async () => {
  let unsaved = true;
  guardUnload(() => unsaved);
  const close = () => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  expect(close()).toBe(true);
  confirm.mockReturnValue(false);
  expect(await mayLeave()).toBe(false);
  unsaved = false;
  expect(close()).toBe(false);
  expect(await mayLeave()).toBe(true);
  expect(confirm).toHaveBeenCalledTimes(1);
});
