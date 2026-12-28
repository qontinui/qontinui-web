import { describe, expect, it } from "vitest";

import {
  NO_ANSWER_REASON,
  allProbesRestricted,
  declaredProbes,
  manifest,
  probeAnswered,
  resolveSubspaces,
  summarize,
  unlistedDeclaredProbes,
} from "./resolve";
import { STATUS_STYLES } from "./status-presentation";
import manifestJson from "./subspaces.manifest.json";
import { outboundEnvelope } from "./test-catalog";
import type {
  CellStatus,
  ResolvedSubspace,
  SubspaceProbe,
  TwinCatalogEntry,
  TwinCatalogResponse,
} from "./types";

/** The snapshot sub-spaces coord refuses to a non-system tenant (per qontinui-coord#3128). */
const SYSTEM_TENANT_SUBSPACES = new Set([
  "release",
  "schema",
  "infra",
  "infra_health",
  "config",
  "health",
  "deps",
  "route_serving",
  "client_telemetry",
]);

/**
 * The parameterized-row tools coord grants NO device session, whatever its
 * tenant — the ones in neither `DEVICE_DEFAULT_TOOLS` nor `TWIN_READ_TOOLS` in
 * qontinui-coord `crates/coord/src/mcp/allow_sets.rs`. Only a system-tenant
 * device holds all of those two lists (`device_floor_for`); every other
 * device's floor is `device_default_allow_set`, the same lists minus every
 * tool `twin_probe_door.rs` `tool_access` classes `SystemTenant` (plan
 * `2026-10-12-twin-device-floor-tenant-scoping` Phase 2;
 * {@link SYSTEM_TENANT_TOOLS}). A row naming one of these cannot be asked
 * through Ask the Twin on any runner. Re-check against that file when a row's
 * tool changes.
 */
const TOOLS_NOT_GRANTED_TO_DEVICES = [
  "coord_query_account_usage",
  "coord_query_auth_config",
  "coord_query_delivery",
  "coord_recent_errors",
  "coord_resolve_origin",
  "coord_symbol_lookup",
  "coord_typecheck_file",
];

/**
 * The parameterized-row tools coord grants ONLY the system tenant's devices —
 * on the device floor's lists (`DEVICE_DEFAULT_TOOLS` ∪ `TWIN_READ_TOOLS`,
 * `mcp/allow_sets.rs`) and classed `SystemTenant` by `tool_access` in
 * qontinui-coord `crates/coord/src/twin_probe_door.rs`, which reads
 * `twin_routes::SUBSPACE_TOOLS` × `SNAPSHOT_ACCESS`, then
 * `TWIN_PROCESS_PROBES`, then `MCP_ONLY_TOOL_ACCESS`. A row naming one of them
 * is answered through Ask the Twin only from a runner registered to Qontinui's
 * own tenant (coord decides by the tenant of the device the question runs on):
 * its `ask_scope`. (`coord_query_auth_config` is `SystemTenant` too, but on
 * neither list, so no device holds it.)
 *
 * Verified against qontinui-coord origin/main 968644d01 (2026-12-10). When
 * coord moves a floor tool into or out of `SystemTenant`, update this list and
 * that row's `ask_scope` together and record the new coord sha here.
 */
const SYSTEM_TENANT_TOOLS = [
  "coord_query_action_expectations",
  "coord_query_ci_state",
  "coord_query_git_drift",
  "coord_query_graduation_readiness",
  "coord_query_metric",
  "coord_query_twin_fidelity",
];

/**
 * Every row's id, sorted, one per line. A row lost in a bad merge fails here,
 * and two changes that add rows conflict only when their ids are neighbours.
 */
