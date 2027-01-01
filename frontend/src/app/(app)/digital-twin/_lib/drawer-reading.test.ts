import { describe, expect, it } from "vitest";

import {
  RETAINED_LEAD,
  drawerRawReading,
  drawerSummary,
  ownReadAnswered,
  ownReadOf,
  readingOf,
  type OwnRead,
  type OwnReadQuery,
} from "./drawer-reading";
import { manifest } from "./resolve";
import { outboundEnvelope } from "./test-catalog";
import { presentedWords } from "./words/presented";
import type {
  DoorShape,
  RawVerdictResponse,
  ResolvedSubspace,
  VerdictMetrics,
} from "./types";
import { operatorWords } from "./words/operator";

const READ_AT = Date.parse("2026-10-23T11:57:00Z");
const PROBE_AT = Date.parse("2026-10-23T11:55:00Z");
const HTTP_502 = new Error(
  "GET /api/v1/digital-twin/subspace/schema/raw failed: 502 - upstream"
);

const BODY: RawVerdictResponse = {
  subspace: "schema",
  tool: "coord_query_migration_state",
  verdict: {
    coverage: 1,
    credibility: 0.95,
    staleness_seconds: 30,
    provenance: "alembic_graph",
    drift_class: "none",
  },
};

function query(fields: Partial<OwnReadQuery>): OwnReadQuery {
  return {
    data: undefined,
    isLoading: false,
    isError: false,
    error: null,
    dataUpdatedAt: 0,
    ...fields,
  };
}

describe("ownReadOf — the drawer's read, by what its latest attempt did", () => {
  const CASES: [string, OwnReadQuery, OwnRead["kind"]][] = [
    ["nothing held, nothing failed, nothing in flight", query({}), "unmade"],
    ["no answer, one in flight", query({ isLoading: true }), "in-flight"],
    [
      "an answer (a refetch may be on its way)",
      query({ data: BODY, dataUpdatedAt: READ_AT }),
      "answered",
    ],
    [
      "an earlier answer kept by react-query after the latest read FAILED",
      query({
        data: BODY,
        dataUpdatedAt: READ_AT,
        isError: true,
        error: HTTP_502,
      }),
      "retained",
    ],
    [
      "a failed read with nothing kept",
      query({ isError: true, error: HTTP_502 }),
      "failed",
    ],
  ];

  for (const [name, q, kind] of CASES) {
    it(`reads ${name} as ${kind}`, () => {
      expect(ownReadOf(true, q, true, "verdict_wrapper").kind).toBe(kind);
    });
  }

  it("counts only an answer the latest read made as answered — never the data react-query keeps", () => {
    const answered = ownReadOf(
      true,
      query({ data: BODY }),
      true,
      "verdict_wrapper"
    );
    const retained = ownReadOf(
      true,
      query({ data: BODY, isError: true, error: HTTP_502 }),
      true,
      "verdict_wrapper"
    );
    expect(ownReadAnswered(answered)).toBe(true);
    expect(ownReadAnswered(retained)).toBe(false);
    // An answer that carried no reading is no reading either.
    const empty = ownReadOf(
      true,
      query({ data: { subspace: "schema", tool: "t" } as RawVerdictResponse }),
      true,
      "verdict_wrapper"
    );
    expect(empty.kind).toBe("answered");
    expect(ownReadAnswered(empty)).toBe(false);
  });

  it("dates an answer by when it was read, and an undated one by nothing", () => {
    const own = ownReadOf(
      true,
      query({ data: BODY, dataUpdatedAt: READ_AT }),
      true,
      "verdict_wrapper"
    );
    expect(own).toMatchObject({ kind: "answered", readAt: READ_AT });
    expect(
      ownReadOf(true, query({ data: BODY }), true, "verdict_wrapper")
    ).toMatchObject({
      readAt: null,
    });
  });

  it("names the browser offline only when it is, and has no read where the row has none", () => {
    expect(ownReadOf(true, query({}), false, "verdict_wrapper")).toEqual({
      kind: "unmade",
      online: false,
    });
    expect(
      ownReadOf(false, query({ data: BODY }), true, "verdict_wrapper")
    ).toEqual({
      kind: "none",
    });
  });
});

