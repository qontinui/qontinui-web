import { describe, expect, it, vi } from "vitest";
import { loadRoute, verdictOf } from "./smoke-verdict";

type Page = Parameters<typeof loadRoute>[0];

/** A page whose successive navigations answer these statuses, or throw. */
function pageAnswering(...answers: (number | null | Error)[]) {
  const goto = vi.fn(async () => {
    const answer = answers.shift();
    if (answer instanceof Error) throw answer;
    return typeof answer === "number" ? { status: () => answer } : null;
  });
  return { page: { goto } as unknown as Page, goto };
}

describe("loadRoute", () => {
  it.each([
    ["a timeout", new Error("Timeout 30000ms exceeded")],
    ["an edge refusal", 403],
    ["no response", null],
  ])("tries once more after %s", async (_, failure) => {
    const { page, goto } = pageAnswering(failure, 200);
    const beforeRetry = vi.fn();
    expect(await loadRoute(page, "https://x.test/", beforeRetry)).toEqual({
      kind: "loaded",
    });
    expect(goto).toHaveBeenCalledTimes(2);
    expect(beforeRetry).toHaveBeenCalledTimes(1);
  });

  it("gives up after the second failure", async () => {
    const { page, goto } = pageAnswering(
      new Error("reset"),
      new Error("reset")
    );
    expect(await loadRoute(page, "https://x.test/", () => {})).toEqual({
      kind: "not-loaded",
      reason: "reset",
    });
    expect(goto).toHaveBeenCalledTimes(2);
  });

  it("reports a 404 as not found", async () => {
    const { page } = pageAnswering(404);
    expect(await loadRoute(page, "https://x.test/", () => {})).toEqual({
      kind: "not-found",
    });
  });

  it("counts a 5xx as loaded, because the listener records it", async () => {
    const { page, goto } = pageAnswering(502);
    expect(await loadRoute(page, "https://x.test/", () => {})).toEqual({
      kind: "loaded",
    });
    expect(goto).toHaveBeenCalledTimes(1);
  });
});

describe("verdictOf", () => {
  it.each([
    [0, 0, "clean"],
    [0, 1, "harness"],
    [1, 0, "finding"],
    [1, 6, "finding"],
  ] as const)(
    "%i findings, %i unchecked routes: %s",
    (findings, unchecked, want) => {
      expect(verdictOf(findings, unchecked)).toBe(want);
    }
  );
});
