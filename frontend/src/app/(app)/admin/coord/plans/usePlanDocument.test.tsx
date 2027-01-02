import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
vi.mock("@/services/service-factory", () => ({
  httpClient: { get: (url: string) => get(url) },
}));

import { usePlanDocument } from "./usePlanDocument";

/** The library: which document answers to which question. */
const library = (found: {
  linked?: string;
  named?: string;
  /** The plan that the named one belongs to. */
  of?: string;
}) =>
  get.mockImplementation(async (url: string) => {
    const { pathname, searchParams } = new URL(url, "http://x");
    if (!searchParams.has("kind"))
      return { id: pathname.split("/").pop(), body: "text" };
    const id = searchParams.has("work_unit_slug") ? found.linked : found.named;
    return {
      items: id === undefined ? [] : [{ id, work_unit_slug: found.of ?? null }],
    };
  });

const documentOf = async () => {
  const { result } = renderHook(() =>
    usePlanDocument({ artifactId: null, slug: "a-plan" })
  );
  await waitFor(() => expect(result.current.state).not.toBe("pending"));
  return result.current.state === "loaded"
    ? result.current.detail.id
    : result.current.state;
};

beforeEach(() => {
  get.mockReset();
});

describe("the document of a plan", () => {
  it("is the one that is linked to it, before one that only has its name", async () => {
    library({ linked: "linked", named: "named" });
    expect(await documentOf()).toBe("linked");
  });

  it("is the one with its name when none is linked", async () => {
    library({ named: "named" });
    expect(await documentOf()).toBe("named");
  });

  it("is not one with its name that belongs to another plan", async () => {
    library({ named: "named", of: "another-plan" });
    expect(await documentOf()).toBe("none");
    library({ named: "named", of: "a-plan" });
    expect(await documentOf()).toBe("named");
  });

  it("is its own one behind another plan's with the same name", async () => {
    get.mockImplementation(async (url: string) => {
      const { pathname, searchParams } = new URL(url, "http://x");
      if (!searchParams.has("kind"))
        return { id: pathname.split("/").pop(), body: "text" };
      if (searchParams.has("work_unit_slug")) return { items: [] };
      return {
        items: [
          { id: "theirs", work_unit_slug: "another-plan" },
          { id: "ours", work_unit_slug: null },
        ].slice(0, Number(searchParams.get("limit"))),
      };
    });
    expect(await documentOf()).toBe("ours");
  });

  it("stays when a later read fails, and is called late then", async () => {
    library({ linked: "linked" });
    const { result } = renderHook(() =>
      usePlanDocument({ artifactId: null, slug: "a-plan" })
    );
    await waitFor(() =>
      expect(result.current).toMatchObject({ state: "loaded", late: false })
    );
    get.mockRejectedValue(new Error("no answer"));
    await act(() => result.current.refresh());
    expect(result.current).toMatchObject({ state: "loaded", late: true });
  });

  it("asks nothing more once the page was left", async () => {
    let answer: (found: { items: [] }) => void = () => {};
    get.mockImplementation(() => new Promise((done) => (answer = done)));
    const { unmount } = renderHook(() =>
      usePlanDocument({ artifactId: null, slug: "a-plan" })
    );
    unmount();
    await act(async () => answer({ items: [] }));
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("is none when the library holds neither", async () => {
    library({});
    expect(await documentOf()).toBe("none");
  });
});
