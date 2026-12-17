/**
 * Unit tests for ci-npm-audit-gate.mjs (plan
 * 2026-12-07-qontinui-web-has-89-open-npm-advisories-that-no-plan-fixes,
 * Phase 2 step 2). All I/O is injected, and the clock too, except in two
 * places: npmAudit's own job is to write a temp dir, and the last describe
 * block runs the script as the workflow does (`node
 * scripts/ci-npm-audit-gate.mjs`, a child process) against a throwaway git
 * repository and a stand-in `npm`. No test reaches the npm registry or
 * api.github.com.
 *
 * Collected by vitest (`scripts/*.test.mjs` in vitest.config.ts) under the
 * suite's default jsdom environment: src/test/setup.ts touches `window`, so a
 * `node` environment pragma would break the setup file. The gate therefore
 * passes string URLs (jsdom replaces the global URL) and builds its fetch
 * timeout signal defensively.
 *
 *   npx vitest run scripts/ci-npm-audit-gate.test.mjs
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

import {
  AUDIT_ARGS,
  AUDIT_REGISTRY,
  AuditUnreadable,
  EXIT,
  GateUsageError,
  LOCK_FILE,
  MANIFEST_FILE,
  STATE,
  WAIVERS_FILE,
  auditCommand,
  auditEnv,
  auditSpawnOptions,
  exitForError,
  escapeAnnotation,
  gitReadFile,
  gitResolveRev,
  isEntryPath,
  lockPackageCount,
  logLine,
  main,
  makeDateReader,
  makeRealGit,
  npmAudit,
  parseAudit,
  parseLock,
  parseWaivers,
  printable,
  readAdvisoryDate,
  resolveBase,
  runGate,
  scopeOf,
  summaryBlock,
} from "./ci-npm-audit-gate.mjs";

const NOW = new Date("2026-12-17T12:00:00Z");
const DAY_MS = 24 * 60 * 60 * 1000;
const daysAgo = (n) => new Date(NOW.getTime() - n * DAY_MS).toISOString();
const daysAhead = (n) => new Date(NOW.getTime() + n * DAY_MS).toISOString().slice(0, 10);
const PLAN = "2026-12-07-qontinui-web-has-89-open-npm-advisories-that-no-plan-fixes";

// Valid-alphabet GHSA ids for fixtures.
const G = {
  a: "GHSA-2222-3333-4444",
  b: "GHSA-5555-6666-7777",
  c: "GHSA-8888-9999-cccc",
};

// ------------------------------------------------- npm v2 report fixtures
// Shaped like npm's `auditReportVersion` 2 output: arborist's vuln.js toJSON
// for a `vulnerabilities` entry, metavuln-calculator's advisory.js for a
// `via` object.

let source = 1100000;
/** One advisory object as npm puts it in a `via` list. */
function via(name, ghsa, severity, extra = {}) {
  return {
    source: source++,
    name,
    dependency: name,
    title: `${name} advisory`,
    url: `https://github.com/advisories/${ghsa}`,
    severity,
    cwe: ["CWE-400"],
    cvss: { score: 7.5, vectorString: "CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:H" },
    range: "<2.0.0",
    ...extra,
  };
}

/** One `vulnerabilities` entry: its severity is the worst over its whole via chain. */
function vuln(name, severity, vias, { nodes = [`node_modules/${name}`] } = {}) {
  return { name, severity, isDirect: false, via: vias, effects: [], range: "<2.0.0", nodes, fixAvailable: true };
}

function report(vulns = [], total = 2) {
  return JSON.stringify({
    auditReportVersion: 2,
    vulnerabilities: Object.fromEntries(vulns.map((v) => [v.name, v])),
    metadata: {
      vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: vulns.length },
      dependencies: { prod: total, dev: 0, optional: 0, peer: 0, peerOptional: 0, total },
    },
  });
}

const high = (name, ghsa = G.a) => vuln(name, "high", [via(name, ghsa, "high")]);

const PKG = '{"name":"fixture","version":"1.0.0"}';
/** A lockfileVersion 3 lock listing `names`; `marker` makes two otherwise equal locks differ. */
function lockOf(names, marker = "", flags = {}) {
  return JSON.stringify({
    name: "fixture",
    lockfileVersion: 3,
    requires: true,
    marker,
    packages: {
      "": { name: "fixture", version: "1.0.0" },
      ...Object.fromEntries(names.map((n) => [`node_modules/${n}`, { version: "1.0.0", ...(flags[n] ?? {}) }])),
    },
  });
}
const LOCK_A = lockOf(["left-pad", "lodash"], "A");
const LOCK_B = lockOf(["left-pad", "lodash"], "B");

function waiver(ghsa, pkg, extra = {}) {
  return { ghsa, package: pkg, reason: "dev scope: a fixture advisory; fixed by phase 3", expires: daysAhead(10), plan: PLAN, phase: 3, ...extra };
}

/** A fake repo at BASE and HEAD, an audit stub keyed by lock content, and a date stub keyed by GHSA. */
function harness({ baseLock = LOCK_A, headLock = LOCK_A, audits, waivers, dates = {}, now = NOW }) {
  const tree = (lock) => (lock === null ? { [MANIFEST_FILE]: PKG } : { [MANIFEST_FILE]: PKG, [LOCK_FILE]: lock });
  const head = tree(headLock);
  if (waivers !== undefined) head[WAIVERS_FILE] = typeof waivers === "string" ? waivers : JSON.stringify(waivers);
  // Files answer by sha only, as resolveRev names them: a read by the symbolic
  // rev finds nothing, so every test pins that the gate reads by sha.
  const bySha = { "sha-BASE": tree(baseLock), "sha-HEAD": head };
  const h = { audited: [], dateCalls: [], logs: [], pauses: 0, reads: [] };
  h.deps = {
    base: "BASE",
    head: "HEAD",
    now,
    resolveRev: (rev) => (bySha[`sha-${rev}`] ? `sha-${rev}` : null),
    readFile: (rev, path) => {
      h.reads.push(rev);
      return bySha[rev]?.[path] ?? null;
    },
    audit: (files) => {
      h.audited.push(files);
      const out = audits[files["package-lock.json"]];
      return typeof out === "function" ? out(h.audited.length) : { stdout: out };
    },
    readDate: async (ghsa) => {
      h.dateCalls.push(ghsa);
      return dates[ghsa] ?? { created: daysAgo(30), updated: null };
    },
    log: (l) => h.logs.push(l),
    pause: () => {
      h.pauses++;
    },
  };
  return h;
}

/** HEAD's lock is LOCK_A, unchanged from BASE: the diff arm is skipped. */
const unchanged = (headReport, waivers, dates) => harness({ audits: { [LOCK_A]: headReport }, waivers, dates });
/** BASE has LOCK_A, HEAD has LOCK_B. */
const changed = (baseReport, headReport, waivers, dates) =>
  harness({ headLock: LOCK_B, audits: { [LOCK_A]: baseReport, [LOCK_B]: headReport }, waivers, dates });

const linesWith = (r, ...parts) => r.lines.filter((l) => parts.every((p) => l.includes(p)));
const statesIn = (line) => Object.values(STATE).filter((s) => line.includes(s));

// ================================================ Phase 2 step 2: the arms

