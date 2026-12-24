/**
 * Ask the Twin's handed-over draft: the sub-space drawer's "Ask the Twin about
 * this" passes a question through the page, and the box must TYPE it in (and
 * focus it) without asking it — the operator reviews and submits.
 *
 * The chat socket is not under test here, so `useChatWebSocket` is stubbed to
 * a connected, idle session; `createSession` / `sendMessage` are spies that
 * prove nothing was asked.
 */

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const chat = vi.hoisted(() => ({
  createSession: vi.fn(),
  sendMessage: vi.fn(),
  runnerId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" as string | null,
  /** Why there is no runner, while there is none. */
  reason: "no_runner" as string,
}));

vi.mock("@/contexts/active-runner-context", () => ({
  useDispatchTarget: () => ({
    runnerId: chat.runnerId,
    reason: chat.runnerId === null ? chat.reason : "resolved",
    message: "No runner is connected.",
  }),
}));
vi.mock("@qontinui/ui-bridge/react", () => ({
  useUIElement: () => ({ ref: () => {} }),
}));
vi.mock("@/hooks/useChatWebSocket", () => ({
  useChatWebSocket: () => ({
    isConnected: true,
    sessionState: "disconnected",
    sessionError: null,
    messages: [],
    streamingContent: "",
    createSession: chat.createSession,
    sendMessage: chat.sendMessage,
  }),
}));

import { AskTheTwin } from "./AskTheTwin";

const PLACEHOLDER = "Ask a question about the digital twin…";

beforeEach(() => {
  chat.createSession.mockReset();
  chat.sendMessage.mockReset();
  chat.runnerId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  chat.reason = "no_runner";
});

describe("AskTheTwin draft", () => {
  it("types a handed-over question into the box, focuses it and does not ask it", async () => {
    const applied = vi.fn();
    render(
      <AskTheTwin draft="What do the gates observe?" onDraftApplied={applied} />
    );

    const box = screen.getByPlaceholderText(PLACEHOLDER) as HTMLTextAreaElement;
    await waitFor(() => expect(box.value).toBe("What do the gates observe?"));
    expect(document.activeElement).toBe(box);
    expect(applied).toHaveBeenCalledTimes(1);
    expect(chat.createSession).not.toHaveBeenCalled();
    expect(chat.sendMessage).not.toHaveBeenCalled();
  });

  it("replaces what was typed when a new draft arrives, and leaves it when the draft clears", async () => {
    const { rerender } = render(<AskTheTwin draft="first" />);
    const box = screen.getByPlaceholderText(PLACEHOLDER) as HTMLTextAreaElement;
    await waitFor(() => expect(box.value).toBe("first"));

    rerender(<AskTheTwin draft={null} />);
    expect(box.value).toBe("first");

    rerender(<AskTheTwin draft="second" />);
    await waitFor(() => expect(box.value).toBe("second"));
  });

  it("renders an empty box with no draft", () => {
    render(<AskTheTwin />);
    expect(
      (screen.getByPlaceholderText(PLACEHOLDER) as HTMLTextAreaElement).value
    ).toBe("");
  });

  it("keeps and shows a handed-over question while no runner can take it", async () => {
    chat.runnerId = null;
    const applied = vi.fn();
    render(
      <AskTheTwin draft="What do the gates observe?" onDraftApplied={applied} />
    );

    expect(
      (await screen.findByTestId("ask-the-twin-kept-question")).textContent
    ).toContain("What do the gates observe?");
    expect(applied).toHaveBeenCalledTimes(1);
  });

  it("does not steal focus later when a runner connects after the draft", async () => {
    chat.runnerId = null;
    const { rerender } = render(<AskTheTwin draft="later" />);
    await screen.findByTestId("ask-the-twin-kept-question");
    rerender(<AskTheTwin draft={null} />);

    chat.runnerId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    rerender(<AskTheTwin draft={null} />);
    const box = screen.getByPlaceholderText(PLACEHOLDER) as HTMLTextAreaElement;
    expect(box.value).toBe("later");
    expect(document.activeElement).not.toBe(box);
  });
});