function row(
  id: string,
  doorShape: DoorShape,
  extra: Partial<ResolvedSubspace> = {}
): ResolvedSubspace {
  const entry = manifest.subspaces.find((s) => s.id === id);
  if (!entry) throw new Error(`no manifest row ${id}`);
  return {
    ...entry,
    liveProbed: true,
    doorShape,
    cellStatus: "implemented",
    ...extra,
  };
}

/**
 * coord's admin outbound door's answer as the backend serves it: its worst
 * bucket's age, 12 s when read.
 */
const METRICS: VerdictMetrics = outboundEnvelope({
  drift: "nominal",
  ageSeconds: 12,
});

/** The same answer from a backend that predates carrying that age. */
const METRICS_UNDATED: VerdictMetrics = outboundEnvelope({
  drift: "nominal",
  ageSeconds: null,
});

const PROBE = { refreshFailed: false, error: null, asOf: PROBE_AT };
const PROBE_HELD = {
  refreshFailed: true,
  error: new Error("GET /api/v1/digital-twin/subspaces failed: 502 - x"),
  asOf: PROBE_AT,
};

describe("drawerSummary — a row the drawer reads itself", () => {
  const schema = row("schema", "verdict_wrapper");

  it("shows a current answer as Live, dated by its read, its staleness as of then", () => {
    const own = ownReadOf(
      true,
      query({ data: BODY, dataUpdatedAt: READ_AT }),
      true,
      "verdict_wrapper"
    );
    const summary = drawerSummary({
      row: schema,
      probe: PROBE,
      ageLimit: null,
      own,
      presenting: false,
    });
    expect(summary?.lines).toEqual([]);
    expect(summary?.reading).toMatchObject({
      retained: false,
      source: operatorWords.sources.drawer,
      asOf: READ_AT,
    });
    expect(summary?.reading?.prose).toContain(
      "its data was 30s stale when read, from alembic_graph."
    );
    expect(summary?.reading?.prose).not.toMatch(/data is/);
    expect(summary?.reading?.envelope?.heading).toBe(
      operatorWords.drawer.liveEnvelope
    );
    expect(summary?.reading?.envelope?.facts).toContainEqual({
      label: "Freshness when read",
      value: "30s stale",
    });
  });

  it("leads a kept answer with the failure, introduces it as the last read, and never heads it Live", () => {
    const own = ownReadOf(
      true,
      query({
        data: BODY,
        dataUpdatedAt: READ_AT,
        isError: true,
        error: HTTP_502,
      }),
      true,
      "verdict_wrapper"
    );
    for (const presenting of [false, true]) {
      const summary = drawerSummary({
        row: schema,
        probe: PROBE,
        ageLimit: null,
        own,
        presenting,
        words: presenting ? presentedWords : undefined,
      });
      expect(summary?.lines.map((l) => l.kind)).toEqual([
        "read-error",
        "read-retained",
      ]);
      expect(summary?.lines[1]?.text).toBe(RETAINED_LEAD);
      expect(summary?.reading).toMatchObject({
        retained: true,
        asOf: READ_AT,
      });
      expect(summary?.reading?.envelope?.heading).toBe(
        presenting
          ? "About this reading, as last made"
          : operatorWords.drawer.retainedEnvelope
      );
    }
    // The upstream text is the operator's alone.
    expect(
      drawerSummary({
        row: schema,
        probe: PROBE,
        ageLimit: null,
        own,
        presenting: true,
        words: presentedWords,
      })?.lines[0]?.text
    ).toBe(
      "The details for this panel could not be loaded (the service reported an error). The status below was read separately."
    );
  });

  it("says a report door's failure is its report's, and points at the raw report in operator mode only", () => {
    const worktree = row("worktree", "report", { cellStatus: "served" });
    const report: RawVerdictResponse = {
      subspace: "worktree",
      tool: "coord_list_worktrees",
      verdict: { worktrees: 3 },
    };
    const failed = ownReadOf(
      true,
      query({ isError: true, error: HTTP_502 }),
      true,
      "report"
    );
    expect(
      drawerSummary({
        row: worktree,
        probe: PROBE,
        ageLimit: null,
        own: failed,
        presenting: true,
        words: presentedWords,
      })?.lines[0]?.text
    ).toBe(
      "The details for this panel could not be loaded (the service reported an error). The status below was read separately."
    );
    const answered = ownReadOf(true, query({ data: report }), true, "report");
    const prose = (presenting: boolean) =>
      drawerSummary({
        row: worktree,
        probe: PROBE,
        ageLimit: null,
        own: answered,
        presenting,
        words: presenting ? presentedWords : undefined,
      })?.reading?.prose;
    expect(prose(false)).toContain("The raw data below is the report.");
    expect(prose(true)).toBe(
      "This part answered with a report this page does not score."
    );
    expect(
      drawerSummary({
        row: worktree,
        probe: PROBE,
        ageLimit: null,
        own: answered,
        presenting: false,
      })?.reading?.envelope
    ).toBeNull();
  });

  it("names its own read in every line about it, the one in flight included", () => {
    const say = (q: OwnReadQuery) =>
      drawerSummary({
        row: schema,
        probe: PROBE,
        ageLimit: null,
        own: ownReadOf(true, q, true, "verdict_wrapper"),
        presenting: true,
        words: presentedWords,
      })?.lines.map((l) => l.text);
    expect(say(query({ isLoading: true }))).toEqual([
      "This panel's own reading is being made…",
    ]);
    expect(say(query({ isError: true, error: HTTP_502 }))).toEqual([
      "The details for this panel could not be loaded (the service reported an error). The status below was read separately.",
    ]);
  });

  it("reads a twin-door verdict that omits its staleness as live when read: coord omits it on a live answer", () => {
    const fresh = { ...BODY.verdict };
    delete fresh.staleness_seconds;
    const own = ownReadOf(
      true,
      query({ data: { ...BODY, verdict: fresh }, dataUpdatedAt: READ_AT }),
      true,
      "verdict_wrapper"
    );
    const reading = drawerSummary({
      row: schema,
      probe: PROBE,
      ageLimit: null,
      own,
      presenting: false,
    })?.reading;
    expect(reading?.prose).toContain(
      "its data was live when read, from alembic_graph."
    );
    expect(reading?.envelope?.facts).toContainEqual({
      label: "Freshness when read",
      value: "live",
    });
  });

  it("says an answer that carried no verdict did, and shows no reading", () => {
    const own = ownReadOf(
      true,
      query({ data: { subspace: "schema", tool: "t" } as RawVerdictResponse }),
      true,
      "verdict_wrapper"
    );
    const summary = drawerSummary({
      row: schema,
      probe: PROBE,
      ageLimit: null,
      own,
      presenting: false,
    });
    expect(summary).toEqual({
      lines: [
        {
          kind: "read-empty",
          text: "This drawer's own read of the observer answered with no verdict.",
        },
      ],
      reading: null,
    });
  });
});