describe("arm 1 — a high (package, GHSA) at HEAD and not at BASE fails", () => {
  it("fails the diff arm (exit 3) with the state `new at HEAD`, even inside its grace", async () => {
    const h = changed(report(), report([high("left-pad")]), undefined, { [G.a]: { created: daysAgo(1), updated: null } });
    const r = await runGate(h.deps);
    expect(r.exitCode).toBe(EXIT.diff);
    expect(r.fired).toEqual(["diff"]);
    expect(r.diff.introduced.map((a) => a.module)).toEqual(["left-pad"]);
    expect(linesWith(r, G.a, "left-pad", STATE.newAtHead)).toHaveLength(1);
    expect(r.annotations.some((a) => a.startsWith("::error title=npm audit gate (diff arm)::left-pad"))).toBe(true);
  });

  it("is not covered by a waiver: a change that adds a vulnerable dependency is stopped at that change", async () => {
    const h = changed(report(), report([high("left-pad")]), [waiver(G.a, "left-pad")]);
    const r = await runGate(h.deps);
    expect(r.exitCode).toBe(EXIT.diff);
    // The introduced advisory's date is read for its line, waiver or not.
    expect(h.dateCalls).toEqual([G.a]);
  });

  it("fires with the absolute arm (exit 5) when the new advisory is also past its grace", async () => {
    const r = await runGate(changed(report(), report([high("left-pad")])).deps);
    expect(r.exitCode).toBe(EXIT.both);
    expect(r.fired).toEqual(["diff", "absolute"]);
  });

  it("does not fire on a moderate, and an advisory present at BASE is not new", async () => {
    const moderate = vuln("lodash", "moderate", [via("lodash", G.b, "moderate")]);
    const r = await runGate(changed(report([high("left-pad")]), report([high("left-pad"), moderate]), [waiver(G.a, "left-pad")]).deps);
    expect(r.exitCode).toBe(EXIT.pass);
    expect(r.diff.introduced).toEqual([]);
  });

  it("counts every HEAD advisory as new when BASE has no lock", async () => {
    const h = harness({ baseLock: null, headLock: LOCK_B, audits: { [LOCK_B]: report([high("left-pad")]) }, waivers: [waiver(G.a, "left-pad")] });
    const r = await runGate(h.deps);
    expect(r.exitCode).toBe(EXIT.diff);
    expect(h.audited).toHaveLength(1);
  });

  it("is skipped, with no BASE audit, when both gated files are byte-identical", async () => {
    const h = unchanged(report([high("left-pad")]), [waiver(G.a, "left-pad")]);
    const r = await runGate(h.deps);
    expect(r.diff).toBeNull();
    expect(h.audited).toHaveLength(1);
    expect(r.lines.join("\n")).toContain("skipped: frontend/package.json and frontend/package-lock.json are byte-identical");
  });

  it("is skipped, saying why, when the run has no BASE", async () => {
    const h = unchanged(report([high("left-pad")]), [waiver(G.a, "left-pad")]);
    const r = await runGate({ ...h.deps, base: null, noBaseWhy: "a schedule run has no change to compare" });
    expect(r.exitCode).toBe(EXIT.pass);
    expect(r.lines.join("\n")).toContain("skipped: a schedule run has no change to compare");
  });
});

describe("arm 2 — a high older than its grace with no waiver fails", () => {
  it("fails the absolute arm (exit 4) with the state `past grace, no waiver`", async () => {
    const r = await runGate(unchanged(report([high("left-pad")])).deps);
    expect(r.exitCode).toBe(EXIT.absolute);
    expect(r.fired).toEqual(["absolute"]);
    expect(r.absolute.failing.map(({ advisory, state }) => [advisory.module, state])).toEqual([["left-pad", STATE.pastGrace]]);
  });

  it("fails a critical and an unrecognised severity too, and never a moderate or low", async () => {
    const r = await runGate(
      unchanged(
        report([
          vuln("left-pad", "critical", [via("left-pad", G.a, "critical")]),
          vuln("lodash", "moderate", [via("lodash", G.b, "moderate"), via("lodash", G.c, "low")]),
          vuln("weird", "high", [via("weird", G.c, "severe")]),
        ]),
      ).deps,
    );
    expect(r.absolute.failing.map(({ advisory }) => `${advisory.module} ${advisory.severity}`)).toEqual(["weird severe", "left-pad critical"]);
  });
});

describe("arm 3 — the same advisory with a valid waiver passes", () => {
  it("passes (exit 0), prints the waiver's owner beside the advisory, and reads no date for it", async () => {
    const h = unchanged(report([high("left-pad")]), [waiver(G.a, "left-pad")]);
    const r = await runGate(h.deps);
    expect(r.exitCode).toBe(EXIT.pass);
    expect(r.absolute.waived.map(({ advisory }) => advisory.module)).toEqual(["left-pad"]);
    expect(linesWith(r, G.a, "left-pad", `owner ${PLAN} phase 3`)).toHaveLength(1);
    expect(h.dateCalls).toEqual([]);
  });

  it("matches the GHSA case-insensitively and the package exactly", async () => {
    const upper = waiver(G.c.toUpperCase(), "left-pad");
    expect((await runGate(unchanged(report([high("left-pad", G.c)]), [upper]).deps)).exitCode).toBe(EXIT.pass);
    expect((await runGate(unchanged(report([high("left-pad", G.c)]), [waiver(G.c, "Left-Pad")]).deps)).exitCode).toBe(EXIT.absolute);
  });

  it("warns about a waiver that covers nothing, and about one within 7 days of expiry, naming the owner", async () => {
    const r = await runGate(unchanged(report([high("left-pad")]), [waiver(G.a, "left-pad", { expires: daysAhead(3) }), waiver(G.b, "lodash")]).deps);
    expect(r.exitCode).toBe(EXIT.pass);
    expect(r.annotations.some((a) => a.includes(`waiver ${G.b} (lodash, owner ${PLAN} phase 3) covers no advisory`))).toBe(true);
    expect(r.annotations.some((a) => a.includes(`waiver ${G.a} (left-pad) expires ${daysAhead(3)}, in 3 day(s); owner ${PLAN} phase 3`))).toBe(true);
  });
});

describe("arm 4 — an expired waiver, a waiver more than 30 days out and a waiver with no plan all fail", () => {
  it("an expired waiver covers nothing: the advisory fails with the state `waiver expired`", async () => {
    const r = await runGate(unchanged(report([high("left-pad")]), [waiver(G.a, "left-pad", { expires: daysAhead(-1) })]).deps);
    expect(r.exitCode).toBe(EXIT.absolute);
    expect(r.absolute.failing.map(({ state }) => state)).toEqual([STATE.waiverExpired]);
    expect(linesWith(r, G.a, "left-pad", STATE.waiverExpired)).toHaveLength(1);
  });

  it("an expired waiver alone is a warning, so bookkeeping never turns an unchanged tree red", async () => {
    const r = await runGate(unchanged(report([]), [waiver(G.a, "left-pad", { expires: daysAhead(-1) })]).deps);
    expect(r.exitCode).toBe(EXIT.pass);
    expect(r.annotations.some((a) => a.includes("EXPIRED"))).toBe(true);
  });

  it("a waiver more than 30 days out is invalid and fails, while exactly 30 days is valid", async () => {
    const r31 = await runGate(unchanged(report([high("left-pad")]), [waiver(G.a, "left-pad", { expires: daysAhead(31) })]).deps);
    expect(r31.exitCode).toBe(EXIT.absolute);
    expect(r31.absolute.problems.join("\n")).toContain("31 days out; a waiver may run at most 30 days");
    expect(r31.absolute.failing.map(({ state }) => state)).toEqual([STATE.waiverInvalid]);
    const r30 = await runGate(unchanged(report([high("left-pad")]), [waiver(G.a, "left-pad", { expires: daysAhead(30) })]).deps);
    expect(r30.exitCode).toBe(EXIT.pass);
  });

  it("keeps a waiver valid through its expires day (UTC) at any hour, and counts its 30 days from the UTC day", () => {
    const list = (expires) => JSON.stringify([waiver(G.a, "left-pad", { expires })]);
    for (const t of ["2026-12-17T00:00:00.000Z", "2026-12-17T12:00:00.000Z", "2026-12-17T23:59:59.999Z"]) {
      const at = new Date(t);
      expect(parseWaivers(list("2026-12-17"), at).valid, t).toHaveLength(1);
      expect(parseWaivers(list("2026-12-16"), at).expired, t).toHaveLength(1);
      expect(parseWaivers(list("2027-01-16"), at).valid, t).toHaveLength(1);
      expect(parseWaivers(list("2027-01-17"), at).problems, t).toHaveLength(1);
    }
  });

  it("a waiver with no plan is invalid and fails, with the state `waiver invalid`", async () => {
    const noPlan = waiver(G.a, "left-pad");
    delete noPlan.plan;
    const r = await runGate(unchanged(report([high("left-pad")]), [noPlan]).deps);
    expect(r.exitCode).toBe(EXIT.absolute);
    expect(r.absolute.problems.join("\n")).toContain("`plan` must be the stem of the plan");
    expect(linesWith(r, G.a, "left-pad", STATE.waiverInvalid)).toHaveLength(1);
  });

  it("an invalid waiver fires the arm even when what it names is inside its grace", async () => {
    const noPlan = waiver(G.a, "left-pad");
    delete noPlan.plan;
    const r = await runGate(unchanged(report([high("left-pad")]), [noPlan], { [G.a]: { created: daysAgo(1), updated: null } }).deps);
    expect(r.exitCode).toBe(EXIT.absolute);
    expect(r.absolute.failing).toEqual([]);
    expect(r.annotations.some((a) => a.startsWith("::error title=npm audit gate (absolute arm)::waiver invalid:"))).toBe(true);
  });

  it.each([
    ["a plan that is not a stem", { plan: "the npm plan, phase 3" }, "`plan`"],
    ["a stem whose date is not real", { plan: "2026-02-31-some-plan" }, "`plan`"],
    ["a phase of 0", { phase: 0 }, "`phase`"],
    ["a phase written as a string", { phase: "3" }, "`phase`"],
    ["no phase", { phase: undefined }, "`phase`"],
    ["no expiry", { expires: undefined }, "`expires`"],
    ["a roll-over expiry", { expires: "2027-02-30" }, "`expires`"],
    ["a reason with a backtick", { reason: "see `npm ls`" }, "`reason`"],
    ["a reason on two lines", { reason: "one\ntwo" }, "`reason`"],
    ["an empty reason", { reason: "  " }, "`reason`"],
    ["a package that is not an npm name", { package: "left pad" }, "`package`"],
    ["a GHSA id that is not one", { ghsa: "CVE-2026-1234" }, "`ghsa`"],
  ])("rejects %s", (_label, extra, field) => {
    const w = parseWaivers(JSON.stringify([waiver(G.a, "left-pad", extra)]), NOW);
    expect(w.valid).toEqual([]);
    expect(w.problems).toHaveLength(1);
    expect(w.problems[0]).toContain(field);
  });

  it("refuses a waivers file that is not a JSON array as no verdict (exit 1)", async () => {
    for (const text of ['{"ghsa":"x"}', "not json"]) {
      const r = await runGate(unchanged(report([]), text).deps);
      expect(r.exitCode).toBe(EXIT.noVerdict);
    }
  });

  it("announces an absent waivers file as an empty list", async () => {
    const r = await runGate(unchanged(report([])).deps);
    expect(r.exitCode).toBe(EXIT.pass);
    expect(r.lines.join("\n")).toContain("no frontend/npm-audit-waivers.json at HEAD: the waiver list is empty.");
  });
});

