/**
 * The /api/vga/* request schemas keep the id shape zod 3's `uuid()` accepted.
 *
 * zod 4's `z.uuid()` checks the RFC 9562 version and variant bits, so it
 * refuses ids zod 3's `uuid()` accepted, such as a fixture or seed id with
 * version nibble 0. These schemas use `z.guid()` instead, the same
 * 8-4-4-4-12 hex shape. The tests hold that shape from both sides, field by
 * field:
 * - The acceptance cases put such ids through all ten `z.guid()` fields (the
 *   create and import cases each carry the state graph's six). Turning any one
 *   field into `z.uuid()` fails an acceptance case and no refusal row, and the
 *   failure names the field.
 * - The refusal rows put three values that are not ids into each of the ten
 *   fields in turn: one with no id shape, one with the 8-4-4-4-12 layout and a
 *   digit that is not hex, and one of hex digits with its hyphens out of place.
 *   Loosening any one field to a check that accepts one of those values, such
 *   as `z.string()`, fails that field's row and no other row.
 * - A census case counts the id calls in schemas.ts (`.guid(` or `.uuid(`) and
 *   checks that the table has as many rows, each with a distinct title, so a
 *   new id field with no row fails it. A field loosened to `z.string()` drops
 *   out of the count and fails it too. The case matches counts; it does not
 *   match each row to its field.
 * Plan 2026-12-07-qontinui-web-has-89-open-npm-advisories-that-no-plan-fixes,
 * Phase 8 (Change 2).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import type { z } from "zod";

import {
  correctionRequestSchema,
  createStateRequestSchema,
  groundRequestSchema,
  importStateRequestSchema,
  proposeRequestSchema,
} from "./schemas";

// For 1 <= n <= 0xffffffffffff, an id with version nibble 0 and variant
// nibble 0: zod 3's uuid() and zod 4's guid() accept it, and zod 4's uuid()
// refuses it. id(0) would be the nil UUID, which zod 4's uuid() accepts as a
// special case, and from 2**48 the last group outgrows its twelve hex digits,
// so the helper refuses both.
const id = (n: number) => {
  if (!Number.isInteger(n) || n < 1 || n > 0xffffffffffff) {
    throw new RangeError(
      `id(${n}): n must be an integer from 1 to 0xffffffffffff`
    );
  }
  return `00000000-0000-0000-0000-${n.toString(16).padStart(12, "0")}`;
};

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

const createBody = {
  name: "Checkout",
  targetProcess: "chrome.exe",
  targetOs: "windows",
  stateGraph,
};

const groundBody = {
  imageBase64: "aGVsbG8=",
  prompt: "the submit button",
  stateMachineId: id(5),
};

const proposeBody = {
  imageBase64: "aGVsbG8=",
  stateMachineId: id(6),
};

const importBody = {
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
};

const correctionBody = {
  stateMachineId: id(8),
  imageBase64: "aGVsbG8=",
  prompt: "the submit button",
  correctedBbox: bbox,
  source: "builder",
};

type Path = readonly (string | number)[];

// A deep copy of `body` with the value at `path` replaced. The bodies are
// plain JSON, so a JSON round trip copies them whole.
function withValueAt(body: object, path: Path, value: unknown): unknown {
  const copy: unknown = JSON.parse(JSON.stringify(body));
  let node = copy as Record<string | number, unknown>;
  for (const key of path.slice(0, -1)) {
    node = node[key] as Record<string | number, unknown>;
  }
  const last = path[path.length - 1];
  if (last === undefined) {
    throw new Error("withValueAt: the path is empty");
  }
  node[last] = value;
  return copy;
}

// Each acceptance case asserts that the parse reported no issues, not only
// that it succeeded, so a refused id fails with its issue and its path.
describe("VGA request schemas accept the ids zod 3's uuid() accepted", () => {
  it("createStateRequestSchema: every id in the state graph", () => {
    const parsed = createStateRequestSchema.safeParse(createBody);
    expect(parsed.error?.issues).toBeUndefined();
  });

  it("groundRequestSchema: stateMachineId", () => {
    const parsed = groundRequestSchema.safeParse(groundBody);
    expect(parsed.error?.issues).toBeUndefined();
  });

  it("proposeRequestSchema: stateMachineId", () => {
    const parsed = proposeRequestSchema.safeParse(proposeBody);
    expect(parsed.error?.issues).toBeUndefined();
  });

  it("importStateRequestSchema: canonical.id and every id in the graph", () => {
    const parsed = importStateRequestSchema.safeParse(importBody);
    expect(parsed.error?.issues).toBeUndefined();
  });

  it("correctionRequestSchema: stateMachineId", () => {
    const parsed = correctionRequestSchema.safeParse(correctionBody);
    expect(parsed.error?.issues).toBeUndefined();
  });
});

interface Field {
  name: string;
  schema: z.ZodType;
  body: object;
  path: Path;
}

// The paths of the state graph's six z.guid() fields in the create body. The
// import body's graph goes through the same field schemas.
const graphPaths: Path[] = [
  ["stateGraph", "states", 0, "id"],
  ["stateGraph", "states", 0, "elements", 0, "id"],
  ["stateGraph", "transitions", 0, "id"],
  ["stateGraph", "transitions", 0, "from_state_id"],
  ["stateGraph", "transitions", 0, "to_state_id"],
  ["stateGraph", "transitions", 0, "trigger_element_id"],
];

// One row per z.guid() field, ten in all: the schema, a body it accepts, and
// the path of the field.
const fields: Field[] = [
  ...graphPaths.map(
    (path): Field => ({
      name: "createStateRequestSchema",
      schema: createStateRequestSchema,
      body: createBody,
      path,
    })
  ),
  {
    name: "groundRequestSchema",
    schema: groundRequestSchema,
    body: groundBody,
    path: ["stateMachineId"],
  },
  {
    name: "proposeRequestSchema",
    schema: proposeRequestSchema,
    body: proposeBody,
    path: ["stateMachineId"],
  },
  {
    name: "importStateRequestSchema",
    schema: importStateRequestSchema,
    body: importBody,
    path: ["canonical", "id"],
  },
  {
    name: "correctionRequestSchema",
    schema: correctionRequestSchema,
    body: correctionBody,
    path: ["stateMachineId"],
  },
];

// Each row's title names its schema and field, e.g.
// "groundRequestSchema: stateMachineId".
const rows = fields.map((field): [string, Field] => [
  `${field.name}: ${field.path.join(".")}`,
  field,
]);

// Three values that are not ids: one with no id shape, one with the
// 8-4-4-4-12 layout and a digit that is not hex, and one of hex digits whose
// hyphens are out of place (7-5-4-4-12). The last two are 36 characters long.
const notIds = [
  "not-a-uuid",
  "00000000-0000-0000-0000-00000000000g",
  "0000000-00000-0000-0000-000000000001",
];

describe("VGA request schemas still refuse a value that is not an id", () => {
  // An id field calls `.guid(` or `.uuid(` in each spelling it has had:
  // z.guid() here, z.uuid() if a field is tightened, and z.string().uuid() as
  // under zod 3. A field loosened to a plain string drops out of the count.
  it("has as many distinctly titled rows as schemas.ts has guid or uuid calls", () => {
    const source = readFileSync(join(__dirname, "schemas.ts"), "utf8");
    const calls = source.match(/\.(?:guid|uuid)\(/g) ?? [];
    expect(rows).toHaveLength(calls.length);
    expect(new Set(rows.map(([title]) => title)).size).toBe(rows.length);
  });

  // A row asserts that the parse reports an issue at its own field. It does
  // not assert that the issue is the only one: an issue elsewhere is one the
  // unmodified body has too, such as a refused id, and the acceptance cases
  // report and name it.
  it.each(rows)("%s", (_title, { schema, body, path }) => {
    for (const value of notIds) {
      const parsed = schema.safeParse(withValueAt(body, path, value));
      expect(parsed.success, `${value} was accepted`).toBe(false);
      expect(
        parsed.error?.issues.map((issue) => issue.path),
        `${value} was refused, but with no issue at this field`
      ).toContainEqual(path);
    }
  });
});
