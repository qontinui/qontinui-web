import { describe, expect, it, vi } from "vitest";
import type { HttpClient } from "./http-client";
import { ProjectService } from "./project-service";

describe("ProjectService.importConfiguration", () => {
  it("sends the configuration and merge to the project's import door", async () => {
    const answer = { success: true, message: "Imported", project_id: "p1" };
    const fetch = vi.fn().mockResolvedValue(Response.json(answer));
    const service = new ProjectService({ fetch } as unknown as HttpClient);

    const result = await service.importConfiguration(
      "p1",
      { states: [] },
      true
    );

    expect(result).toEqual(answer);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toMatch(/\/api\/v1\/projects\/p1\/import$/);
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({
      configuration: { states: [] },
      merge: true,
    });
  });
});