describe("arm 5 — an advisory inside its grace warns and passes", () => {
  it("passes (exit 0) and warns how many days are left", async () => {
    const r = await runGate(unchanged(report([high("left-pad")]), undefined, { [G.a]: { created: daysAgo(2), updated: null } }).deps);
    expect(r.exitCode).toBe(EXIT.pass);
    expect(r.absolute.inGrace.map((a) => a.module)).toEqual(["left-pad"]);
    expect(r.annotations.some((a) => a.startsWith("::warning") && a.includes("fails this gate in 5 day(s) unless fixed or waived"))).toBe(true);
  });

  it("lets `updated` extend the grace, but never past 14 days after `created`", async () => {
    const at = async (created, updated) =>
      (await runGate(unchanged(report([high("left-pad")]), undefined, { [G.a]: { created: daysAgo(created), updated: daysAgo(updated) } }).deps)).exitCode;
    expect(await at(10, 2)).toBe(EXIT.pass); // updated + 7 = 5 days from now; created + 14 = 4 days from now
    expect(await at(15, 1)).toBe(EXIT.absolute); // created + 14 passed a day ago, however recent the update
    expect(await at(9, 9)).toBe(EXIT.absolute); // no update: created + 7 passed 2 days ago
  });

  it("keeps an advisory in grace through the last instant of its window, and fails it one millisecond later", async () => {
    const at = async (now) =>
      (await runGate(harness({ audits: { [LOCK_A]: report([high("left-pad")]) }, dates: { [G.a]: { created: daysAgo(7), updated: null } }, now }).deps)).exitCode;
    expect(await at(NOW)).toBe(EXIT.pass);
    expect(await at(new Date(NOW.getTime() + 1))).toBe(EXIT.absolute);
  });
});

describe("arm 6 — an unparseable audit report fails as UNKNOWN", () => {
  it("prints `could not audit`, lists no advisory, and exits 1 after two attempts", async () => {
    const h = unchanged("{not json");
    const r = await runGate(h.deps);
    expect(r.exitCode).toBe(EXIT.noVerdict);
    expect(r.verdict).toBe("unknown");
    const text = r.lines.join("\n");
    expect(text).toContain("could not audit: ");
    expect(text).not.toMatch(/GHSA-|left-pad|lodash/);
    expect(r.annotations).toEqual([expect.stringMatching(/^::error title=npm audit gate::could not audit: /)]);
    expect(h.audited).toHaveLength(2);
    expect(h.pauses).toBe(1);
  });

  it.each([
    ["an empty report", ""],
    ["npm's error object (ENOLOCK)", '{"error":{"code":"ENOLOCK","summary":"This command requires an existing lockfile.","detail":""}}'],
    [
      "npm's error object (registry unreachable)",
      '{"message":"request to https://registry.npmjs.org/-/npm/v1/security/advisories/bulk failed, reason: connect ECONNREFUSED","error":{"summary":"","detail":""}}',
    ],
    ["another report version", JSON.stringify({ auditReportVersion: 1, advisories: {}, metadata: {} })],
    ["a report with no dependency count", JSON.stringify({ auditReportVersion: 2, vulnerabilities: {}, metadata: {} })],
  ])("treats %s as unreadable, never as clean", async (_label, stdout) => {
    const r = await runGate(unchanged(stdout).deps);
    expect(r.exitCode).toBe(EXIT.noVerdict);
    expect(r.lines.join("\n")).toContain("could not audit: ");
  });

  it("names npm's own reason: the unreachable registry, the missing lock, npm that did not run", async () => {
    const unreachable = await runGate(unchanged('{"message":"request failed, reason: connect ECONNREFUSED 127.0.0.1:9","error":{"summary":"","detail":""}}').deps);
    expect(unreachable.lines.join("\n")).toContain("ECONNREFUSED");
    const noLock = await runGate(unchanged('{"error":{"code":"ENOLOCK","summary":"This command requires an existing lockfile."}}').deps);
    expect(noLock.lines.join("\n")).toContain("ENOLOCK");
    const h = harness({ audits: { [LOCK_A]: () => ({ error: new Error("spawn npm ENOENT") }) } });
    expect((await runGate(h.deps)).lines.join("\n")).toContain("could not audit: npm did not run: spawn npm ENOENT");
  });

  it("names the side that could not be audited, so a BASE outage is not read as HEAD's fault", async () => {
    const r = await runGate(changed("{not json", report([high("left-pad")])).deps);
    expect(r.exitCode).toBe(EXIT.noVerdict);
    expect(r.lines.join("\n")).toMatch(/could not audit: the report is not JSON .*\(the BASE audit\)/);
    const head = await runGate(unchanged("{not json").deps);
    expect(head.lines.join("\n")).toContain("(the HEAD audit)");
  });

  it("passes when the second attempt reads a report", async () => {
    const h = harness({ audits: { [LOCK_A]: (n) => ({ stdout: n === 1 ? "" : report([]) }) } });
    const r = await runGate(h.deps);
    expect(r.exitCode).toBe(EXIT.pass);
    expect(h.logs.some((l) => l.includes("head audit attempt 1 unreadable"))).toBe(true);
  });

  it("refuses an unreadable or absent lock without running npm", async () => {
    const bad = harness({ headLock: "lockfile: no", audits: {} });
    const r = await runGate(bad.deps);
    expect(r.exitCode).toBe(EXIT.noVerdict);
    expect(r.lines.join("\n")).toContain("could not audit: frontend/package-lock.json is unreadable");
    expect(bad.audited).toEqual([]);
    const absent = harness({ headLock: null, audits: {} });
    expect((await runGate(absent.deps)).lines.join("\n")).toContain("could not audit: frontend/package-lock.json is absent at HEAD");
  });
});

describe("arm 7 — a failing high's line names its package, GHSA, severity, date and state", () => {
  it("prints severity, GHSA, package, exactly one state and the advisory's date on one line", async () => {
    const r = await runGate(unchanged(report([high("left-pad")])).deps);
    const failing = linesWith(r, G.a, "left-pad");
    expect(failing).toHaveLength(1);
    expect(failing[0]).toMatch(/^ {2}high {5}GHSA-2222-3333-4444 {2}left-pad {2}past grace, no waiver {2}published 2026-11-17 \(30d ago\)/);
    expect(statesIn(failing[0])).toEqual([STATE.pastGrace]);
  });

  it("names the update when it moved the advisory's date", async () => {
    const r = await runGate(unchanged(report([high("left-pad")]), undefined, { [G.a]: { created: daysAgo(40), updated: daysAgo(20) } }).deps);
    expect(linesWith(r, G.a, "published 2026-11-07 (40d ago), updated 2026-11-27")).toHaveLength(1);
  });
});

