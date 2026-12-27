/**
 * Where the API schemas' zod 4 behaviour could differ from zod 3's, the
 * behaviour they keep (plan
 * 2026-12-07-qontinui-web-has-89-open-npm-advisories-that-no-plan-fixes,
 * Phase 8). ProjectSchema parses live responses in hooks/use-projects.ts.
 */

import { describe, expect, it } from "vitest";

import {
  CreateProjectSchema,
  ProjectSchema,
  UpdateProjectSchema,
} from "./api-schemas";

const project = {
  id: "proj-1",
  name: "Checkout flow",
  description: null,
  configuration: {},
  owner_id: "3f2b8c1e-5d4a-4b6f-9e2d-1a7c8b9d0e3f",
  // The backend's IsoDatetime: isoformat() of the UTC value plus "Z"
  // (backend/app/schemas/base.py), which drops the microseconds when they
  // are zero.
  created_at: "2025-10-15T13:59:33.674328Z",
  updated_at: "2025-10-15T13:59:33Z",
};

describe("ProjectSchema", () => {
  it("accepts a project as the backend serializes it", () => {
    expect(ProjectSchema.safeParse(project).success).toBe(true);
  });

  it("accepts an owner id zod 3's uuid() accepted, and still refuses a non-id", () => {
    // Version nibble 0: not an RFC 9562 UUID, so zod 4's uuid() refuses it,
    // but the 8-4-4-4-12 hex shape that z.guid() and zod 3's uuid() check.
    const zeroVersion = "00000000-0000-0000-0000-000000000001";
    expect(
      ProjectSchema.safeParse({ ...project, owner_id: zeroVersion }).success
    ).toBe(true);
    expect(
      ProjectSchema.safeParse({ ...project, owner_id: "not-a-uuid" }).success
    ).toBe(false);
  });
});

describe("UpdateProjectSchema", () => {
  it("leaves an absent configuration absent", () => {
    const update = UpdateProjectSchema.parse({ name: "Renamed" });
    expect(update).toEqual({ name: "Renamed" });
    expect("configuration" in update).toBe(false);
  });

  it("keeps a configuration it is given", () => {
    expect(
      UpdateProjectSchema.parse({ configuration: { theme: "dark" } })
    ).toEqual({ configuration: { theme: "dark" } });
  });
});

describe("CreateProjectSchema", () => {
  it("fills an absent configuration with {}", () => {
    expect(CreateProjectSchema.parse({ name: "New" })).toEqual({
      name: "New",
      configuration: {},
    });
  });
});
