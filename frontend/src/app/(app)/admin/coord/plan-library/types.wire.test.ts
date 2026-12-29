/**
 * The scan-root wire contract in `types.ts`, pinned against the backend.
 *
 * qontinui-web#1318 closed this defect class on the backend — four
 * hand-written copies of the scan-root state vocabulary with nothing tying any
 * two of them together (`backend/tests/test_plan_scan_root_state_vocabulary.py`,
 * which counts the runner's `ScanDivergenceState` as a fifth) — and in the same
 * diff added a sixth, here, tied to none of them. It also
 * mirrored both response shapes by hand as `ScanRootRow` and
 * `ScanRootListResponse`. Nothing crossed that seam: vitest strips types
 * without checking them, and `npm run type-check` excludes test files
 * altogether.
 *
 * So the pin is a chain of links, each of which CI already enforces or this
 * file adds:
 *
 * 1. backend schema → `openapi-schema*.json`: `backend-ci.yml` regenerates both
 *    snapshots from `app.openapi()` and fails on any difference.
 * 2. snapshot → the runtime witnesses in `types.ts`: this file.
 * 3. witnesses → the interfaces: `npm run type-check`, because
 *    `WireNullability<T>` admits only a value that names every field exactly
 *    and flags its nullability correctly.
 *
 * A failure here means the backend changed the wire and this console was not
 * told. Fix `types.ts` — and the panel, if a state was added. Never fix the
 * expected values below: they are read from the snapshot, not written here.
 */

import { describe, expect, it } from "vitest";
import {
  loadSnapshot,
  type SnapshotDocument,
  type SnapshotFile,
} from "@/lib/api/route-walker";
import {
  MODEL_FAMILIES,
  MODEL_ROUTING_LEVELS,
  PLAN_CENSUS_SIDE_NULLABLE,
  PLAN_CENSUS_SOURCES,
  PLAN_COVERAGE_NULLABLE,
  PLAN_COVERAGE_STATES,
  SCAN_ROOT_LIST_NULLABLE,
  SCAN_ROOT_LIST_STATES,
  SCAN_ROOT_ROLLUP_NULLABLE,
  SCAN_ROOT_ROLLUP_STATES,
  SCAN_ROOT_ROW_NULLABLE,
  SCAN_ROOT_STATES,
  SPEC_ARTIFACT_KINDS,
  STATUS_CURRENCY_NULLABLE,
  STATUS_CURRENCY_STATES,
  WORK_ARTIFACT_KINDS,
  WORK_ARTIFACT_RELATIONS,
  WORK_ARTIFACT_VERSION_NULLABLE,
} from "./types";

/** Both snapshots backend CI regenerates: the composed one and the OSS base. */
const SNAPSHOTS: readonly SnapshotFile[] = [
  "openapi-schema.json",
  "openapi-schema.base.json",
];

interface SchemaProperty {
  type?: string;
  enum?: string[];
  anyOf?: { type?: string; enum?: string[] }[];
  items?: { $ref?: string };
  $ref?: string;
}

interface ObjectSchema {
  properties: Record<string, SchemaProperty>;
  required?: string[];
}

/** Each snapshot is ~3.4 MB; parse it once, not once per component. */
const documents = new Map<SnapshotFile, SnapshotDocument>();

/**
 * One component schema, or a thrown error naming it.
 *
 * Never an empty object: comparing a missing component as `{}` would turn a
 * backend rename into "no fields, no states" and then fail — or, for a check
 * written the other way round, pass — for a reason nobody can read.
 */
function component(file: SnapshotFile, name: string): ObjectSchema {
  let doc = documents.get(file);
  if (doc === undefined) {
    doc = loadSnapshot(file);
    documents.set(file, doc);
  }
  const found = doc.components?.schemas?.[name] as
    | Partial<ObjectSchema>
    | undefined;
  if (!found?.properties) {
    throw new Error(`${name} is not in ${file} — renamed on the backend?`);
  }
  return found as ObjectSchema;
}