const ROW_IDS = [
  "action_expectations",
  "arch",
  "ast",
  "auth",
  "authz",
  "build",
  "capability_holders",
  "cascade",
  "ci",
  "ci_overview",
  "client_telemetry",
  "cloud_audit",
  "cloud_world",
  "computers",
  "config",
  "conformance",
  "coord",
  "cost",
  "data",
  "delivery",
  "deps",
  "doc",
  "dom",
  "domain",
  "findings",
  "fix_effect",
  "fleet_placement",
  "flow",
  "fs",
  "gates",
  "git",
  "graduation",
  "harness",
  "health",
  "infra",
  "infra_health",
  "intent",
  "layering",
  "log",
  "memory",
  "merge_economics",
  "merge_train",
  "metrics",
  "observer_calibration",
  "operator_touches",
  "origin_resolution",
  "outbound",
  "performance_budgets",
  "proc",
  "process_log",
  "published_parity",
  "queue",
  "registers",
  "rehearsal",
  "release",
  "review",
  "route_serving",
  "scheduler_trace",
  "schema",
  "secrets_broker",
  "session_load",
  "sessions",
  "spec_claims",
  "test",
  "train_activity",
  "twin_fidelity",
  "type",
  "vendor",
  "verification",
  "webhook_pulse",
  "work_units",
  "workers",
  "worktree",
  "written_claims",
];

