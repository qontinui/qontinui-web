import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const browser = vi.hoisted(() => ({
  /** What stands after the `?`; `null` while the server renders. */
  address: "" as string | null,
  chosenLast: null as string | null,
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () =>
    browser.address === null ? null : new URLSearchParams(browser.address),
}));
vi.mock("@/contexts/automation-context", () => ({
  useAutomation: () => ({ projectId: browser.chosenLast }),
}));

import { useActiveProjectId, withProject } from "./use-active-project-id";

beforeEach(() => {
  browser.address = "";
  browser.chosenLast = null;
});

const activeProject = () =>
  renderHook(() => useActiveProjectId()).result.current;

describe("useActiveProjectId", () => {
  it("is the project of the address, also when another was chosen last", () => {
    browser.address = "project=from-a-link";
    browser.chosenLast = "chosen-last";

    expect(activeProject()).toBe("from-a-link");
  });

  it.each(["", "project=", null])(
    "is the project chosen last when the address names none (%j)",
    (address) => {
      browser.address = address;
      browser.chosenLast = "chosen-last";

      expect(activeProject()).toBe("chosen-last");
    }
  );

  it("is null when no project is known", () => {
    expect(activeProject()).toBeNull();
  });
});

describe("withProject", () => {
  it("carries the project on", () => {
    expect(withProject("/testing/runs", "a&b")).toBe(
      "/testing/runs?project=a%26b"
    );
  });

  it("leaves the address alone when no project is known", () => {
    expect(withProject("/testing/runs", null)).toBe("/testing/runs");
  });
});