describe("AskTheTwin's request to come to it (the page's Ask the Twin control)", () => {
  const DESK = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  /** Which element each `scrollIntoView` call was made on. */
  let scrolled: Element[];

  /** Puts back what a test took out of the page. */
  const cleanups: (() => void)[] = [];
  afterEach(() => {
    for (const restore of cleanups.splice(0)) restore();
  });

  beforeEach(() => {
    scrolled = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
  });

  /** The panel beside another control, as on the page. */
  const beside = (focusRequested: boolean, onFocusHandled?: () => void) => (
    <>
      <button type="button">elsewhere</button>
      <AskTheTwin
        focusRequested={focusRequested}
        onFocusHandled={onFocusHandled}
      />
    </>
  );

  it("focuses the box and brings it into view, keeping what was typed, each time it is asked", async () => {
    const user = userEvent.setup();
    const handled = vi.fn();
    const { rerender } = render(beside(false, handled));
    const box = screen.getByPlaceholderText(PLACEHOLDER);
    // Opening the tab by hand asks for nothing and focuses nothing.
    expect(document.activeElement).toBe(document.body);
    await user.type(box, "half a question");

    for (const times of [1, 2]) {
      await user.click(screen.getByRole("button", { name: "elsewhere" }));
      scrolled = [];
      rerender(beside(true, handled));
      expect(document.activeElement).toBe(box);
      expect(scrolled).toEqual([box]);
      expect(handled).toHaveBeenCalledTimes(times);
      rerender(beside(false, handled));
    }
    expect(box).toHaveValue("half a question");
    expect(chat.createSession).not.toHaveBeenCalled();
    expect(chat.sendMessage).not.toHaveBeenCalled();
  });

  it("focuses the panel, whose notice says so, when no runner can take a question, and spends the request", () => {
    chat.runnerId = null;
    const { rerender } = render(beside(true));
    const panel = screen.getByTestId("ask-the-twin-panel");
    expect(document.activeElement).toBe(panel);
    expect(scrolled).toEqual([panel]);
    expect(panel).toContainElement(
      screen.getByTestId("ask-the-twin-no-runner")
    );

    // A runner that connects later takes no focus.
    rerender(beside(false));
    screen.getByRole("button", { name: "elsewhere" }).focus();
    chat.runnerId = DESK;
    rerender(beside(false));
    expect(document.activeElement).not.toBe(
      screen.getByPlaceholderText(PLACEHOLDER)
    );
  });

  for (const reason of ["list_loading", "resolving"]) {
    it(`comes into view at once and focuses the box when the choice settles (${reason})`, () => {
      chat.runnerId = null;
      chat.reason = reason;
      const { rerender } = render(beside(false));
      const elsewhere = screen.getByRole("button", { name: "elsewhere" });
      elsewhere.focus();
      rerender(beside(true));
      const panel = screen.getByTestId("ask-the-twin-panel");
      expect(scrolled).toEqual([panel]);
      expect(document.activeElement).toBe(elsewhere);
      // Not yet known is not "none".
      expect(panel).toHaveTextContent("Finding a runner");
      expect(screen.queryByTestId("ask-the-twin-no-runner")).toBeNull();

      rerender(beside(false));
      chat.runnerId = DESK;
      rerender(beside(false));
      expect(document.activeElement).toBe(
        screen.getByPlaceholderText(PLACEHOLDER)
      );
    });
  }

  it("leaves the focus alone if it moved while the runner was being chosen", () => {
    chat.runnerId = null;
    chat.reason = "resolving";
    const { rerender } = render(beside(true));
    rerender(beside(false));
    const elsewhere = screen.getByRole("button", { name: "elsewhere" });
    elsewhere.focus();
    chat.runnerId = DESK;
    rerender(beside(false));
    expect(document.activeElement).toBe(elsewhere);
  });

  describe("while the runner is being chosen", () => {
    /** Ask from "elsewhere", let `meanwhile` happen, then let the choice settle. */
    const settleAfter = (
      meanwhile: (pressed: HTMLElement, askAgain: () => void) => void
    ) => {
      chat.runnerId = null;
      chat.reason = "resolving";
      const { rerender } = render(beside(false));
      const pressed = screen.getByRole("button", { name: "elsewhere" });
      pressed.focus();
      rerender(beside(true));
      rerender(beside(false));
      scrolled = [];
      meanwhile(pressed, () => {
        rerender(beside(true));
        rerender(beside(false));
      });
      chat.runnerId = DESK;
      rerender(beside(false));
      return screen.getByPlaceholderText(PLACEHOLDER);
    };

    it("a press on a blank part of the page keeps the reader there", () => {
      settleAfter((pressed) => pressed.blur());
      expect(document.activeElement).toBe(document.body);
      expect(scrolled).toEqual([]);
    });

    const leaving: [string, () => Event][] = [
      ["the wheel", () => new Event("wheel")],
      ["touch", () => new Event("touchmove")],
      ["the scroll bar", () => new Event("pointerdown")],
      ["a key", () => new KeyboardEvent("keydown", { key: "PageDown" })],
      ["the space bar", () => new KeyboardEvent("keydown", { key: " " })],
    ];
    for (const [by, event] of leaving) {
      it(`scrolling away keeps the reader there (by ${by})`, () => {
        const box = settleAfter(() => window.dispatchEvent(event()));
        expect(document.activeElement).not.toBe(box);
        expect(scrolled).toEqual([]);
      });
    }

    it("a key that scrolls nothing does not count as moving on", () => {
      const box = settleAfter(() =>
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift" }))
      );
      expect(document.activeElement).toBe(box);
    });

    it("asking again after scrolling away is taken up afresh", () => {
      const box = settleAfter((_, askAgain) => {
        window.dispatchEvent(new Event("wheel"));
        askAgain();
        expect(scrolled).toEqual([screen.getByTestId("ask-the-twin-panel")]);
      });
      expect(document.activeElement).toBe(box);
    });

    it("says what came of the choice in the element that said it was being made", () => {
      chat.runnerId = null;
      chat.reason = "resolving";
      const { rerender } = render(beside(false));
      const status = screen.getByRole("status");
      expect(status).toHaveTextContent(/^Finding a runner/);
      expect(screen.queryByTestId("ask-the-twin-outcome")).toBeNull();
      expect(screen.getByRole("region")).toHaveAccessibleDescription(
        /^Finding a runner[^.]*…$/
      );
      chat.reason = "no_runner";
      rerender(beside(false));
      expect(screen.getByRole("status")).toBe(status);
      expect(status).toHaveTextContent(/^No runner can take a new question/);
    });

    it("the pressed control leaving the page does not count as moving on", () => {
      const box = settleAfter((pressed) => {
        // React still owns the node, so it goes back for the unmount.
        const parent = pressed.parentElement!;
        const next = pressed.nextSibling;
        pressed.remove();
        cleanups.push(() => parent.insertBefore(pressed, next));
      });
      expect(document.activeElement).toBe(box);
    });
  });

  it("does not say that no runner can when the read that would say so failed", () => {
    chat.runnerId = null;
    for (const reason of [
      "list_unavailable",
      "resolver_unavailable",
      "drain_unreadable",
      "unknown_outcome",
    ]) {
      chat.reason = reason;
      const { unmount } = render(beside(false));
      expect(screen.getByRole("status"), reason).toHaveTextContent(
        /^Whether a runner can take a new question is not known\.$/
      );
      unmount();
    }
  });

  it("names the panel it focuses, and describes it by the notice when there is no box", () => {
    const { unmount } = render(beside(false));
    expect(screen.getByRole("region", { name: "Ask the Twin" })).toBe(
      screen.getByTestId("ask-the-twin-panel")
    );
    unmount();
    chat.runnerId = null;
    render(beside(false));
    expect(
      screen.getByRole("region", { name: "Ask the Twin" })
    ).toHaveAccessibleDescription(
      "No runner can take a new question right now. No runner is connected."
    );
  });
});
