/**
 * The /api/vga/* request schemas keep the id shape zod 3's `uuid()` accepted.
 *
 * zod 4's `z.uuid()` checks the RFC 9562 version and variant bits, so it
 * refuses ids zod 3's `uuid()` accepted, such as a fixture or seed id with
 * version nibble 0. These schemas use `z.guid()` instead, the same
 * 8-4-4-4-12 hex shape. Each case puts such an id through one of the ten
 * `z.guid()` fields, so turning any one of them into `z.uuid()` fails a case.
 * Plan 2026-12-07-qontinui-web-has-89-open-npm-advisories-that-no-plan-fixes,
 * Phase 8 (Change 2).
 */
import { describe, expect, it } from "vitest";

import {
  correctionRequestSchema,
  createStateRequestSchema,
  groundRequestSchema,
  importStateRequestSchema,
  proposeRequestSchema,
} from "./schemas";

// Version nibble 0, variant nibble 0: zod 3's uuid() and zod 4's guid()
// accept these, zod 4's uuid() refuses them.
const id = (n: number) =>
  `00000000-0000-0000-0000-${n.toString(16).padStart(12, "0")}`;

const bbox = { x: 1, y: 2, w: 3, h: 4 };

// Every id in the graph is a zero-version id, so each of the graph's six
// z.guid() fields (element id, state id, and the transition's four) is
// load-bearing on its own.
const stateGraph = {
  states: [
    {
      id: id(1),
      name: "Login",
      blocking: false,
      elements: [
        { id: id(2), label: "Submit", prompt: "the submit button", bbox },
      ],
    },
    { id: id(3), name: "Home", blocking: false, elements: [] },
  ],
  transitions: [
    {
      id: id(4),
      from_state_id: id(1),
      to_state_id: id(3),
      trigger_element_id: id(2),
    },
  ],
};

describe("VGA request schemas accept the ids zod 3's uuid() accepted", () => {
  it("createStateRequestSchema: every id in the state graph", () => {
    const parsed = createStateRequestSchema.safeParse({
      name: "Checkout",
      targetProcess: "chrome.exe",
      targetOs: "windows",
      stateGraph,
    });
    expect(parsed.success).toBe(true);
  });

  it("groundRequestSchema: stateMachineId", () => {
    const parsed = groundRequestSchema.safeParse({
      imageBase64: "aGVsbG8=",
      prompt: "the submit button",
      stateMachineId: id(5),
    });
    expect(parsed.success).toBe(true);
  });

  it("proposeRequestSchema: stateMachineId", () => {
    const parsed = proposeRequestSchema.safeParse({
      imageBase64: "aGVsbG8=",
      stateMachineId: id(6),
    });
    expect(parsed.success).toBe(true);
  });

  it("importStateRequestSchema: canonical.id", () => {
    const parsed = importStateRequestSchema.safeParse({
      canonical: {
        id: id(7),
        name: "Checkout",
        target_process: "chrome.exe",
        target_os: "windows",
        grounding_model: "uitars",
        private: false,
        states: stateGraph.states,
        transitions: stateGraph.transitions,
      },
    });
    expect(parsed.success).toBe(true);
  });

  it("correctionRequestSchema: stateMachineId", () => {
    const parsed = correctionRequestSchema.safeParse({
      stateMachineId: id(8),
      imageBase64: "aGVsbG8=",
      prompt: "the submit button",
      correctedBbox: bbox,
      source: "builder",
    });
    expect(parsed.success).toBe(true);
  });

  it("still refuses a value that is not an id", () => {
    const parsed = correctionRequestSchema.safeParse({
      stateMachineId: "not-a-uuid",
      imageBase64: "aGVsbG8=",
      prompt: "the submit button",
      correctedBbox: bbox,
      source: "builder",
    });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((issue) => issue.path)).toEqual([
      ["stateMachineId"],
    ]);
  });
});
