import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
vi.mock("@/services/service-factory", () => ({
  httpClient: { get: (url: string) => get(url) },
}));

import { usePlanDocument } from "./usePlanDocument";

/** The library: which document answers to which question. */
const library = (found: { linked?: string; named?: string }) =>
  get.mockImplementation(async (url: string) => {
    const { pathname, searchParams } = new URL(url, "http://x");
    if (!searchParams.has("kind"))
      return { id: pathname.split("/").pop(), body: "text" };
    const id = searchParams.has("work_unit_slug") ? found.linked : found.named;
    return { items: id === undefined ? [] : [{ id }] };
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

  it("is none when the library holds neither", async () => {
    library({});
    expect(await documentOf()).toBe("none");
  });
});
