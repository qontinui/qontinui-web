import type { ReactNode } from "react";
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  PINNED_PAGE,
  testPageGuard,
} from "../../../prompt-documents/__fixtures__/pageWriteGuard";
import { PageWriteGuardContext } from "../../../prompt-documents/_hooks/usePageWriteGuardContext";
import { useAnswer } from "./useAnswer";

let guard = PINNED_PAGE;
const wrapper = ({ children }: { children: ReactNode }) => (
  <PageWriteGuardContext.Provider value={guard}>
    {children}
  </PageWriteGuardContext.Provider>
);

/** Asks about `first`; the test answers each question when it likes. */
function asking(first: string | null) {
  const open = new Map<string, (text: string) => void>();
  const { result, rerender } = renderHook(
    ({ about }) =>
      useAnswer(
        about,
        ({ tenant }) =>
          new Promise<string>((resolve) =>
            open.set(`${about} in ${tenant}`, resolve)
          )
      ),
    { wrapper, initialProps: { about: first } }
  );
  return {
    result,
    about: (next: string | null) => rerender({ about: next }),
    answer: (question: string, text: string) =>
      act(async () => open.get(question)?.(text)),
  };
}

const LOADING = { state: "loading", value: null, error: null };

beforeEach(() => {
  guard = PINNED_PAGE;
});

describe("useAnswer", () => {
  it("does not show the answer to the question before while the next is open", async () => {
    const { result, about, answer } = asking("one");
    await answer("one in t-page", "first");
    expect(result.current.value).toBe("first");
    about("two");
    expect(result.current).toMatchObject(LOADING);
  });

  it("keeps its answer when the question before is answered late", async () => {
    const { result, about, answer } = asking("one");
    about("two");
    await answer("two in t-page", "second");
    await answer("one in t-page", "first");
    expect(result.current.value).toBe("second");
  });

  it("asks anew when the page turns to another project", async () => {
    const { result, about, answer } = asking("one");
    await answer("one in t-page", "first");
    guard = testPageGuard({ pin: { tenant: "t-other" } });
    about("one");
    expect(result.current).toMatchObject(LOADING);
    await answer("one in t-other", "theirs");
    expect(result.current.value).toBe("theirs");
  });

  it("asks the same again when told to, and keeps what is known until then", async () => {
    const ask = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error("coord is busy"))
      .mockResolvedValueOnce("first")
      .mockResolvedValueOnce("second");
    const { result } = renderHook(() => useAnswer("one", ask), { wrapper });
    await act(async () => {});
    expect(result.current).toMatchObject({
      state: "failed",
      error: "coord is busy",
    });
    await act(() => result.current.again());
    expect(result.current).toMatchObject({ state: "ready", value: "first" });

    let asked = Promise.resolve();
    act(() => void (asked = result.current.again()));
    expect(result.current.value).toBe("first");
    await act(() => asked);
    expect(result.current.value).toBe("second");
  });

  it("asks nothing without a question, also when told to", async () => {
    const ask = vi.fn(async () => "an answer");
    const { result } = renderHook(() => useAnswer(null, ask), { wrapper });
    await act(() => result.current.again());
    expect(result.current).toMatchObject({ state: "idle", value: null });
    expect(ask).not.toHaveBeenCalled();
  });
});