// ======================================================= the npm v2 report

describe("parseAudit — npm's auditReportVersion 2 report", () => {
  it("keys (package, GHSA) on via objects, skips via strings, and reads severity from the via object", () => {
    const report2 = report([
      vuln("follow-redirects", "high", [via("follow-redirects", G.a, "high")]),
      // axios is high only because of follow-redirects (the string); its own advisory is moderate.
      vuln("axios", "high", ["follow-redirects", via("axios", G.b, "moderate")]),
    ]);
    const m = parseAudit(report2);
    expect([...m.values()].map((a) => [a.module, a.advisoryId, a.severity])).toEqual([
      ["follow-redirects", G.a, "high"],
      ["axios", G.b, "moderate"],
    ]);
    expect(m.dependencyCount).toBe(2);
  });

  it("takes the GHSA from the url, in one spelling", () => {
    const m = parseAudit(report([vuln("x", "high", [via("x", "ghsa-2222-3333-4444", "high", { url: "https://github.com/advisories/ghsa-2222-3333-4444/" })])]));
    expect([...m.values()][0].advisoryId).toBe(G.a);
  });

  it("folds one GHSA listed for several ranges into one advisory with every range and the worst severity", () => {
    const m = parseAudit(
      report([vuln("ws", "high", [via("ws", G.a, "moderate", { range: ">=7.0.0 <7.5.14" }), via("ws", G.a, "high", { range: ">=8.0.0 <8.23.0" })])]),
    );
    expect(m.size).toBe(1);
    const [a] = m.values();
    expect(a.severity).toBe("high");
    expect(a.vulnerable).toBe(">=7.0.0 <7.5.14 || >=8.0.0 <8.23.0");
  });

  it("refuses a judged advisory with no GHSA in its url, naming it, and keeps an unjudged one", () => {
    const noGhsa = (severity) => report([vuln("x", severity, [via("x", G.a, severity, { url: "https://npmjs.com/advisories/1234" })])]);
    expect(() => parseAudit(noGhsa("high"))).toThrow(AuditUnreadable);
    expect(() => parseAudit(noGhsa("high"))).toThrow(/a high advisory for x .*carries no GHSA id/);
    const m = parseAudit(noGhsa("low"));
    expect(m.size).toBe(1);
    expect([...m.values()][0].severity).toBe("low");
  });

  it("refuses a vulnerabilities entry with no via list", () => {
    expect(() => parseAudit(report([{ name: "x", severity: "high", nodes: [] }]))).toThrow(AuditUnreadable);
  });

  it("labels each advisory's scope from the lock's flags", () => {
    const packages = JSON.parse(lockOf(["a", "b", "c"], "", { a: { dev: true }, b: { optional: true } })).packages;
    expect(scopeOf(["node_modules/a"], packages)).toBe("dev");
    expect(scopeOf(["node_modules/b"], packages)).toBe("optional");
    expect(scopeOf(["node_modules/a", "node_modules/c"], packages)).toBe("prod");
    expect(scopeOf(["node_modules/zzz"], packages)).toBe("?");
  });
});

describe("the count check — the report must cover every package the lock lists", () => {
  it("fails as UNKNOWN when the report counts fewer dependencies than the lock lists", async () => {
    const h = unchanged(report([], 1));
    const r = await runGate(h.deps);
    expect(r.exitCode).toBe(EXIT.noVerdict);
    expect(r.lines.join("\n")).toContain("could not audit: the report counts 1 dependencies but frontend/package-lock.json lists 2 packages");
    expect(h.audited).toHaveLength(2);
  });

  it("counts lock packages without the root or link entries", () => {
    const packages = { "": { name: "root" }, "node_modules/a": {}, "node_modules/b": { dev: true }, "node_modules/c": { link: true, resolved: "c" } };
    expect(lockPackageCount(packages)).toBe(2);
    expect(() => parseLock('{"lockfileVersion":1,"dependencies":{}}')).toThrow(/no `packages` map/);
  });
});

// ================================================================ dates

/** A fetch stand-in: `answers` is a list of responses or errors, one per call. */
function fakeFetch(answers) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    const a = answers[Math.min(calls.length, answers.length) - 1];
    if (a instanceof Error) throw a;
    return {
      ok: a.status >= 200 && a.status < 300,
      status: a.status,
      headers: { get: (k) => (a.headers ?? {})[k.toLowerCase()] ?? null },
      json: async () => a.body,
      text: async () => JSON.stringify(a.body ?? ""),
    };
  };
  return { fetch, calls };
}
const advisoryBody = (ghsa, published, updated = published) => ({ ghsa_id: ghsa, published_at: published, updated_at: updated });

describe("advisory dates — GET api.github.com/advisories/<GHSA>, twice tried", () => {
  it("retries once after a pause, and reads published_at and updated_at", async () => {
    const { fetch, calls } = fakeFetch([{ status: 503 }, { status: 200, body: advisoryBody(G.a, daysAgo(9), daysAgo(3)) }]);
    let pauses = 0;
    const d = await readAdvisoryDate(G.a, { fetch, headers: {}, pause: () => pauses++ });
    expect(d).toEqual({ created: daysAgo(9), published: daysAgo(9), reviewed: null, updated: daysAgo(3) });
    expect(calls.map((c) => c.url)).toEqual([`https://api.github.com/advisories/${G.a}`, `https://api.github.com/advisories/${G.a}`]);
    expect(pauses).toBe(1);
  });

  it("is unreadable after two failures, saying why", async () => {
    expect(await readAdvisoryDate(G.a, { fetch: fakeFetch([new Error("socket hang up")]).fetch, headers: {} })).toEqual({
      unreadable: "request failed (socket hang up)",
    });
    expect(await readAdvisoryDate(G.a, { fetch: fakeFetch([{ status: 403, headers: { "x-ratelimit-remaining": "0" } }]).fetch, headers: {} })).toEqual({
      unreadable: "HTTP 403 (rate limit exhausted)",
    });
    expect(await readAdvisoryDate(G.a, { fetch: fakeFetch([{ status: 200, body: advisoryBody(G.b, daysAgo(9)) }]).fetch, headers: {} })).toEqual({
      unreadable: "the answer is not this advisory",
    });
    expect(await readAdvisoryDate(G.a, { fetch: fakeFetch([{ status: 200, body: advisoryBody(G.a, null) }]).fetch, headers: {} })).toEqual({
      unreadable: "the answer has no readable published_at",
    });
  });

  it("dates the advisory from GitHub's review when that came after publication, and from publication otherwise", async () => {
    const read = (extra) =>
      readAdvisoryDate(G.a, { fetch: fakeFetch([{ status: 200, body: { ...advisoryBody(G.a, daysAgo(30)), ...extra } }]).fetch, headers: {} });
    expect(await read({ github_reviewed_at: daysAgo(2) })).toEqual({ created: daysAgo(2), published: daysAgo(30), reviewed: daysAgo(2), updated: daysAgo(30) });
    expect((await read({ github_reviewed_at: daysAgo(31) })).created).toBe(daysAgo(30));
    expect((await read({ github_reviewed_at: null })).created).toBe(daysAgo(30));
    expect(await read({ github_reviewed_at: "not a date" })).toMatchObject({ created: daysAgo(30), reviewed: null });
  });

  it("sends GitHub's REST headers, and the token only when GITHUB_TOKEN is set", async () => {
    const withToken = fakeFetch([{ status: 200, body: advisoryBody(G.a, daysAgo(9)) }]);
    await makeDateReader({ fetch: withToken.fetch, env: { GITHUB_TOKEN: "test-token-value" }, pause: () => {} })(G.a);
    expect(withToken.calls[0].init.headers).toMatchObject({
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      Authorization: "Bearer test-token-value",
    });
    const without = fakeFetch([{ status: 200, body: advisoryBody(G.a, daysAgo(9)) }]);
    await makeDateReader({ fetch: without.fetch, env: {}, pause: () => {} })(G.a);
    expect(without.calls[0].init.headers.Authorization).toBeUndefined();
  });

  it("counts an unreadable date as old, prints `date unreadable` beside it, and reports the read failure apart", async () => {
    const r = await runGate(unchanged(report([high("left-pad")]), undefined, { [G.a]: { unreadable: "HTTP 502" } }).deps);
    expect(r.exitCode).toBe(EXIT.absolute);
    expect(r.absolute.failing).toHaveLength(1);
    const line = linesWith(r, G.a, "left-pad", STATE.pastGrace);
    expect(line).toHaveLength(1);
    expect(line[0]).toContain("date unreadable");
    const warning = r.lines.filter((l) => l.includes("could not read the date of 1 advisory(ies)"));
    expect(warning).toHaveLength(1);
    expect(warning[0]).toContain(`${G.a}: HTTP 502`);
    expect(warning[0]).toContain("not an extra advisory");
    expect(statesIn(warning[0])).toEqual([]);
  });

  it("reads each GHSA once, and only where a date decides a verdict or fills a failure line", async () => {
    // G.a is against two packages (one read), G.b is unwaived, G.c is waived (not read).
    const lock3 = lockOf(["left-pad", "lodash", "waived-one"]);
    const head = report([high("left-pad", G.a), vuln("lodash", "high", [via("lodash", G.a, "high"), via("lodash", G.b, "high")]), high("waived-one", G.c)], 3);
    const h = harness({ headLock: lock3, audits: { [lock3]: head }, waivers: [waiver(G.c, "waived-one")] });
    const r = await runGate({ ...h.deps, base: null, noBaseWhy: "absolute arm only" });
    expect(r.exitCode).toBe(EXIT.absolute);
    expect([...h.dateCalls].sort()).toEqual([G.a, G.b]);
  });
});

