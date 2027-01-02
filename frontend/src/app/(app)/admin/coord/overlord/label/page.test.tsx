import { beforeEach, describe, expect, it, vi } from "vitest";

const redirect = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ redirect }));

import OverlordLabelPage from "./page";

const openedWith = async (
  query: Record<string, string | string[] | undefined>
) => {
  await OverlordLabelPage({ searchParams: Promise.resolve(query) });
  return redirect.mock.calls[0]?.[0];
};

beforeEach(() => redirect.mockClear());

describe("/admin/coord/overlord/label", () => {
  it("opens the decision that an old link names", async () => {
    expect(await openedWith({ intervention_id: "id with/slash" })).toBe(
      "/admin/coord/overlord?decision=id%20with%2Fslash"
    );
  });

  it("opens the page when the link names none", async () => {
    expect(await openedWith({})).toBe("/admin/coord/overlord");
    redirect.mockClear();
    expect(await openedWith({ intervention_id: "" })).toBe(
      "/admin/coord/overlord"
    );
  });
});