describe("drawerSummary — an envelope door, read by the probe", () => {
  it("shows the probe's current answer as Live, dated by the probe", () => {
    const outbound = row("outbound", "envelope", { metrics: METRICS });
    const summary = drawerSummary({
      row: outbound,
      probe: PROBE,
      ageLimit: null,
      own: { kind: "none" },
      presenting: false,
    });
    expect(summary?.lines).toEqual([]);
    expect(summary?.reading).toMatchObject({
      retained: false,
      source: operatorWords.sources.probe,
      asOf: PROBE_AT,
    });
    expect(summary?.reading?.envelope?.heading).toBe(
      operatorWords.drawer.liveEnvelope
    );
  });

  it("dates it by its worst bucket's age, and says so: the class is that bucket's, and the answer has no age of its own", () => {
    const outbound = row("outbound", "envelope", { metrics: METRICS });
    for (const probe of [PROBE, PROBE_HELD]) {
      for (const presenting of [false, true]) {
        const reading = drawerSummary({
          row: outbound,
          probe,
          own: { kind: "none" },
          presenting,
          words: presenting ? presentedWords : undefined,
        })?.reading;
        expect(reading?.prose).toBe(
          presenting
            ? "Outside services: within its limit. The reading counts as covering 100% of it, with a trust rating of 95%, and one group in it was 12 s old when read."
            : "Outbound is classified “nominal”. Coverage 100%, credibility 95%; its worst bucket's data was 12s stale when read, from persisted_oplog."
        );
        expect(reading?.prose).not.toMatch(/its data was/);
        expect(reading?.envelope?.facts).toContainEqual(
          presenting
            ? { label: "Age when read", value: "12 s old (one group in it)" }
            : {
                label: "Freshness when read",
                value: "12s stale (worst bucket)",
              }
        );
      }
    }
  });

  it("says its age is UNKNOWN when none was served, never live, and blames no one", () => {
    const outbound = row("outbound", "envelope", { metrics: METRICS_UNDATED });
    for (const probe of [PROBE, PROBE_HELD]) {
      for (const presenting of [false, true]) {
        const reading = drawerSummary({
          row: outbound,
          probe,
          own: { kind: "none" },
          presenting,
          words: presenting ? presentedWords : undefined,
        })?.reading;
        expect(reading?.prose).toBe(
          presenting
            ? "Outside services: within its limit. The reading counts as covering 100% of it, with a trust rating of 95%; the reading came without its age, so its age is UNKNOWN."
            : "Outbound is classified “nominal”. Coverage 100%, credibility 95%, from persisted_oplog; no age was served for this reading, so its freshness when read is UNKNOWN."
        );
        expect(reading?.prose).not.toMatch(/\blive\b|coord reported/);
        expect(reading?.envelope?.facts).toContainEqual(
          presenting
            ? {
                label: "Age when read",
                value: "UNKNOWN",
                unknownReason: "the reading came without its age",
              }
            : {
                label: "Freshness when read",
                value: "UNKNOWN",
                unknownReason: "no age was served for this reading",
              }
        );
      }
    }
  });

  it("names a held answer the probe's last, after its failure, never Live", () => {
    const outbound = row("outbound", "envelope", { metrics: METRICS });
    const summary = drawerSummary({
      row: outbound,
      probe: PROBE_HELD,
      ageLimit: null,
      own: { kind: "none" },
      presenting: true,
      words: presentedWords,
    });
    expect(summary?.lines.map((l) => l.text)).toEqual([
      "The latest live reading failed (the service reported an error).",
      RETAINED_LEAD,
    ]);
    expect(summary?.reading?.envelope?.heading).toBe(
      "About this reading, as last made"
    );
    expect(summary?.reading?.asOf).toBe(PROBE_AT);
  });

  it("says when the answer carried no envelope, current or last", () => {
    const refused = row("outbound", "envelope", { cellStatus: "restricted" });
    const say = (probe: typeof PROBE) =>
      drawerSummary({
        row: refused,
        probe,
        own: { kind: "none" },
        presenting: false,
      })?.lines.map((l) => l.text);
    expect(say(PROBE)).toEqual(["The probe returned no credibility envelope."]);
    expect(say(PROBE_HELD)).toEqual([
      "Coord's live probe's latest read failed (HTTP 502).",
      "Its last answer carried no credibility envelope.",
    ]);
  });

  it("has no Summary with no probe answer to describe", () => {
    for (const cellStatus of ["unknown", "probing"] as const) {
      expect(
        drawerSummary({
          row: row("outbound", "envelope", { cellStatus }),
          probe: PROBE_HELD,
          ageLimit: null,
          own: { kind: "none" },
          presenting: false,
        }),
        cellStatus
      ).toBeNull();
    }
  });
});

