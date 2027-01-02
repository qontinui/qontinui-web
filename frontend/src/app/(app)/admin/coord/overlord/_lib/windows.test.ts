import { expect, it } from "vitest";
import { NOW, minutesAgo } from "../__fixtures__/activity";
import { windowFor } from "./windows";

const daysAgo = (days: number) => minutesAgo(days * 24 * 60);

it("grows to reach back to the last visit, and never shrinks the choice", () => {
  expect(windowFor(24, null, NOW, 720)).toBe(24);
  expect(windowFor(24, daysAgo(0.5), NOW, 720)).toBe(24);
  expect(windowFor(24, daysAgo(3), NOW, 720)).toBe(168);
  expect(windowFor(24, daysAgo(12), NOW, 720)).toBe(720);
  expect(windowFor(720, daysAgo(0.5), NOW, 720)).toBe(720);
});

it("stops at the longest window that can be read", () => {
  expect(windowFor(24, daysAgo(90), NOW, 720)).toBe(720);
  expect(windowFor(24, daysAgo(12), NOW, 168)).toBe(168);
  expect(windowFor(720, null, NOW, 168)).toBe(168);
});