/** Pydantic renders `X | None` as `anyOf: [{type: X}, {type: "null"}]`. */
function admitsNull(prop: SchemaProperty): boolean {
  return (
    prop.type === "null" ||
    (prop.anyOf ?? []).some((arm) => arm.type === "null")
  );
}

/**
 * A field's closed vocabulary — on the field itself, or on the one non-null
 * arm of a nullable field (`reported_state` is `null` on a refusal-only row).
 */
function enumOf(schema: ObjectSchema, field: string): string[] {
  const prop = schema.properties[field];
  const values =
    prop?.enum ?? (prop?.anyOf ?? []).find((arm) => arm.enum)?.enum;
  if (!values?.length) {
    throw new Error(
      `${field} carries no enum — no longer a closed vocabulary?`
    );
  }
  return [...values].sort();
}

const sorted = (values: Iterable<string>) => [...values].sort();

describe.each(SNAPSHOTS)("the scan-root wire contract, against %s", (file) => {
  const row = component(file, "ScanRootRow");
  const list = component(file, "ScanRootListResponse");
  const rollup = component(file, "ScanRootSourceRollup");
  const corpus = component(file, "CorpusHealth");
  const coverage = component(file, "PlanCoverage");
  const side = component(file, "PlanCensusSide");
  const currency = component(file, "StatusCurrency");
  const version = component(file, "WorkArtifactVersionRead");
  const summary = component(file, "WorkArtifactSummary");
  const candidate = component(file, "PlanCandidate");

  it("the kind filter and correction offer exactly the backend's kinds", () => {
    const upsert = component(file, "WorkArtifactUpsert");
    expect(enumOf(upsert, "kind")).toEqual(sorted(WORK_ARTIFACT_KINDS));
    // The spec family is a subset of them, never a kind of its own.
    for (const kind of SPEC_ARTIFACT_KINDS) {
      expect(WORK_ARTIFACT_KINDS).toContain(kind);
    }
  });

  it("an edge's relation is exactly the backend's relation vocabulary", () => {
    const edge = component(file, "WorkArtifactEdgeCreate");
    expect(enumOf(edge, "relation")).toEqual(sorted(WORK_ARTIFACT_RELATIONS));
  });

  it("every artifact row carries its spec_ref — nullable, never absent", () => {
    expect(summary.required ?? []).toContain("spec_ref");
    expect(admitsNull(summary.properties.spec_ref ?? {})).toBe(true);
  });

  it("a row's status currency admits exactly STATUS_CURRENCY_STATES", () => {
    expect(enumOf(currency, "state")).toEqual(sorted(STATUS_CURRENCY_STATES));
  });

  it("every artifact row REQUIRES its status currency — no default", () => {
    expect(summary.required ?? []).toContain("status_currency");
    expect(summary.properties.status_currency?.$ref).toBe(
      "#/components/schemas/StatusCurrency"
    );
    expect(admitsNull(summary.properties.status_currency ?? {})).toBe(false);
  });

  it("a candidate carries it too — null only on a work-unit-only row", () => {
    expect(candidate.required ?? []).toEqual(
      expect.arrayContaining(["status_currency", "content_sha256"])
    );
    expect(admitsNull(candidate.properties.status_currency ?? {})).toBe(true);
  });

  it("the row's verdict admits exactly SCAN_ROOT_STATES", () => {
    expect(enumOf(row, "state")).toEqual(sorted(SCAN_ROOT_STATES));
  });

  it("so does what the device reported — the same vocabulary, not a verdict", () => {
    expect(enumOf(row, "reported_state")).toEqual(sorted(SCAN_ROOT_STATES));
  });

  it("the list's verdict admits exactly SCAN_ROOT_LIST_STATES", () => {
    expect(enumOf(list, "state")).toEqual(sorted(SCAN_ROOT_LIST_STATES));
  });

  it("the list's rows are the row schema pinned above", () => {
    expect(list.properties.rows?.items?.$ref).toBe(
      "#/components/schemas/ScanRootRow"
    );
  });

  it("a roll-up's verdict admits exactly SCAN_ROOT_ROLLUP_STATES", () => {
    expect(enumOf(rollup, "state")).toEqual(sorted(SCAN_ROOT_ROLLUP_STATES));
  });

  it("the list's roll-ups are the roll-up schema pinned here", () => {
    expect(list.properties.by_source_repo?.items?.$ref).toBe(
      "#/components/schemas/ScanRootSourceRollup"
    );
  });

  it("corpus health carries the list schema, not a second copy of it", () => {
    expect(
      (corpus.properties.scan_roots as { $ref?: string } | undefined)?.$ref
    ).toBe("#/components/schemas/ScanRootListResponse");
  });

  it("the list's coverage entries are the coverage schema pinned here", () => {
    expect(list.properties.coverage?.items?.$ref).toBe(
      "#/components/schemas/PlanCoverage"
    );
  });

  it("a coverage entry's verdict admits exactly PLAN_COVERAGE_STATES", () => {
    expect(enumOf(coverage, "state")).toEqual(sorted(PLAN_COVERAGE_STATES));
  });

  it("a census side names exactly PLAN_CENSUS_SOURCES", () => {
    expect(enumOf(side, "source")).toEqual(sorted(PLAN_CENSUS_SOURCES));
  });

  it("coverage emits NO ratio — the whole point of the set difference", () => {
    // Structural, not a list of the names we thought of: a percentage over one
    // of two denominators read 101.8% in production, and the way that reaches
    // an operator again is a field nobody meant to publish. A ratio would have
    // to be a `number` that is not an integer count, so pin both halves: no
    // field named like one, and no non-integer numeric type on the wire.
    const forbidden = /ratio|percent|pct|fraction|rate|score/i;
    for (const [name, prop] of Object.entries(coverage.properties)) {
      expect(name).not.toMatch(forbidden);
      const arms = [prop.type, ...(prop.anyOf ?? []).map((a) => a.type)];
      expect(arms).not.toContain("number");
    }
  });

  describe.each([
    ["ScanRootRow", row, SCAN_ROOT_ROW_NULLABLE],
    ["ScanRootListResponse", list, SCAN_ROOT_LIST_NULLABLE],
    ["ScanRootSourceRollup", rollup, SCAN_ROOT_ROLLUP_NULLABLE],
    ["PlanCoverage", coverage, PLAN_COVERAGE_NULLABLE],
    ["PlanCensusSide", side, PLAN_CENSUS_SIDE_NULLABLE],
    ["StatusCurrency", currency, STATUS_CURRENCY_NULLABLE],
    ["WorkArtifactVersionRead", version, WORK_ARTIFACT_VERSION_NULLABLE],
  ] as const)("%s", (_name, schema, witness) => {
    it("names exactly the fields the backend serves", () => {
      expect(sorted(Object.keys(witness))).toEqual(
        sorted(Object.keys(schema.properties))
      );
    });

    it("is nullable exactly where the wire is", () => {
      // The one that matters most: a field the backend makes nullable while
      // `types.ts` still says `number` is a `null` the panel renders as a
      // measurement. `behind: null` is NOT MEASURED, and a type that hides the
      // possibility is how it becomes a `0`.
      const served = Object.fromEntries(
        Object.entries(schema.properties).map(([field, prop]) => [
          field,
          admitsNull(prop),
        ])
      );
      expect(witness).toEqual(served);
    });

    it("requires every field, as the interface does", () => {
      expect(sorted(schema.required ?? [])).toEqual(
        sorted(Object.keys(schema.properties))
      );
    });
  });
});

describe.each(SNAPSHOTS)(
  "the model-routing wire contract, against %s",
  (file) => {
    const update = component(file, "ModelRoutingUpdate");

    it("the PUT requires exactly MODEL_ROUTING_LEVELS", () => {
      expect(sorted(update.required ?? [])).toEqual(
        sorted(MODEL_ROUTING_LEVELS)
      );
      expect(sorted(Object.keys(update.properties))).toEqual(
        sorted(MODEL_ROUTING_LEVELS)
      );
    });

    it.each(MODEL_ROUTING_LEVELS)(
      "%s admits exactly MODEL_FAMILIES",
      (level) => {
        expect(enumOf(update, level)).toEqual(sorted(MODEL_FAMILIES));
      }
    );
  }
);
