import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useWide } from "./useWide";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a wide page", () => {
  it("stays wide when its own scroll bar takes some of the width", () => {
    let told: (entries: unknown[]) => void = () => {};
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(tell: typeof told) {
          told = tell;
        }
        observe() {}
        disconnect() {}
      }
    );
    const { result } = renderHook(() => useWide(1600));
    act(() => result.current.ref(document.createElement("div")));
    const at = (width: number) => {
      act(() => told([{ contentRect: { width } }]));
      return result.current.wide;
    };
    expect([1590, 1600, 1585, 1560, 1559, 1585].map(at)).toEqual([
      false,
      true,
      true,
      true,
      false,
      false,
    ]);
  });
});
