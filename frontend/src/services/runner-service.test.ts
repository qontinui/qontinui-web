import { describe, expect, it, vi } from "vitest";
import type { HttpClient } from "./http-client";
import { RunnerService } from "./runner-service";

function serviceReturning(rows: unknown[]) {
  const fetch = vi.fn(async () => new Response(JSON.stringify(rows)));
  return new RunnerService({ fetch } as unknown as HttpClient);
}

describe("RunnerService.getRunners", () => {
  it("carries the last primary connection as served", async () => {
    const last_primary_connection = {
      runner_version: "1.0.14",
      last_seen_at: "2026-12-30T10:00:00Z",
      connected: true,
    };
    const [row] = await serviceReturning([
      { id: "a", last_primary_connection },
    ]).getRunners();
    expect(row?.last_primary_connection).toEqual(last_primary_connection);
  });

  it("reads an absent last primary connection as null", async () => {
    const [row] = await serviceReturning([{ id: "a" }]).getRunners();
    expect(row?.last_primary_connection).toBeNull();
  });
});
