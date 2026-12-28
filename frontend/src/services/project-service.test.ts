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

// Both bodies as `error_handler.py` serves them.
const LOCKED = JSON.stringify({
  lock_info: { locked_by: "user@example.com", resource_type: "project" },
  error: "RESOURCE_LOCKED",
  message: "Project is currently locked by another user",
  timestamp: 1767268800.5,
  path: `http://localhost:8000/api/v1/projects/${PROJECT_ID}`,
});

const DEPENDENTS =
  "Project was not deleted: rows in ai_prompt_templates still depend on it. Nothing was removed.";

const BLOCKED = JSON.stringify({
  error: "CONFLICT",
  message: DEPENDENTS,
  refusal: {
    code: "conflict",
    detail: DEPENDENTS,
    discriminator: "delete_blocked_by_dependents",
    glossary_terms: [],
    next_action: { kind: "fix_request" },
    observed_at: "2026-01-01T12:00:00+00:00",
    source: "web_backend",
  },
  timestamp: 1767268800.5,
  path: `http://localhost:8000/api/v1/projects/${PROJECT_ID}`,
});

describe("ProjectService refusals", () => {
  it("says a delete was refused because another user holds the lock", async () => {
    await expect(
      serviceAnswering(423, LOCKED).deleteProject(PROJECT_ID)
    ).rejects.toThrow(
      "Failed to delete project: Project is currently locked by another user"
    );
  });

  it("says which rows block a delete", async () => {
    await expect(
      serviceAnswering(409, BLOCKED).deleteProject(PROJECT_ID)
    ).rejects.toThrow(`Failed to delete project: ${DEPENDENTS}`);
  });

  it("says an update was refused because another user holds the lock", async () => {
    await expect(
      serviceAnswering(423, LOCKED).updateProject(PROJECT_ID, { name: "New" })
    ).rejects.toThrow(
      "Failed to update project: Project is currently locked by another user"
    );
  });

  it("does not repeat what a server fault says about itself", async () => {
    const body = JSON.stringify({
      error: "INTERNAL_SERVER_ERROR",
      message: "(DBAPIError) [SQL: UPDATE projects SET name=$1]",
    });
    const failure = serviceAnswering(500, body).updateProject(PROJECT_ID, {});
    await expect(failure).rejects.toThrow(
      /^Failed to update project: HTTP 500$/
    );
  });
});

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
