import { afterEach, expect, it, vi } from "vitest";
import { NOW, decisionId } from "../__fixtures__/activity";
import { keepStarted, startedLooks } from "./startedLooks";
import { DAY } from "./words";

const LOOK = { state: "started", agent: "a-7" } as const;

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

it("keeps a started look for a day, each project for itself", () => {
  keepStarted("one", decisionId(1), LOOK, NOW);
  keepStarted("one", decisionId(2), { state: "perhaps" }, NOW + DAY / 2);
  const looks = (project: string, now: number) =>
    Object.keys(startedLooks(project, now));
  expect(startedLooks("one", NOW)[decisionId(1)]?.look).toEqual(LOOK);
  expect(looks("one", NOW + DAY - 1)).toEqual([decisionId(1), decisionId(2)]);
  expect(looks("one", NOW + DAY)).toEqual([decisionId(2)]);
  expect(looks("another", NOW)).toEqual([]);
});

it("does without a storage that is closed or holds something else", () => {
  window.localStorage.setItem("qontinui.overlord.looks:one", "not a list");
  expect(startedLooks("one", NOW)).toEqual({});
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("The storage is closed.");
  });
  expect(() => keepStarted("one", decisionId(1), LOOK, NOW)).not.toThrow();
});
