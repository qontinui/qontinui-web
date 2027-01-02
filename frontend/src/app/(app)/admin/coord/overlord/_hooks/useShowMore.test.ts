import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useShowMore } from "./useShowMore";

describe("useShowMore", () => {
  it("offers what is left, at most 50 at a time, and then nothing", () => {
    const { result } = renderHook(() => useShowMore(70, 8));
    expect(result.current).toMatchObject({
      shown: 8,
      label: "Show 50 more of 62",
    });
    act(() => result.current.more());
    expect(result.current).toMatchObject({
      shown: 58,
      label: "Show 12 more",
    });
    act(() => result.current.more());
    expect(result.current).toMatchObject({ shown: 70, label: null });
  });

  it("offers nothing when everything fits", () => {
    const { result } = renderHook(() => useShowMore(3, 8));
    expect(result.current).toMatchObject({ shown: 3, label: null });
  });
});
