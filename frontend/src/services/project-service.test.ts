/**
 * A refused project save or delete says why.
 *
 * The API refuses with a sentence: 409 when other rows still depend on the
 * project, 423 when another user holds its lock. `ProjectService` must carry
 * that sentence into the error the page shows.
 */

import { describe, expect, it, vi } from "vitest";

import type { HttpClient } from "./http-client";
import { ProjectService } from "./project-service";

const PROJECT_ID = "550e8400-e29b-41d4-a716-446655440000";

function serviceAnswering(status: number, body: string): ProjectService {
  const fetch = vi.fn(async () => new Response(body, { status }));
  return new ProjectService({ fetch } as unknown as HttpClient);
}

const LOCKED = JSON.stringify({
  error: "RESOURCE_LOCKED",
  message: "Project is currently locked by another user",
  lock_info: { locked_by: "user@example.com" },
});

const DEPENDENTS =
  "Project was not deleted: rows in ai_prompt_templates still depend on it. Nothing was removed.";

describe("ProjectService refusals", () => {
  it("says a delete was refused because another user holds the lock", async () => {
    await expect(
      serviceAnswering(423, LOCKED).deleteProject(PROJECT_ID)
    ).rejects.toThrow(
      "Failed to delete project: Project is currently locked by another user"
    );
  });

  it("says which rows block a delete", async () => {
    const body = JSON.stringify({ error: "CONFLICT", message: DEPENDENTS });
    await expect(
      serviceAnswering(409, body).deleteProject(PROJECT_ID)
    ).rejects.toThrow(DEPENDENTS);
  });

  it("says an update was refused because another user holds the lock", async () => {
    await expect(
      serviceAnswering(423, LOCKED).updateProject(PROJECT_ID, { name: "New" })
    ).rejects.toThrow(
      "Failed to update project: Project is currently locked by another user"
    );
  });

  it("names the status when the answer is not readable", async () => {
    await expect(
      serviceAnswering(502, "<html>Bad gateway</html>").deleteProject(
        PROJECT_ID
      )
    ).rejects.toThrow("Failed to delete project: HTTP 502");
  });
});
