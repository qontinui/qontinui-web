/**
 * Importing an older workflow config: it validates against its version's
 * schema, migrates, and an invalid one reports its error at the same path.
 *
 * Written against the zod 3 merge-base before the zod 4 port and kept
 * unchanged across it (plan
 * 2026-12-07-qontinui-web-has-89-open-npm-advisories-that-no-plan-fixes,
 * Phase 8, step 3). The connections maps go through `z.record` with a
 * catch-all value schema, the construct whose call shape zod 4 changed.
 */

import { describe, expect, it } from "vitest";

import type { MigrationContext } from "./migration-types";
import { migrationV1ToV2 } from "./migrations/v1.0.0-to-v2.0.0";
import { migrationV2ToV201 } from "./migrations/v2.0.0-to-v2.0.1";
import { validateConfig, validateWorkflows } from "./validation-schemas";

function context(fromVersion: string, toVersion: string): MigrationContext {
  return {
    fromVersion,
    toVersion,
    timestamp: new Date("2026-12-18T00:00:00Z"),
    warnings: [],
    errors: [],
  };
}

const edge = (action: string) => [[{ action, type: "main", index: 0 }]];

// A 1.0.0 export: sequential format, no action positions, a SWITCH case
// output (caught by the catch-all) and a parallel output, which 2.0.1 removes.
const olderConfig = {
  version: "1.0.0",
  metadata: {
    name: "Login flow",
    author: "qa",
    created: "2025-03-01T10:00:00Z",
  },
  workflows: [
    {
      id: "wf-login",
      name: "Log in",
      version: "1.0.0",
      format: "sequential",
      actions: [
        { id: "a1", name: "Find login button", type: "FIND" },
        { id: "a2", name: "Click login button", type: "CLICK" },
        { id: "a3", name: "Wait for dashboard", type: "WAIT" },
      ],
      connections: {
        a1: { main: edge("a2"), parallel: edge("a3") },
        a2: { case_0: edge("a3") },
      },
    },
  ],
  states: [],
  categories: ["auth"],
};

describe("an older workflow config", () => {
  it("validates against the 1.0.0 schema", () => {
    expect(validateConfig(olderConfig)).toEqual({ success: true, errors: [] });
  });

  it("migrates to 2.0.0 and then 2.0.1, each step passing its schema", () => {
    const toV2 = context("1.0.0", "2.0.0");
    const v2 = migrationV1ToV2.migrate(olderConfig, toV2);
    expect(validateConfig(v2)).toEqual({ success: true, errors: [] });
    expect(migrationV1ToV2.validate?.(v2)).toBe(true);
    expect(toV2.errors).toEqual([]);

    const toV201 = context("2.0.0", "2.0.1");
    const v201 = migrationV2ToV201.migrate(v2, toV201) as {
      version: string;
      workflows: Array<{
        format: string;
        actions: Array<{ position?: unknown }>;
        connections: Record<string, Record<string, unknown>>;
      }>;
    };
    expect(validateConfig(v201)).toEqual({ success: true, errors: [] });
    expect(validateWorkflows(v201)).toEqual({ success: true, errors: [] });
    expect(migrationV2ToV201.validate?.(v201)).toBe(true);
    expect(toV201.errors).toEqual([]);

    expect(v201.version).toBe("2.0.1");
    const [workflow] = v201.workflows;
    expect(workflow?.format).toBe("graph");
    expect(workflow?.actions.map((a) => a.position)).toEqual([
      [100, 100],
      [400, 100],
      [700, 100],
    ]);
    expect(workflow?.connections).toEqual({
      a1: { main: edge("a2") },
      a2: { case_0: edge("a3") },
    });
  });
});

describe("an invalid workflow config", () => {
  it("names the path of a mistyped action position", () => {
    const result = validateConfig({
      version: "2.0.0",
      workflows: [
        {
          id: "wf-broken",
          name: "Broken",
          format: "graph",
          version: "2.0.0",
          actions: [
            { id: "a1", name: "Find", type: "FIND", position: ["100", 200] },
          ],
          connections: {},
        },
      ],
    });
    expect(result.success).toBe(false);
    expect(result.errors).toHaveLength(1);
    // The path is the contract; the default message is zod's own wording.
    expect(result.errors[0]).toMatch(
      /^workflows\.0\.actions\.0\.position\.0: /
    );
  });

  it("names the connection that still carries a parallel output in 2.0.1", () => {
    const result = validateConfig({
      version: "2.0.1",
      workflows: [
        {
          id: "wf-parallel",
          name: "Parallel",
          format: "graph",
          version: "2.0.1",
          actions: [
            { id: "a1", name: "Find", type: "FIND", position: [100, 100] },
          ],
          connections: { a1: { parallel: edge("a1") } },
        },
      ],
    });
    expect(result).toEqual({
      success: false,
      errors: [
        "workflows.0.connections.a1: Parallel connections not allowed in v2.0.1+",
      ],
    });
  });
});