describe("subspaces manifest integrity", () => {
  it("keeps no version and no change log", () => {
    const why =
      "A row's history belongs in git, and a fact about one row in its _note: a line that every change edits makes unrelated changes conflict (qontinui-dev-notes plan 2026-12-26-every-twin-map-change-edits-the-same-two-lines-so-each-one-conflicts-with-the-rest)";
    expect(Object.keys(manifestJson).sort(), why).toEqual([
      "$comment",
      "subspaces",
    ]);
    expect(manifestJson.$comment, why).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(manifestJson.$comment, why).not.toMatch(/\d+\.\d+/);
  });

  it("has exactly the rows of the sorted id list", () => {
    expect(ROW_IDS, "sorted, without duplicates").toEqual(
      [...new Set(ROW_IDS)].sort()
    );
    expect(
      manifest.subspaces.map((s) => s.id).sort(),
      "add a new row's id to ROW_IDS, in order"
    ).toEqual(ROW_IDS);
  });

  it("has unique ids", () => {
    const ids = manifest.subspaces.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("every snapshot row names a coord query tool", () => {
    for (const s of manifest.subspaces) {
      if (s.query_kind === "snapshot") {
        expect(s.coord_query_tool, `${s.id} is snapshot`).toBeTruthy();
      }
    }
  });

  it("every parameterized row names the coord tool that answers it", () => {
    for (const s of manifest.subspaces) {
      if (s.query_kind === "parameterized") {
        expect(s.coord_query_tool, `${s.id} is parameterized`).toBeTruthy();
      }
    }
  });

  it("says where every parameterized row can be asked, and only those rows", () => {
    for (const s of manifest.subspaces) {
      if (s.query_kind === "parameterized") {
        expect(
          ["ask-the-twin", "delivery-tab", "not-on-this-page"],
          s.id
        ).toContain(s.ask_via);
      } else {
        expect(s.ask_via, s.id).toBeUndefined();
      }
    }
  });

  it("sends a row to Ask the Twin exactly when coord grants its tool to device sessions", () => {
    for (const s of manifest.subspaces) {
      if (s.query_kind !== "parameterized") continue;
      const granted = !TOOLS_NOT_GRANTED_TO_DEVICES.includes(
        s.coord_query_tool ?? ""
      );
      expect(s.ask_via === "ask-the-twin", s.id).toBe(granted);
    }
  });

  it("scopes a row to runners of Qontinui's own tenant exactly when coord grants its tool only to the system tenant's devices", () => {
    for (const s of manifest.subspaces) {
      if (s.query_kind !== "parameterized") continue;
      const systemOnly = SYSTEM_TENANT_TOOLS.includes(s.coord_query_tool ?? "");
      expect(s.ask_scope, s.id).toBe(systemOnly ? "system-tenant" : undefined);
      // A scope says which runners Ask the Twin answers the row from, so a
      // row it never answers has none.
      if (s.ask_scope !== undefined) {
        expect(s.ask_via, s.id).toBe("ask-the-twin");
      }
    }
  });

  it("names the coord tool that reads operator_touches", () => {
    const row = manifest.subspaces.find((s) => s.id === "operator_touches");
    expect(row).toMatchObject({
      query_kind: "parameterized",
      coord_query_tool: "coord_operator_touches",
      ask_via: "ask-the-twin",
    });
    expect(row?.description).not.toContain("no read side");
  });

  it("scopes no row outside parameterized: only those name a tool Ask the Twin can ask", () => {
    for (const s of manifest.subspaces) {
      if (s.query_kind !== "parameterized") {
        expect(s.ask_scope, s.id).toBeUndefined();
      }
    }
  });

  it("every row has a valid tier, layer, query_kind and research_status", () => {
    for (const s of manifest.subspaces) {
      expect([1, 2, 3]).toContain(s.tier);
      expect(["coord", "ui-bridge", "runner"]).toContain(s.layer);
      expect(["snapshot", "parameterized", "none"]).toContain(s.query_kind);
      expect(["implemented", "partial", "planned", "not-yet"]).toContain(
        s.research_status
      );
    }
  });
});

describe("resolveSubspaces", () => {
  const snapshotId = manifest.subspaces.find(
    (s) => s.query_kind === "snapshot"
  )!.id;
  const parameterizedId = manifest.subspaces.find(
    (s) =>
      s.query_kind === "parameterized" &&
      (s.research_status === "implemented" || s.research_status === "partial")
  )!.id;
  const noneBuiltId = manifest.subspaces.find(
    (s) => s.query_kind === "none" && s.research_status === "implemented"
  )!.id;
  // Read off the manifest, never pinned: the first row with query_kind none
  // and research_status planned. When no such row is left, a fixture must
  // take its place.
  const nonePlanned = manifest.subspaces.find(
    (s) => s.query_kind === "none" && s.research_status === "planned"
  );
  if (!nonePlanned) {
    throw new Error(
      "resolve.test.ts needs a manifest row with query_kind none and research_status planned"
    );
  }
  const nonePlannedId = nonePlanned.id;
  const noneNotBuiltId = manifest.subspaces.find(
    (s) => s.query_kind === "none" && s.research_status === "not-yet"
  )!.id;

  it("shows 'probing' for snapshot rows while loading with no probe yet", () => {
    const rows = resolveSubspaces(undefined, true);
    const row = rows.find((r) => r.id === snapshotId)!;
    expect(row.cellStatus).toBe("probing");
  });

  it("shows 'error' for a snapshot row an answer came back without", () => {
    const rows = resolveSubspaces([], false);
    const row = rows.find((r) => r.id === snapshotId)!;
    expect(row.cellStatus).toBe("error");
  });

  it("shows 'unknown', never 'error', with no answer and no read in flight", () => {
    // No probe ran, so no row may claim one failed — even from a caller
    // that names no reason.
    const rows = resolveSubspaces(undefined, false);
    const live = rows.filter((r) => r.liveProbed);
    expect(live.length).toBeGreaterThan(0);
    for (const row of live) {
      expect(row.cellStatus, row.id).toBe("unknown");
      expect(row.unknownReason, row.id).toBe(NO_ANSWER_REASON);
      expect(probeAnswered(row), row.id).toBe(false);
    }
    expect(rows.some((r) => r.cellStatus === "error")).toBe(false);
    // A caller's own reason outranks the default.
    const named = resolveSubspaces(undefined, false, undefined, "why");
    expect(named.find((r) => r.id === snapshotId)!.unknownReason).toBe("why");
  });

  it("maps a probe's status onto the snapshot cell and carries metrics", () => {
    const probe: SubspaceProbe = {
      id: snapshotId,
      status: "partial",
      metrics: {
        coverage: 0.4,
        credibility: 0.9,
        posterior: null,
        staleness_seconds: null,
        provenance: "live_aws",
        drift_class: "ok",
      },
    };
    const row = resolveSubspaces([probe], false).find(
      (r) => r.id === snapshotId
    )!;
    expect(row.cellStatus).toBe("partial");
    expect(row.metrics?.provenance).toBe("live_aws");
  });

  it("treats no_snapshot_tool on a snapshot row as an error (manifest/coord drift)", () => {
    const probe: SubspaceProbe = { id: snapshotId, status: "no_snapshot_tool" };
    const row = resolveSubspaces([probe], false).find(
      (r) => r.id === snapshotId
    )!;
    expect(row.cellStatus).toBe("error");
  });

  it("shows 'interactive' for a built parameterized row (no live probe)", () => {
    const row = resolveSubspaces([], false).find(
      (r) => r.id === parameterizedId
    )!;
    expect(row.cellStatus).toBe("interactive");
  });

  it("shows 'unprobed' — never 'Live' — for a built 'none' row", () => {
    const row = resolveSubspaces([], false).find((r) => r.id === noneBuiltId)!;
    expect(row.cellStatus).toBe("unprobed");
  });

  it("shows 'planned' for a planned 'none' row", () => {
    const row = resolveSubspaces([], false).find(
      (r) => r.id === nonePlannedId
    )!;
    expect(row.cellStatus).toBe("planned");
  });

  it("shows 'not-built' for an unbuilt 'none' row", () => {
    const row = resolveSubspaces([], false).find(
      (r) => r.id === noneNotBuiltId
    )!;
    expect(row.cellStatus).toBe("not-built");
  });

  it("never renders a row it does not probe with the live vocabulary", () => {
    // Even with every snapshot probe answering, a static claim stays a claim.
    const probes: SubspaceProbe[] = manifest.subspaces
      .filter((s) => s.query_kind === "snapshot")
      .map((s) => ({ id: s.id, status: "implemented" }));
    const probeStatuses: CellStatus[] = [
      "implemented",
      "partial",
      "blind",
      "served",
      "error",
      "probing",
      "restricted",
    ];
    for (const row of resolveSubspaces(probes, false)) {
      if (row.query_kind !== "snapshot") {
        expect(probeStatuses, row.id).not.toContain(row.cellStatus);
      }
    }
  });
});

describe("summarize", () => {
  it("counts responding = implemented + partial among snapshot rows", () => {
    // Two snapshot ids: one implemented, one partial → both responding; a third
    // blind → not responding.
    const snapshots = manifest.subspaces
      .filter((s) => s.query_kind === "snapshot")
      .map((s) => s.id);
    const [a, b, c] = snapshots;
    const probes: SubspaceProbe[] = [
      { id: a!, status: "implemented" },
      { id: b!, status: "partial" },
      { id: c!, status: "blind" },
    ];
    const rows = resolveSubspaces(probes, false);
    const s = summarize(rows);
    expect(s.responding).toBe(2);
    expect(s.snapshotTotal).toBe(snapshots.length);
    expect(s.total).toBe(manifest.subspaces.length);
    // built = implemented|partial research_status across the whole taxonomy.
    expect(s.built).toBeGreaterThan(0);
    expect(s.built).toBeLessThanOrEqual(s.total);
  });

  it("counts snapshot rows as pending, never as not responding, while the probe loads", () => {
    const loading = summarize(resolveSubspaces(undefined, true));
    expect(loading.snapshotTotal).toBeGreaterThan(0);
    expect(loading.pending).toBe(loading.snapshotTotal);
    expect(loading.responding).toBe(0);
    // Once loaded, a missing probe is an error, not a probe in flight.
    expect(summarize(resolveSubspaces([], false)).pending).toBe(0);
  });

  it("excludes restricted observers from the responding denominator and counts them apart", () => {
    // The split per qontinui-coord#3128 for a non-system tenant: the nine
    // SystemTenant sub-spaces are refused and every other snapshot row
    // answers. A refused row is never "not responding": the graded
    // denominator excludes it.
    const snapshotIds = manifest.subspaces
      .filter((s) => s.query_kind === "snapshot")
      .map((s) => s.id);
    const probes: SubspaceProbe[] = snapshotIds.map((id) => ({
      id,
      status: SYSTEM_TENANT_SUBSPACES.has(id) ? "restricted" : "implemented",
    }));
    const answering = snapshotIds.length - SYSTEM_TENANT_SUBSPACES.size;
    const s = summarize(resolveSubspaces(probes, false));
    expect(s.responding).toBe(answering);
    expect(s.graded).toBe(answering);
    expect(s.snapshotTotal).toBe(snapshotIds.length);
    expect(s.restricted).toBe(SYSTEM_TENANT_SUBSPACES.size);
    expect(s.pending).toBe(0);
  });

  describe("notResponding", () => {
    /** A manifest row as a live-probed one with `cellStatus`. */
    const row = (
      id: string,
      cellStatus: CellStatus,
      overrides: Partial<ResolvedSubspace> = {}
    ): ResolvedSubspace => {
      const entry = manifest.subspaces.find((s) => s.id === id);
      if (!entry) throw new Error(`no manifest row ${id}`);
      return { ...entry, liveProbed: true, cellStatus, ...overrides };
    };

    it("lists the live-probed rows the live count leaves out, in the order given", () => {
      const s = summarize([
        row("schema", "implemented"),
        row("deps", "blind"),
        row("release", "partial"),
        row("workers", "error"),
        row("worktree", "served"),
        row("infra", "restricted"),
        row("memory", "probing"),
        row("health", "unknown"),
        // Not live-probed: claims and drift are no observer's silence.
        row("gates", "interactive", { liveProbed: false }),
        row("ast", "planned", { liveProbed: false }),
        row("config", "not-served", { liveProbed: false }),
      ]);
      expect(s.notResponding.map((r) => r.id)).toEqual([
        "deps",
        "workers",
        "health",
      ]);
      expect(s.graded).toBe(6);
      expect(s.notResponding).toHaveLength(s.graded - s.responding - s.pending);
    });

    it("lists a report door only when it fails, and then counts it in the total", () => {
      const door = { doorShape: "report" as const };
      const schema = row("schema", "implemented");
      const answered = summarize([
        schema,
        row("merge_economics", "served", door),
      ]);
      expect(answered.notResponding).toEqual([]);
      expect(answered.graded).toBe(1);

      const failed = summarize([schema, row("merge_economics", "error", door)]);
      expect(failed.notResponding.map((r) => r.id)).toEqual([
        "merge_economics",
      ]);
      expect(failed.graded).toBe(2);
    });
  });

  it("counts built from the manifest claim alone, independent of the probe", () => {
    const claimed = manifest.subspaces.filter(
      (s) =>
        s.research_status === "implemented" || s.research_status === "partial"
    ).length;
    expect(summarize(resolveSubspaces([], false)).built).toBe(claimed);
    expect(summarize(resolveSubspaces(undefined, true)).built).toBe(claimed);
  });
});

/** One served-catalog row (coord `twin_probe_door.rs` `served_entry` shape). */
function catalogEntry(
  subspace: string,
  overrides: Partial<TwinCatalogEntry> = {}
): TwinCatalogEntry {
  return {
    id: subspace,
    subspace,
    symbol: `Ξ_${subspace}`,
    twin: "process",
    stages: ["operate"],
    description: subspace,
    query_tool: `coord_query_${subspace}`,
    kind: "snapshot",
    declared_status: "live",
    params: [],
    snapshot: true,
    access: "system_tenant",
    door: `/coord/twin/${subspace}/verdict`,
    door_shape: "verdict_wrapper",
    observed: null,
    ...overrides,
  };
}

/**
 * A stubbed catalog declaring `release` and `worktree` (report-shaped) on the
 * twin door, `workers` (a manifest `snapshot` row) and the admin `outbound`
 * envelope door; `delivery` has a door but is neither a snapshot nor an
 * envelope. `schema` — a manifest snapshot row — is NOT declared.
 */
function stubCatalog(): TwinCatalogResponse {
  const entries = [
    catalogEntry("release"),
    catalogEntry("worktree", { door_shape: "report", access: "tenant" }),
    catalogEntry("workers", { access: "coord_internal" }),
    catalogEntry("outbound", {
      snapshot: false,
      door: "/admin/coord/outbound-budget",
      door_shape: "envelope",
      access: null,
    }),
    catalogEntry("delivery", {
      kind: "parameterized",
      snapshot: false,
      access: "tenant",
    }),
  ];
  return { entries, total: entries.length };
}

function rowById(rows: ReturnType<typeof resolveSubspaces>, id: string) {
  const row = rows.find((r) => r.id === id);
  if (!row) throw new Error(`no manifest row ${id}`);
  return row;
}

describe("declaredProbes", () => {
  it("declares the snapshot entries and the envelope door, keyed by sub-space", () => {
    const declared = declaredProbes(stubCatalog());
    expect([...(declared?.keys() ?? [])].sort()).toEqual([
      "outbound",
      "release",
      "workers",
      "worktree",
    ]);
  });

  it("is UNKNOWN (null) without a declaration, never an empty declaration", () => {
    expect(declaredProbes(undefined)).toBeNull();
    expect(
      declaredProbes({ entries: [], total: 0, coord_error: "coord down" })
    ).toBeNull();
    // A coord predating the declaration serves no `snapshot` flag at all.
    const legacy = {
      entries: [{ id: "release", description: "x", query_tool: "t" }],
      total: 1,
    } as unknown as TwinCatalogResponse;
    expect(declaredProbes(legacy)).toBeNull();
  });
});

describe("resolveSubspaces joined to coord's catalog", () => {
  const probes: SubspaceProbe[] = [
    { id: "release", status: "implemented", door_shape: "verdict_wrapper" },
    { id: "worktree", status: "served", door_shape: "report" },
    { id: "workers", status: "partial", door_shape: "verdict_wrapper" },
    // coord's admin outbound door, as it really answers (`outboundEnvelope`).
    {
      id: "outbound",
      status: "implemented",
      door_shape: "envelope",
      metrics: outboundEnvelope({ drift: "burning", ageSeconds: 12 }),
    },
  ];

  it("live-probes exactly the rows coord declares", () => {
    const rows = resolveSubspaces(probes, false, stubCatalog());
    const live = rows.filter((r) => r.liveProbed).map((r) => r.id);
    expect(live.sort()).toEqual(["outbound", "release", "workers", "worktree"]);
  });

  it("renders a manifest snapshot row coord does not declare as not served by coord", () => {
    const schema = rowById(
      resolveSubspaces(probes, false, stubCatalog()),
      "schema"
    );
    expect(schema.query_kind).toBe("snapshot");
    expect(schema.liveProbed).toBe(false);
    expect(schema.cellStatus).toBe("not-served");
  });

  it("reads the envelope door's cell like any other verdict", () => {
    const outbound = rowById(
      resolveSubspaces(probes, false, stubCatalog()),
      "outbound"
    );
    expect(outbound.cellStatus).toBe("implemented");
    expect(outbound.doorShape).toBe("envelope");
    expect(outbound.metrics).toEqual(
      outboundEnvelope({ drift: "burning", ageSeconds: 12 })
    );
  });

  it("keeps a report door's cell served — neither healthy nor partial", () => {
    const worktree = rowById(
      resolveSubspaces(probes, false, stubCatalog()),
      "worktree"
    );
    expect(worktree.cellStatus).toBe("served");
    expect(worktree.doorShape).toBe("report");
  });

  it("keeps a declared row the probe has not answered probing, then error", () => {
    expect(
      rowById(resolveSubspaces(undefined, true, stubCatalog()), "workers")
        .cellStatus
    ).toBe("probing");
    expect(
      rowById(resolveSubspaces([], false, stubCatalog()), "workers").cellStatus
    ).toBe("error");
  });

  it("maps a per-cell 403 to the restricted status, never error", () => {
    const refused: SubspaceProbe[] = [
      ...probes.filter((p) => p.id !== "release"),
      { id: "release", status: "restricted" },
    ];
    const release = rowById(
      resolveSubspaces(refused, false, stubCatalog()),
      "release"
    );
    expect(release.cellStatus).toBe("restricted");
  });

  it("counts a served report as live-probed but not responding", () => {
    const summary = summarize(resolveSubspaces(probes, false, stubCatalog()));
    expect(summary.snapshotTotal).toBe(4);
    // release + workers + outbound answer a verdict; worktree is a report.
    expect(summary.responding).toBe(3);
    // ...so the live gauge's denominator leaves the report out.
    expect(summary.served).toBe(1);
    expect(summary.graded).toBe(3);
  });

  it("resolves every declared row UNKNOWN, with why, while the probe holds no reading", () => {
    // The backend's degraded matrix: a stand-in error per declared id.
    const standIns: SubspaceProbe[] = probes.map((p) => ({
      id: p.id,
      status: "error",
      error: "coord_unavailable",
    }));
    const reason =
      "coord's live probe could not be made: coord could not be reached";
    // Read as an answer, each stand-in is an observer error — the lie.
    expect(
      rowById(resolveSubspaces(standIns, false, stubCatalog()), "workers")
        .cellStatus
    ).toBe("error");
    const rows = resolveSubspaces(standIns, false, stubCatalog(), reason);
    for (const id of ["outbound", "release", "workers", "worktree"]) {
      const row = rowById(rows, id);
      expect(row.cellStatus, id).toBe("unknown");
      expect(row.unknownReason, id).toBe(reason);
      expect(row.error, id).toBeUndefined();
    }
    // Whatever the cells say: a real-looking answer is no reading either.
    expect(
      rowById(resolveSubspaces(probes, false, stubCatalog(), reason), "release")
        .cellStatus
    ).toBe("unknown");
    // What is not probed live is the manifest's, reading or not.
    expect(rowById(rows, "schema").cellStatus).toBe("not-served");
    expect(rowById(rows, "schema").unknownReason).toBeUndefined();
  });

  it("falls back to the manifest's snapshot rows, and any probed row, without a catalog", () => {
    const rows = resolveSubspaces(
      [{ id: "metrics", status: "implemented" }],
      false
    );
    expect(rowById(rows, "schema").liveProbed).toBe(true);
    // A probe came back for a row the manifest calls parameterized: the
    // backend probed it because coord declared it, so it is live here too.
    expect(rowById(rows, "metrics").liveProbed).toBe(true);
    expect(rowById(rows, "metrics").cellStatus).toBe("implemented");
  });
});

describe("unlistedDeclaredProbes", () => {
  it("names the probes coord declares that the manifest has no row for", () => {
    const catalog = stubCatalog();
    catalog.entries.push(
      catalogEntry("zz_new_probe"),
      catalogEntry("aa_other")
    );
    expect(unlistedDeclaredProbes(catalog)).toEqual([
      "aa_other",
      "zz_new_probe",
    ]);
    // Every declared probe the manifest lists is not "unlisted".
    expect(unlistedDeclaredProbes(stubCatalog())).toEqual([]);
    expect(unlistedDeclaredProbes(undefined)).toEqual([]);
  });
});

describe("allProbesRestricted", () => {
  it("is true only when every probe was refused", () => {
    expect(
      allProbesRestricted({
        subspaces: [
          { id: "release", status: "restricted" },
          { id: "memory", status: "restricted" },
        ],
        probed: 2,
        restricted: true,
      })
    ).toBe(true);
    // A backend that flagged a matrix with one refused cell is not trusted to
    // hide the cells that answered.
    expect(
      allProbesRestricted({
        subspaces: [
          { id: "release", status: "restricted" },
          { id: "memory", status: "implemented" },
        ],
        probed: 2,
        restricted: true,
      })
    ).toBe(false);
    expect(
      allProbesRestricted({
        subspaces: [{ id: "release", status: "restricted" }],
        probed: 1,
        restricted: false,
      })
    ).toBe(false);
    expect(allProbesRestricted(undefined)).toBe(false);
  });
});

describe("probeAnswered", () => {
  // Every cell status there is: STATUS_STYLES is a Record over CellStatus.
  const ALL = Object.keys(STATUS_STYLES) as CellStatus[];

  it("is true only where the status is the live probe's answer for the row", () => {
    expect(
      ALL.filter((cellStatus) =>
        probeAnswered({ liveProbed: true, cellStatus })
      ).sort()
    ).toEqual([
      "blind",
      "error",
      "implemented",
      "partial",
      "restricted",
      "served",
    ]);
  });

  it("is false while the probe is in flight or holds no reading — nothing has answered", () => {
    expect(probeAnswered({ liveProbed: true, cellStatus: "probing" })).toBe(
      false
    );
    expect(probeAnswered({ liveProbed: true, cellStatus: "unknown" })).toBe(
      false
    );
  });

  it("is false for every row this page does not probe", () => {
    for (const cellStatus of ALL) {
      expect(probeAnswered({ liveProbed: false, cellStatus }), cellStatus).toBe(
        false
      );
    }
  });

  it("follows the rows resolveSubspaces makes, with coord's catalog held", () => {
    const outbound = (rows: ReturnType<typeof resolveSubspaces>) =>
      rows.find((r) => r.id === "outbound")!;
    const catalog = stubCatalog();
    expect(
      probeAnswered(outbound(resolveSubspaces(undefined, true, catalog)))
    ).toBe(false);
    expect(
      probeAnswered(
        outbound(
          resolveSubspaces(
            undefined,
            false,
            catalog,
            "coord's live probe could not be made: coord could not be reached"
          )
        )
      )
    ).toBe(false);
    expect(
      probeAnswered(
        outbound(
          resolveSubspaces(
            [{ id: "outbound", status: "implemented", door_shape: "envelope" }],
            false,
            catalog
          )
        )
      )
    ).toBe(true);
  });
});