// ================================================================ BASE

function fakeGit({ head = "1".repeat(40), mergeBases = {}, ancestors = [], parent = "2".repeat(40), fetchOk = true } = {}) {
  const calls = [];
  return {
    calls,
    revParse(rev) {
      calls.push(["revParse", rev]);
      return rev === "HEAD" ? head : rev === "HEAD^" ? parent : null;
    },
    fetch(refspecs, opts) {
      calls.push(["fetch", refspecs, opts]);
      return fetchOk;
    },
    isShallow: () => false,
    mergeBase(a, b) {
      calls.push(["mergeBase", a, b]);
      return mergeBases[b] ?? null;
    },
    isAncestor: (a) => ancestors.includes(a),
  };
}

describe("resolveBase — BASE for each Actions event", () => {
  it.each(["schedule", "workflow_dispatch"])("has no BASE for a %s run, says why, and touches no git", (eventName) => {
    const git = fakeGit();
    const r = resolveBase({ eventName, ref: "refs/heads/main" }, git);
    expect(r.base).toBeNull();
    expect(r.how).toContain(`a ${eventName} run has no change to compare`);
    expect(r.how).toContain("the diff arm is skipped");
    expect(git.calls).toEqual([]);
  });

  it("uses the merge-base with the PR base on pull_request", () => {
    const base = "3".repeat(40);
    const r = resolveBase({ eventName: "pull_request", prBaseSha: base }, fakeGit({ mergeBases: { [base]: base } }));
    expect(r).toEqual({ base, how: `merge-base of HEAD with PR base ${base}` });
    expect(() => resolveBase({ eventName: "pull_request" }, fakeGit())).toThrow(GateUsageError);
  });

  it("uses the push's `before` on main when it is an ancestor", () => {
    const before = "4".repeat(40);
    expect(resolveBase({ eventName: "push", ref: "refs/heads/main", before }, fakeGit({ ancestors: [before] })).base).toBe(before);
  });

  it("refuses an unknown BASE on a non-trunk ref rather than comparing the last commit", () => {
    expect(() => resolveBase({ eventName: "push", ref: "refs/heads/merge-candidate/x" }, fakeGit({ fetchOk: false }))).toThrow(GateUsageError);
  });
});

/** A linear history `tag-0` (the root, or a child of `root`) .. `tag-(n-1)` (the tip). */
function chain(tag, n, root = null) {
  const parents = {};
  for (let i = 0; i < n; i++) parents[`${tag}-${i}`] = i ? [`${tag}-${i - 1}`] : root ? [root] : [];
  return parents;
}

const MAIN_SPEC = "+refs/heads/main:refs/remotes/origin/main";
const MAIN_TRACKING = "refs/remotes/origin/main";

/**
 * The job's shallow clone behind resolveBase's git interface. `parents` is the
 * remote's commit graph (sha -> parent shas, first parent first); the clone
 * starts as actions/checkout leaves it, holding HEAD alone, and its shallow
 * boundary is every held commit whose parents it does not hold. fetch() keeps
 * the contract resolveBase states: `depth: N` holds N commits from each tip and
 * skips a tip already held unless `refetch`; `deepen: N` holds N more commits
 * below every boundary commit; `depth: "unshallow"` holds everything. Each
 * answer comes from what is held, never through the boundary.
 */
function shallowClone(parents, { head, main = head }) {
  const held = new Set([head]);
  const boundary = new Set((parents[head] ?? []).length ? [head] : []);
  let mainRef = null;
  const calls = [];
  const holdFrom = (tip, depth) => {
    let layer = [tip];
    for (let gen = 1; layer.length && gen <= depth; gen++) {
      const next = [];
      for (const c of layer) {
        const complete = held.has(c) && !boundary.has(c);
        held.add(c);
        if (gen < depth) {
          boundary.delete(c);
          next.push(...(parents[c] ?? []));
        } else if (!complete && (parents[c] ?? []).length) {
          boundary.add(c);
        }
      }
      layer = next;
    }
  };
  const resolveRef = (r) => (r === MAIN_TRACKING ? mainRef : held.has(r) ? r : null);
  /** `c` and every held commit below it, never through the boundary. */
  const reach = (c) => {
    const seen = new Set();
    const stack = [c];
    while (stack.length) {
      const x = stack.pop();
      if (seen.has(x)) continue;
      seen.add(x);
      if (!boundary.has(x)) stack.push(...(parents[x] ?? []).filter((p) => held.has(p)));
    }
    return seen;
  };
  return {
    calls,
    fetches: () => calls.filter((c) => c[0] === "fetch").map((c) => [c[1], c[2]]),
    revParse(rev) {
      if (rev === "HEAD") return head;
      if (rev === "HEAD^") return boundary.has(head) ? null : (parents[head] ?? [])[0] ?? null;
      return resolveRef(rev);
    },
    fetch(refspecs, opts) {
      calls.push(["fetch", refspecs, opts]);
      if (refspecs.includes(MAIN_SPEC)) mainRef = main;
      if (opts.depth === "unshallow") for (const c of [...boundary]) holdFrom(c, Infinity);
      else if (opts.deepen !== undefined) for (const c of [...boundary]) holdFrom(c, opts.deepen + 1);
      else {
        for (const r of refspecs) {
          const tip = r === MAIN_SPEC ? main : r;
          if (!held.has(tip) || opts.refetch) holdFrom(tip, opts.depth);
        }
      }
      return true;
    },
    isShallow: () => boundary.size > 0,
    mergeBase(a, b) {
      calls.push(["mergeBase", a, b]);
      const ra = resolveRef(a);
      const rb = resolveRef(b);
      if (!ra || !rb) return null;
      const fromB = reach(rb);
      const common = [...reach(ra)].filter((c) => fromB.has(c));
      // The best common ancestors: those below no other common ancestor.
      const below = new Set();
      const stack = common.flatMap((c) => (boundary.has(c) ? [] : (parents[c] ?? []).filter((p) => held.has(p))));
      while (stack.length) {
        const x = stack.pop();
        if (below.has(x)) continue;
        below.add(x);
        if (!boundary.has(x)) stack.push(...(parents[x] ?? []).filter((p) => held.has(p)));
      }
      return common.filter((c) => !below.has(c)).sort()[0] ?? null;
    },
    isAncestor(a, b) {
      calls.push(["isAncestor", a, b]);
      const ra = resolveRef(a);
      const rb = resolveRef(b);
      return Boolean(ra && rb && reach(rb).has(ra));
    },
  };
}

