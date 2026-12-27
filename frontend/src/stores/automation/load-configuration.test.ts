import { beforeEach, describe, expect, it } from "vitest";
import { resetStore, useAutomationStore } from "./index";

describe("loadConfiguration", () => {
  beforeEach(() => resetStore());

  it("loads a stored project that still holds schedules, and ignores them", async () => {
    await useAutomationStore.getState().loadConfiguration({
      name: "Old project",
      version: "2.0.0",
      workflows: [],
      states: [],
      transitions: [],
      images: [],
      screenshots: [{ id: "shot-1", name: "Login" }],
      schedules: [{ id: "schedule-1", name: "Nightly" }],
      executionRecords: [{ id: "record-1", scheduleId: "schedule-1" }],
      categories: ["Main"],
    });

    const state = useAutomationStore.getState();
    expect(state.screenshots.map((s) => s.id)).toEqual(["shot-1"]);
    expect(state).not.toHaveProperty("schedules");
    expect(state).not.toHaveProperty("executionRecords");
    expect(state.getConfiguration()).not.toHaveProperty("schedules");
  });
});