describe("readingOf — a verdict or a report, by the door, else by the body", () => {
  const REPORT: RawVerdictResponse = {
    subspace: "worktree",
    tool: "coord_list_worktrees",
    verdict: { worktrees: 3 },
  };

  it("takes a declared door's word for what it answers with", () => {
    expect(readingOf(BODY, "verdict_wrapper")?.kind).toBe("verdict");
    expect(readingOf(REPORT, "report")?.kind).toBe("report");
    // A verdict door's answer that is no verdict carries no reading.
    expect(readingOf(REPORT, "verdict_wrapper")).toBeNull();
  });

  it("reads the body's own shape when the door's is unknown, so a report is never summarized as a verdict", () => {
    for (const shape of [null, undefined]) {
      expect(readingOf(BODY, shape)?.kind).toBe("verdict");
      expect(readingOf(REPORT, shape)?.kind).toBe("report");
    }
  });

  it("finds no reading in a body that carries none", () => {
    expect(
      readingOf(
        { subspace: "schema", tool: "t" } as RawVerdictResponse,
        "verdict_wrapper"
      )
    ).toBeNull();
    expect(
      readingOf(
        {
          subspace: "schema",
          tool: "t",
          verdict: null,
        } as unknown as RawVerdictResponse,
        null
      )
    ).toBeNull();
  });
});