describe("resolveBase — what a shallow CI clone has to fetch", () => {
  it("needs no deepening for a PR whose base is the merge commit's first parent: the depth-2 refetch of HEAD holds it", () => {
    const parents = { ...chain("m", 10), "p-0": ["m-6"], merge: ["m-9", "p-0"] };
    const git = shallowClone(parents, { head: "merge" });
    expect(resolveBase({ eventName: "pull_request", prBaseSha: "m-9" }, git)).toEqual({ base: "m-9", how: "merge-base of HEAD with PR base m-9" });
    expect(git.fetches()).toEqual([
      [["merge"], { depth: 2, refetch: true }],
      [["m-9"], { depth: 1 }],
    ]);
  });

  it("deepens by 50 commits, not the whole history, when the PR base moved past the merge commit's first parent", () => {
    const parents = { ...chain("m", 12), "p-0": ["m-5"], merge: ["m-7", "p-0"] };
    const git = shallowClone(parents, { head: "merge" });
    expect(resolveBase({ eventName: "pull_request", prBaseSha: "m-11" }, git)).toEqual({ base: "m-7", how: "merge-base of HEAD with PR base m-11" });
    expect(git.fetches()).toEqual([
      [["merge"], { depth: 2, refetch: true }],
      [["m-11"], { depth: 1 }],
      [["merge", "m-11"], { deepen: 50 }],
    ]);
  });

  it("reaches a multi-commit push's `before` with one bounded deepening, never unshallowing", () => {
    const git = shallowClone(chain("m", 200), { head: "m-199" });
    expect(resolveBase({ eventName: "push", ref: "refs/heads/main", before: "m-196" }, git)).toEqual({ base: "m-196", how: "push 'before' m-196" });
    expect(git.fetches()).toEqual([
      [["m-199"], { depth: 2, refetch: true }],
      [["m-196"], { depth: 1 }],
      [["m-199", "m-196"], { deepen: 50 }],
    ]);
  });

  it("unshallows only after deepening by 50 and then by 1000 commits has not reached `before`", () => {
    const logs = [];
    const git = shallowClone(chain("m", 1300), { head: "m-1299" });
    expect(resolveBase({ eventName: "push", ref: "refs/heads/main", before: "m-100" }, git, (l) => logs.push(l)).base).toBe("m-100");
    expect(git.fetches().slice(2)).toEqual([
      [["m-1299", "m-100"], { deepen: 50 }],
      [["m-1299", "m-100"], { deepen: 1000 }],
      [["m-1299", "m-100"], { depth: "unshallow" }],
    ]);
    expect(logs.filter((l) => l.includes("unshallowing"))).toHaveLength(1);
  });

  it("falls back to HEAD^, with a warning, after a force push: main's merge-base with the pushed main is HEAD itself", () => {
    const parents = { ...chain("m", 10), "old-4": ["m-3"], "old-5": ["old-4"] };
    const logs = [];
    const git = shallowClone(parents, { head: "m-9" });
    expect(resolveBase({ eventName: "push", ref: "refs/heads/main", before: "old-5" }, git, (l) => logs.push(l))).toEqual({
      base: "m-8",
      how: "HEAD^ (LAST RESORT)",
    });
    expect(logs.some((l) => l.includes("push 'before' old-5 is not an ancestor of HEAD (force push?)"))).toBe(true);
    expect(logs.some((l) => l.startsWith("::warning title=npm audit gate::BASE fell back to HEAD^"))).toBe(true);
  });

  it("refuses a non-trunk ref whose history shares no commit with main, after deepening as far as it goes", () => {
    const git = shallowClone({ ...chain("m", 5), ...chain("x", 5) }, { head: "x-4", main: "m-4" });
    expect(() => resolveBase({ eventName: "push", ref: "refs/heads/merge-candidate/x" }, git)).toThrow(
      "UNKNOWN BASE for refs/heads/merge-candidate/x: no merge-base between HEAD and origin/main, with the history deepened as far as it goes",
    );
  });
});

// ============================================================ sanitizing

describe("output sanitizing — no value can forge a workflow command", () => {
  it("printable() keeps a value to one line with no backticks, and marks a cut", () => {
    expect(printable("a\nb\r`c`\u0007")).toBe("a?b??c??");
    expect(printable("x".repeat(10), 4)).toBe("xxxx…");
  });

  it("logLine() replaces control characters and every legacy `##[` command", () => {
    expect(logLine("a\r\n::error::x")).toBe("a??::error::x");
    expect(logLine("x ##[error]y ##[##[z")).toBe("x ##?[error]y ##?[##?[z");
    expect(logLine("x ##[error]y")).not.toContain("##[");
  });

  it("summaryBlock() fences with more backticks than any run inside, under its heading", () => {
    const block = summaryBlock(["a ````` b"]);
    expect(block.startsWith("### npm audit gate\n\n``````\n")).toBe(true);
    expect(block.endsWith("\n``````\n")).toBe(true);
  });

  it("escapeAnnotation() escapes %, CR and LF in a command's message only", () => {
    expect(escapeAnnotation("::error title=t::50%\r\nnext")).toBe("::error title=t::50%25%0D%0Anext");
    expect(escapeAnnotation("plain 50%")).toBe("plain 50%");
  });
});

// ================================================================== main

/** A spawn stand-in answering the git reads main() makes, and npm with `npmOut`. */
function fakeSpawn(tree, npmOut) {
  const calls = [];
  const spawn = (cmd, args = [], opts = {}) => {
    calls.push({ cmd, args, opts });
    if (cmd === "git") {
      if (args[0] === "rev-parse") return { status: 0, stdout: `${"a".repeat(40)}\n`, stderr: "" };
      if (args[0] === "ls-tree") return { status: 0, stdout: tree[args.at(-1)] == null ? "" : `100644 blob x\t${args.at(-1)}\0`, stderr: "" };
      if (args[0] === "show") return { status: 0, stdout: tree[args[1].slice(args[1].indexOf(":") + 1)], stderr: "" };
      return { status: 1, stdout: "", stderr: `unexpected git ${args[0]}` };
    }
    // npm audit exits 1 when it finds advisories; the gate reads the report, not the code.
    return { status: 1, stdout: npmOut, stderr: "" };
  };
  return { spawn, calls };
}

/** A fetch stand-in answering every GHSA with a date 30 days before NOW. */
const datesFetch = () => async (url) => {
  const ghsa = url.split("/").pop();
  return { ok: true, status: 200, headers: { get: () => null }, json: async () => advisoryBody(ghsa, daysAgo(30)), text: async () => "" };
};

describe("main — the CLI", () => {
  const tree = { [MANIFEST_FILE]: PKG, [LOCK_FILE]: LOCK_A };

  it("refuses the local evidence doors in GitHub Actions (exit 2) before touching git or npm", async () => {
    for (const argv of [["--no-base"], ["--waivers", "w.json"], ["--now", "2026-12-24"], ["--base", "HEAD"], ["--head", "HEAD~1"]]) {
      const { spawn, calls } = fakeSpawn(tree, report([]));
      const out = [];
      expect(await main(argv, { spawn, env: { GITHUB_ACTIONS: "true" }, write: (t) => out.push(t) })).toBe(EXIT.usage);
      expect(calls).toEqual([]);
      expect(out.join("")).toContain(`--${argv[0].slice(2)} is a local evidence door and is refused in GitHub Actions`);
    }
    // `--head HEAD` names what the workflow judges anyway.
    const { spawn } = fakeSpawn(tree, report([]));
    const out = [];
    expect(await main(["--head", "HEAD"], { spawn, env: { GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "schedule" }, write: (t) => out.push(t), fetch: datesFetch() })).toBe(EXIT.pass);
    expect(out.join("")).toContain("a schedule run has no change to compare");
  });

  it("judges with a --waivers file and a --now clock, and no npm_config_* or NODE_ENV reaches npm", async () => {
    const { spawn, calls } = fakeSpawn(tree, report([high("left-pad")]));
    const out = [];
    const code = await main(["--no-base", "--waivers", "local.json", "--now", NOW.toISOString()], {
      spawn,
      env: { PATH: "/bin", NPM_CONFIG_AUDIT_LEVEL: "critical", npm_config_omit: "dev", NODE_ENV: "production", GITHUB_TOKEN: "test-token-value" },
      write: (t) => out.push(t),
      fetch: datesFetch(),
      readLocal: (p) => (p === "local.json" ? JSON.stringify([waiver(G.a, "left-pad")]) : null),
    });
    expect(code).toBe(EXIT.pass);
    const text = out.join("");
    expect(text).toContain("waivers are read from local.json (--waivers, a local evidence door)");
    expect(text).toContain(`owner ${PLAN} phase 3`);
    const npm = calls.find((c) => c.cmd !== "git");
    expect(Object.keys(npm.opts.env).filter((k) => /^(npm_config_|node_env$|github_token$)/i.test(k)).sort()).toEqual([
      "npm_config_globalconfig",
      "npm_config_update_notifier",
      "npm_config_userconfig",
    ]);
    expect(text).not.toContain("test-token-value");
  });

  it("reads the waivers file from git at HEAD's sha by its repo-relative path", async () => {
    const { spawn, calls } = fakeSpawn({ ...tree, [WAIVERS_FILE]: JSON.stringify([waiver(G.a, "left-pad")]) }, report([high("left-pad")]));
    const code = await main(["--no-base", "--now", NOW.toISOString()], { spawn, env: { PATH: "/bin" }, write: () => {}, fetch: datesFetch() });
    expect(code).toBe(EXIT.pass);
    expect(calls.some((c) => c.cmd === "git" && c.args[0] === "show" && c.args[1] === `${"a".repeat(40)}:${WAIVERS_FILE}`)).toBe(true);
  });

  it("reads every file by the sha it resolved, never by the symbolic rev, so a moving ref cannot mix two commits", async () => {
    const h = changed(report([]), report([]));
    expect((await runGate(h.deps)).exitCode).toBe(EXIT.pass);
    expect([...new Set(h.reads)].sort()).toEqual(["sha-BASE", "sha-HEAD"]);
  });

  it("prints every line through logLine(), so a value cannot start a workflow command", async () => {
    const forged = vuln("left-pad", "high", [via("left-pad", G.a, "high", { title: "x\r\n::error title=forged::y ##[error]z" })]);
    const { spawn } = fakeSpawn(tree, report([forged]));
    const out = [];
    const code = await main(["--no-base", "--now", NOW.toISOString()], { spawn, env: { PATH: "/bin" }, write: (t) => out.push(t), fetch: datesFetch() });
    expect(code).toBe(EXIT.absolute);
    const lines = out.join("").split("\n");
    expect(lines.some((l) => l.trimStart().startsWith("::error title=forged"))).toBe(false);
    expect(lines.join("\n")).not.toContain("##[error]");
  });

  it("prints a severity that is not one of npm's words as `?`, so a registry value cannot open a line as a workflow command", async () => {
    const forged = vuln("left-pad", "high", [via("left-pad", G.a, "::error title=forged::x")]);
    const { spawn } = fakeSpawn(tree, report([forged]));
    const out = [];
    const code = await main(["--no-base", "--now", NOW.toISOString()], { spawn, env: { PATH: "/bin" }, write: (t) => out.push(t), fetch: datesFetch() });
    expect(code).toBe(EXIT.absolute);
    const lines = out.join("").split("\n");
    expect(lines.filter((l) => l.trimStart().startsWith("::") && !/^::(error|warning) title=npm audit gate/.test(l))).toEqual([]);
    expect(lines.some((l) => /^ {2}\? {8}GHSA-2222-3333-4444 {2}left-pad {2}past grace, no waiver/.test(l))).toBe(true);
  });

  it("keeps a late-reviewed advisory in grace for 7 days from its review, printing both dates", async () => {
    const run = async (reviewed) => {
      const { spawn } = fakeSpawn(tree, report([high("left-pad")]));
      const fetch = async () => ({
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({ ...advisoryBody(G.a, daysAgo(30), reviewed ?? daysAgo(30)), github_reviewed_at: reviewed }),
        text: async () => "",
      });
      const out = [];
      const code = await main(["--no-base", "--now", NOW.toISOString()], { spawn, env: { PATH: "/bin" }, write: (t) => out.push(t), fetch });
      return { code, text: out.join("") };
    };
    const late = await run(daysAgo(2));
    expect(late.code).toBe(EXIT.pass);
    expect(late.text).toContain("in grace until 2026-12-22  published 2026-11-17, reviewed 2026-12-15 (2d ago)  scope");
    expect((await run(daysAgo(30))).code).toBe(EXIT.absolute);
    expect((await run(null)).code).toBe(EXIT.absolute);
  });

  it("writes the verdict to the step summary when GITHUB_STEP_SUMMARY is set", async () => {
    const dir = mkdtempSync(join(tmpdir(), "npm-audit-gate-test-"));
    try {
      const summary = join(dir, "summary.md");
      const { spawn } = fakeSpawn(tree, report([]));
      await main(["--no-base"], { spawn, env: { PATH: "/bin", GITHUB_STEP_SUMMARY: summary }, write: () => {}, fetch: datesFetch() });
      const text = readFileSync(summary, "utf8");
      expect(text).toContain("### npm audit gate");
      expect(text).toContain("PASS: neither arm fired.");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("exits 2 for a revision that does not resolve, and 1 for a git read that fails", async () => {
    const unresolved = await runGate({ ...harness({ audits: {} }).deps, head: "nope" }).catch((e) => e);
    expect(unresolved).toBeInstanceOf(GateUsageError);
    expect(exitForError(unresolved)).toBe(EXIT.usage);
    expect(exitForError(new Error("git show failed"))).toBe(EXIT.noVerdict);
  });
});

// ======================================================= the audit child

describe("the audit child — what npm sees", () => {
  it("runs npm audit over the lock only, every scope, against the public registry", () => {
    for (const flag of ["audit", "--package-lock-only", "--json", "--include=dev", "--include=optional", "--include=peer", `--registry=${AUDIT_REGISTRY}`]) {
      expect(AUDIT_ARGS).toContain(flag);
    }
    expect(auditCommand("linux")).toEqual({ command: "npm", args: [...AUDIT_ARGS], shell: false });
    expect(auditCommand("win32")).toEqual({ command: `npm ${AUDIT_ARGS.join(" ")}`, args: [], shell: true });
    expect(auditSpawnOptions("/d", {}, "linux").shell).toBe(false);
  });

  it("strips npm_config_* in any case, NODE_ENV and GITHUB_TOKEN, and points the two rc files at distinct empty files", () => {
    const env = auditEnv({ PATH: "/bin", Npm_Config_Registry: "https://evil.example/", npm_config_omit: "dev", NODE_ENV: "production", GITHUB_TOKEN: "t" }, "/scratch");
    expect(env.PATH).toBe("/bin");
    expect(env.Npm_Config_Registry).toBeUndefined();
    expect(env.npm_config_omit).toBeUndefined();
    expect(env.NODE_ENV).toBeUndefined();
    expect(env.GITHUB_TOKEN).toBeUndefined();
    expect(env.npm_config_userconfig).not.toBe(env.npm_config_globalconfig);
  });

  it("audits a fresh temp dir holding only package.json and package-lock.json, then removes it", () => {
    const runnerTemp = mkdtempSync(join(tmpdir(), "npm-audit-gate-test-"));
    try {
      let seen;
      const spawn = (command, args, opts) => {
        seen = {
          command,
          cwd: opts.cwd,
          files: readdirSync(opts.cwd).sort(),
          lock: readFileSync(join(opts.cwd, "package-lock.json"), "utf8"),
          rc: [opts.env.npm_config_userconfig, opts.env.npm_config_globalconfig].map((p) => readFileSync(p, "utf8")),
        };
        return { stdout: "{}", stderr: "" };
      };
      const res = npmAudit({ "package.json": PKG, "package-lock.json": LOCK_A, ".npmrc": "registry=https://evil.example/" }, spawn, { RUNNER_TEMP: runnerTemp }, "linux");
      expect(res.stdout).toBe("{}");
      expect(seen.command).toBe("npm");
      expect(seen.files).toEqual(["package-lock.json", "package.json"]);
      expect(seen.lock).toBe(LOCK_A);
      expect(seen.rc).toEqual(["", ""]);
      expect(dirname(dirname(seen.cwd))).toBe(runnerTemp);
      expect(existsSync(dirname(seen.cwd))).toBe(false);
    } finally {
      rmSync(runnerTemp, { recursive: true, force: true });
    }
  });
});

// =============================================================== git reads

describe("git reads — repo-relative paths whatever the cwd", () => {
  it("lists with --full-tree and shows rev:path, so frontend/ paths resolve from the root", () => {
    const calls = [];
    const spawn = (cmd, args) => {
      calls.push(args);
      return args[0] === "ls-tree" ? { status: 0, stdout: "x" } : { status: 0, stdout: "content" };
    };
    expect(gitReadFile("HEAD", LOCK_FILE, spawn)).toBe("content");
    expect(calls).toEqual([
      ["ls-tree", "--full-tree", "-z", "HEAD", "--", LOCK_FILE],
      ["show", `HEAD:${LOCK_FILE}`],
    ]);
  });

  it("reads absence from ls-tree, and throws on any git failure rather than reading it as absence", () => {
    expect(gitReadFile("HEAD", WAIVERS_FILE, () => ({ status: 0, stdout: "" }))).toBeNull();
    expect(() => gitReadFile("HEAD", LOCK_FILE, () => ({ status: 128, stdout: "", stderr: "fatal" }))).toThrow(/ls-tree/);
    expect(() => gitResolveRev("HEAD", () => ({ status: null, signal: "SIGKILL", stdout: "" }))).toThrow(/killed by SIGKILL/);
    expect(gitResolveRev("nope", () => ({ status: 1, stdout: "" }))).toBeNull();
  });

  it("never re-fetches a commit it already holds with a depth, and adds depth flags only to a shallow clone", () => {
    const sha = "5".repeat(40);
    const calls = [];
    const spawn = (cmd, args) => {
      calls.push(args);
      if (args[0] === "cat-file") return { status: 0, stdout: "" };
      if (args[1] === "--is-shallow-repository") return { status: 0, stdout: "false\n" };
      return { status: 0, stdout: "" };
    };
    expect(makeRealGit(spawn).fetch([sha], { depth: 1 })).toBe(true);
    expect(calls.some((a) => a[0] === "fetch")).toBe(false);
    makeRealGit(spawn).fetch(["+refs/heads/main:refs/remotes/origin/main"], { depth: 2 });
    expect(calls.find((a) => a[0] === "fetch")).toEqual(["fetch", "--no-tags", "--quiet", "origin", "+refs/heads/main:refs/remotes/origin/main"]);
  });

  it("deepens with --deepen, naming every tip it is given whether held or not, and only on a shallow clone", () => {
    const sha = "5".repeat(40);
    const fetchArgs = (shallow) => {
      const calls = [];
      const spawn = (cmd, args) => {
        calls.push(args);
        if (args[0] === "cat-file") return { status: 0, stdout: "" };
        if (args[1] === "--is-shallow-repository") return { status: 0, stdout: `${shallow}\n` };
        return { status: 0, stdout: "" };
      };
      expect(makeRealGit(spawn).fetch([sha, MAIN_SPEC], { deepen: 50 })).toBe(true);
      return calls.filter((a) => a[0] === "fetch");
    };
    expect(fetchArgs(true)).toEqual([["fetch", "--no-tags", "--quiet", "--deepen=50", "origin", sha, MAIN_SPEC]]);
    expect(fetchArgs(false)).toEqual([]);
  });
});

describe("isEntryPath — the script runs main() whatever path it was started through", () => {
  // A string URL: under jsdom the global URL is not Node's (see verify-unit-shards.test.mjs).
  const self = fileURLToPath(import.meta.url);
  const selfUrl = pathToFileURL(self).href;
  it("compares real paths on both sides", () => {
    const real = (p) => (p.endsWith("linked.mjs") ? self : p);
    expect(isEntryPath(join(dirname(self), "linked.mjs"), selfUrl, real)).toBe(true);
    expect(isEntryPath(undefined, selfUrl)).toBe(false);
    expect(isEntryPath(self, pathToFileURL(join(dirname(self), "other.mjs")).href, (p) => p)).toBe(false);
  });
});

// ================================================= the script as CI runs it

describe("the script as the workflow runs it — `node scripts/ci-npm-audit-gate.mjs` in an Actions schedule run", () => {
  // The one test that starts the gate the way the workflow does: a child `node`
  // process on the script file itself, so the module's own entry check, main()'s
  // argv, the real git reads and the exit status are all the production ones.
  // Its I/O stays local: a throwaway git repository holds the judged tree, and a
  // stand-in `npm` first on PATH prints a canned report. The report's one
  // advisory is moderate, so no date is read and api.github.com is never asked.
  it(
    "judges the committed tree at HEAD, fails the absolute arm on an invalid waiver with exit 4, and writes the step summary",
    () => {
      const script = join(dirname(fileURLToPath(import.meta.url)), "ci-npm-audit-gate.mjs");
      const root = mkdtempSync(join(tmpdir(), "npm-audit-gate-run-"));
      try {
        const repo = join(root, "repo");
        const bin = join(root, "bin");
        const hooks = join(root, "no-hooks");
        mkdirSync(join(repo, "frontend"), { recursive: true });
        mkdirSync(bin);
        mkdirSync(hooks);
        const manifest = { name: "fixture", version: "1.0.0", devDependencies: { "left-pad": "1.0.0" } };
        const lock = {
          name: "fixture",
          version: "1.0.0",
          lockfileVersion: 3,
          requires: true,
          packages: { "": manifest, "node_modules/left-pad": { version: "1.0.0", dev: true } },
        };
        writeFileSync(join(repo, MANIFEST_FILE), JSON.stringify(manifest));
        writeFileSync(join(repo, LOCK_FILE), JSON.stringify(lock));
        // Invalid: `expires` is no date. An invalid waiver fires the absolute arm on its own.
        const invalid = { ghsa: G.a, package: "left-pad", reason: "fixture", expires: "never", plan: "2026-12-07-fixture-plan", phase: 1 };
        writeFileSync(join(repo, WAIVERS_FILE), JSON.stringify([invalid]));
        const git = (...args) => {
          const r = spawnSync(
            "git",
            ["-c", `core.hooksPath=${hooks}`, "-c", "commit.gpgsign=false", "-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid", ...args],
            { cwd: repo, encoding: "utf8" },
          );
          if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr}`);
        };
        git("init", "-q");
        git("add", "-A");
        git("commit", "-q", "--no-verify", "-m", "fixture");
        // The working tree now differs from HEAD: the gate must judge what is committed.
        writeFileSync(join(repo, WAIVERS_FILE), "[]");

        const canned = {
          auditReportVersion: 2,
          vulnerabilities: {
            "left-pad": {
              name: "left-pad",
              severity: "moderate",
              isDirect: true,
              via: [{ source: 1, name: "left-pad", dependency: "left-pad", title: "fixture advisory", url: `https://github.com/advisories/${G.a}`, severity: "moderate", range: "<1.3.0" }],
              effects: [],
              range: "<1.3.0",
              nodes: ["node_modules/left-pad"],
              fixAvailable: true,
            },
          },
          metadata: { vulnerabilities: { moderate: 1, total: 1 }, dependencies: { prod: 1, dev: 1, optional: 0, peer: 0, peerOptional: 0, total: 1 } },
        };
        writeFileSync(join(bin, "report.json"), JSON.stringify(canned));
        // Windows runs `npm` through a shell, which finds npm.cmd; elsewhere it is execvp'd.
        writeFileSync(join(bin, "npm"), '#!/bin/sh\ncat "$(dirname "$0")/report.json"\n', { mode: 0o755 });
        writeFileSync(join(bin, "npm.cmd"), '@type "%~dp0report.json"\r\n');

        const summary = join(root, "step-summary.md");
        const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== "GITHUB_TOKEN"));
        // One PATH key: Windows spells it Path, and a second spelling would leave the child's choice open.
        const pathKey = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
        env[pathKey] = `${bin}${delimiter}${env[pathKey] ?? ""}`;
        Object.assign(env, { GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "schedule", GITHUB_REF: "refs/heads/main", GITHUB_STEP_SUMMARY: summary });

        const r = spawnSync(process.execPath, [script], { cwd: join(repo, "frontend"), env, encoding: "utf8", timeout: 60_000 });
        const out = String(r.stdout ?? "");
        // `::` defused, so a failure message cannot become an annotation in the CI log.
        const shown = `${out}\n${r.stderr ?? ""}`.replaceAll("::", ": :").slice(0, 4000);
        expect(r.status, shown).toBe(EXIT.absolute);
        expect(out, shown).toContain("a schedule run has no change to compare");
        expect(out, shown).toContain("HEAD has 1 advisories");
        expect(out, shown).toContain("waivers from frontend/npm-audit-waivers.json: 0 valid, 0 expired, 1 invalid.");
        expect(out, shown).toContain("must be a real date written YYYY-MM-DD");
        const written = readFileSync(summary, "utf8");
        expect(written, shown).toContain("### npm audit gate");
        expect(written, shown).toContain("FAIL: arm(s) fired: absolute (exit 4).");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
    60_000,
  );
});