describe("drawerRawReading — the JSON the operator may open", () => {
  it("is the answer the drawer read, and says when it is the last one kept", () => {
    expect(
      drawerRawReading(
        ownReadOf(true, query({ data: BODY }), true, "verdict_wrapper")
      )
    ).toEqual({
      json: BODY.verdict,
      kind: "verdict",
      tool: "coord_query_migration_state",
      retained: false,
    });
    expect(
      drawerRawReading(
        ownReadOf(
          true,
          query({ data: BODY, isError: true, error: HTTP_502 }),
          true,
          "verdict_wrapper"
        )
      )
    ).toEqual({
      json: BODY.verdict,
      kind: "verdict",
      tool: "coord_query_migration_state",
      retained: true,
    });
    expect(
      drawerRawReading(
        ownReadOf(true, query({ isLoading: true }), true, "verdict_wrapper")
      )
    ).toBeNull();
  });
});

describe("the backend's reading beside coord's answer", () => {
  const surfaces = [{ surface: "ecs", target: "coord", verdict: {} }];
  const body: RawVerdictResponse = {
    subspace: "release",
    tool: "coord_query_release_state",
    verdict: { surfaces },
    reading: {
      drift_class: "none",
      coverage: 1,
      credibility: 0.9,
      staleness_seconds: 30,
      age_basis: "oldest_surface",
      surfaces_total: 2,
      surfaces_unread: 1,
    },
  };
  const read = (data: RawVerdictResponse, shape: DoorShape) =>
    ownReadOf(true, query({ data, dataUpdatedAt: READ_AT }), true, shape);

  it("makes an answer that lists places a reading, and leaves its raw JSON as it came", () => {
    const own = read(body, "verdict_wrapper");
    expect(ownReadAnswered(own)).toBe(true);
    const row = manifest.subspaces.find((s) => s.id === "release")!;
    const summary = drawerSummary({
      row: { ...row, doorShape: "verdict_wrapper" } as ResolvedSubspace,
      probe: { failed: false, refreshFailed: false, asOf: null } as never,
      ageLimit: null,
      own,
      presenting: false,
    });
    expect(summary?.reading?.prose).toContain(
      "1 of 2 readings did not settle the state."
    );
    expect(drawerRawReading(own, false)?.json).toEqual({ surfaces });
  });

  it("is not used for a report, and its absence leaves the answer no reading", () => {
    expect(readingOf(body, "report")).toMatchObject({
      kind: "report",
      value: { surfaces },
    });
    expect(
      readingOf({ ...body, reading: undefined }, "verdict_wrapper")
    ).toBeNull();
  });
});
