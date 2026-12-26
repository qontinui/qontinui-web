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
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

import {
  AUDIT_ARGS,
  AUDIT_REGISTRY,
  AUDIT_RETRY_DELAY_MS,
  AuditUnreadable,
  CONTROL_FILES,
  CONTROL_PAIR,
  DATE_RETRY_DELAY_MS,
  DATE_TIMEOUT_MS,
  EXIT,
  GIT_SPAWN_OPTIONS,
  GateUsageError,
  LOCK_FILE,
  MANIFEST_FILE,
  RUN_BUDGET_MS,
  RunOutOfTime,
  STATE,
  WAIVERS_FILE,
  auditCommand,
  auditEnv,
  noVerdictRemedy,
  auditSpawnOptions,
  budgeted,
  exitForError,
  escapeAnnotation,
  gitReadFile,
  gitResolveRev,
  isEntryPath,
  lockPackageCount,
  logLine,
  main,
  makeAffectingReader,
  makeDateReader,
  makeDeadline,
  makeRealGit,
  npmAudit,
  parseAudit,
  parseLock,
  parseWaivers,
  printable,
  readAdvisoryDate,
  readAdvisoryDates,
  readAffecting,
  resolveBase,
  runGate,
  scopeOf,
  shownSeverity,
  summaryBlock,
} from "./ci-npm-audit-gate.mjs";

const NOW = new Date("2026-12-17T12:00:00Z");
const DAY_MS = 24 * 60 * 60 * 1000;
const daysAgo = (n) => new Date(NOW.getTime() - n * DAY_MS).toISOString();
const daysAhead = (n) => new Date(NOW.getTime() + n * DAY_MS).toISOString().slice(0, 10);
const PLAN = "2026-12-07-qontinui-web-has-89-open-npm-advisories-that-no-plan-fixes";
/** The repo's own waivers file, found from this file's location. */
const WAIVERS_PATH = join(dirname(fileURLToPath(import.meta.url)), "..", "npm-audit-waivers.json");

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
/** npm's answer over the control tree when the audit source answers: the pinned pair, one dependency. */
const CONTROL_REPORT = report([high("lodash", "GHSA-35jh-r3h4-6jhm")], 1);
const isControl = (lockText) => lockText === CONTROL_FILES["package-lock.json"];
const LOCK_A = lockOf(["left-pad", "lodash"], "A");
const LOCK_B = lockOf(["left-pad", "lodash"], "B");

/** A valid waiver, judged in prod scope: prod covers every scope, so a test that is not about scope need not match its fixture's. */
function waiver(ghsa, pkg, extra = {}) {
  return { ghsa, package: pkg, scope: "prod", reason: "a fixture advisory; fixed by phase 3", expires: daysAhead(10), plan: PLAN, phase: 3, ...extra };
}

/**
 * A fake repo at BASE and HEAD, an audit stub keyed by lock content, and a date
 * stub keyed by GHSA. The control audit is answered apart, by `controlAudit(n)`
 * or CONTROL_REPORT, so `audited` and an audit's call number count HEAD and BASE only.
 */
function harness({ baseLock = LOCK_A, headLock = LOCK_A, audits, waivers, dates = {}, now = NOW, controlAudit = () => ({ stdout: CONTROL_REPORT }) }) {
  const tree = (lock) => (lock === null ? { [MANIFEST_FILE]: PKG } : { [MANIFEST_FILE]: PKG, [LOCK_FILE]: lock });
  const head = tree(headLock);
  if (waivers !== undefined) head[WAIVERS_FILE] = typeof waivers === "string" ? waivers : JSON.stringify(waivers);
  // Files answer by sha only, as resolveRev names them: a read by the symbolic
  // rev finds nothing, so every test pins that the gate reads by sha.
  const bySha = { "sha-BASE": tree(baseLock), "sha-HEAD": head };
  const h = { audited: [], controlAudited: [], dateCalls: [], logs: [], pauses: 0, reads: [] };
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
      if (isControl(files["package-lock.json"])) {
        h.controlAudited.push(files);
        return controlAudit(h.controlAudited.length);
      }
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

// ============================================ the exit codes and the states

describe("the exit codes and the failure states — what the header, the workflow and the log promise", () => {
  // Literals, not EXIT.x: the other tests compare against EXIT itself, so a
  // changed code would move both sides and pass. These pin the documented values.
  it("pins every exit code to its documented number", () => {
    expect(EXIT).toEqual({ pass: 0, noVerdict: 1, usage: 2, diff: 3, absolute: 4, both: 5 });
  });

  it("pins every failure state to its documented words", () => {
    expect(STATE).toEqual({
      newAtHead: "new at HEAD",
      pastGrace: "past grace, no waiver",
      waiverExpired: "waiver expired",
      waiverInvalid: "waiver invalid",
    });
  });
});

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

  it("ends with the fix, and with a waiver's terms: an owner record for any open advisory, not only one with no fix", async () => {
    const r = await runGate(unchanged(report([high("left-pad")])).deps);
    expect(r.lines.slice(-2)).toEqual([
      "FAIL: arm(s) fired: absolute (exit 4).",
      "Fix: move the package to a patched version (a direct bump, a scoped npm update, or an overrides entry for a transitive), or drop it. " +
        "Until that fix lands, a waiver in frontend/npm-audit-waivers.json may own the advisory for at most 30 days: " +
        "it names the plan and phase that fix it, and the scope it was judged in. A waiver does not cover the diff arm.",
    ]);
    expect(r.lines.join("\n")).not.toContain("no fix yet");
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

  it("warns about a waiver 7 days from its expiry and not about one 8 days from it", async () => {
    const expiryWarnings = async (days) => {
      const r = await runGate(unchanged(report([high("left-pad")]), [waiver(G.a, "left-pad", { expires: daysAhead(days) })]).deps);
      expect(r.exitCode).toBe(EXIT.pass);
      return r.annotations.filter((a) => a.includes(" expires "));
    };
    const seven = await expiryWarnings(7);
    expect(seven).toHaveLength(1);
    expect(seven[0]).toContain(`waiver ${G.a} (left-pad) expires ${daysAhead(7)}, in 7 day(s); owner ${PLAN} phase 3: land the fix or renew it`);
    expect(await expiryWarnings(8)).toEqual([]);
  });

  it("prints three of an advisory's install paths, then how many more there are", async () => {
    const paths = ["a", "b", "c", "d"].map((dir) => `node_modules/${dir}/node_modules/left-pad`);
    const advisoryLine = async (nodes) => {
      const v = vuln("left-pad", "high", [via("left-pad", G.a, "high")], { nodes });
      const found = linesWith(await runGate(unchanged(report([v]), [waiver(G.a, "left-pad")]).deps), G.a, `owner ${PLAN} phase 3`);
      expect(found).toHaveLength(1);
      return found[0];
    };
    const four = await advisoryLine(paths);
    expect(four).toContain(`at node_modules/a/node_modules/left-pad, node_modules/b/node_modules/left-pad, node_modules/c/node_modules/left-pad (+1 more)  "`);
    expect(four).not.toContain("node_modules/d/");
    const three = await advisoryLine(paths.slice(0, 3));
    expect(three).toContain(`at node_modules/a/node_modules/left-pad, node_modules/b/node_modules/left-pad, node_modules/c/node_modules/left-pad  "`);
  });
});

describe("arm 4 — an expired waiver, a waiver more than 30 days out and a waiver with no plan all fail", () => {
  it("an expired waiver covers nothing: the advisory fails with the state `waiver expired`", async () => {
    const r = await runGate(unchanged(report([high("left-pad")]), [waiver(G.a, "left-pad", { expires: daysAhead(-1) })]).deps);
    expect(r.exitCode).toBe(EXIT.absolute);
    expect(r.absolute.failing.map(({ state }) => state)).toEqual([STATE.waiverExpired]);
    expect(linesWith(r, G.a, "left-pad", STATE.waiverExpired)).toHaveLength(1);
  });

  it("an expired waiver is only a warning, so bookkeeping never turns an unchanged tree whose audit reports a waived pair red", async () => {
    // The valid waiver's moderate pair anchors the audit's answer (arm 6b), so the stale expired entry is all that is left to judge.
    const moderate = vuln("lodash", "moderate", [via("lodash", G.b, "moderate")]);
    const r = await runGate(unchanged(report([moderate]), [waiver(G.a, "left-pad", { expires: daysAhead(-1) }), waiver(G.b, "lodash")]).deps);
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

describe("waiver scope — a waiver covers an advisory only in the dependency scope it was judged in", () => {
  /** How a lock gives left-pad's advisory each scope scopeOf reports: its flags, any second copy, or nodes the lock does not list. */
  const SHAPES = {
    dev: { flags: { "left-pad": { dev: true } } },
    prod: {},
    optional: { flags: { "left-pad": { optional: true } } },
    peer: { flags: { "left-pad": { peer: true } } },
    "dev/optional": { flags: { "left-pad": { devOptional: true } } },
    "dev+optional": { also: ["x/node_modules/left-pad"], flags: { "left-pad": { dev: true }, "x/node_modules/left-pad": { optional: true } } },
    "?": { nodes: ["node_modules/ghost"] },
  };
  /** HEAD, unchanged from BASE, with one high advisory (G.a, left-pad) at `scope`, and one valid waiver for it judged in `judged`. */
  const scoped = (scope, judged, dates) => {
    const shape = SHAPES[scope];
    const names = ["left-pad", ...(shape.also ?? [])];
    const lock = lockOf(names, "", shape.flags ?? {});
    const nodes = shape.nodes ?? names.map((n) => `node_modules/${n}`);
    const head = report([vuln("left-pad", "high", [via("left-pad", G.a, "high")], { nodes })], names.length);
    return harness({ baseLock: lock, headLock: lock, audits: { [lock]: head }, waivers: [waiver(G.a, "left-pad", { scope: judged })], dates });
  };
  const why = (scope) => `not covered: its waiver was judged in dev scope, and at HEAD it reaches scope ${scope}`;

  it("covers a dev advisory with a dev waiver, printing the judged scope beside the advisory's, and reads no date for it", async () => {
    const h = scoped("dev", "dev");
    const r = await runGate(h.deps);
    expect(r.exitCode).toBe(EXIT.pass);
    expect(r.absolute.waived.map(({ advisory }) => advisory.scope)).toEqual(["dev"]);
    expect(linesWith(r, G.a, "left-pad", "waived until", "scope dev (waiver judged dev)")).toHaveLength(1);
    expect(h.dateCalls).toEqual([]);
  });

  it.each(["prod", "optional", "peer", "dev/optional", "dev+optional", "?"])(
    "does not cover an advisory at scope %s with a dev waiver: it fails as `waiver invalid`, its line and annotation saying why",
    async (scope) => {
      const r = await runGate(scoped(scope, "dev").deps);
      expect(r.exitCode).toBe(EXIT.absolute);
      expect(r.absolute.waived).toEqual([]);
      // The waiver itself is valid: it is the advisory that fails, not a waiver problem.
      expect(r.absolute.problems).toEqual([]);
      expect(r.absolute.failing.map(({ advisory, state }) => [advisory.module, advisory.scope, state])).toEqual([["left-pad", scope, STATE.waiverInvalid]]);
      const line = linesWith(r, G.a, "left-pad", why(scope));
      expect(line).toHaveLength(1);
      expect(statesIn(line[0])).toEqual([STATE.waiverInvalid]);
      expect(r.annotations.filter((a) => a.startsWith("::error title=npm audit gate (absolute arm)::left-pad") && a.includes(`: waiver invalid (${why(scope)}); vulnerable`))).toHaveLength(1);
      // It names an advisory at HEAD, so it is not announced as a waiver to delete.
      expect(r.annotations.some((a) => a.includes("covers no advisory"))).toBe(false);
    },
  );

  it("fails a dev-waived advisory that reaches prod at once, inside its grace too, and claims no grace ended", async () => {
    const r = await runGate(scoped("prod", "dev", { [G.a]: { created: daysAgo(1), updated: null } }).deps);
    expect(r.exitCode).toBe(EXIT.absolute);
    expect(r.absolute.inGrace).toEqual([]);
    expect(r.absolute.failing.map(({ state }) => state)).toEqual([STATE.waiverInvalid]);
    const line = linesWith(r, G.a, "left-pad", why("prod"));
    expect(line).toHaveLength(1);
    expect(line[0]).toContain("published 2026-12-16 (1d ago)");
    expect(line[0]).not.toContain("grace ended");
  });

  it.each(["dev", "prod", "optional", "peer", "dev/optional", "dev+optional", "?"])("covers an advisory at scope %s with a prod waiver", async (scope) => {
    const r = await runGate(scoped(scope, "prod").deps);
    expect(r.exitCode).toBe(EXIT.pass);
    expect(r.absolute.failing).toEqual([]);
    expect(linesWith(r, G.a, "left-pad", "waived until", `scope ${scope} (waiver judged prod)`)).toHaveLength(1);
  });

  it.each([
    ["no scope", undefined, "it is absent"],
    ["the scope `test`", "test", 'it is "test"'],
    ["the scope `optional`", "optional", 'it is "optional"'],
    ["an upper-case scope", "Dev", 'it is "Dev"'],
    ["a scope that is not a string", ["dev"], 'it is ["dev"]'],
  ])("refuses a waiver with %s as invalid, failing the advisory it names", async (_label, scope, shown) => {
    const w = parseWaivers(JSON.stringify([waiver(G.a, "left-pad", { scope })]), NOW);
    expect(w.valid).toEqual([]);
    expect(w.problems).toEqual([`${WAIVERS_FILE}[0] (${G.a} left-pad): \`scope\` must be "dev" or "prod", the dependency scope the waiver was judged in (${shown})`]);
    expect(w.invalid).toEqual([{ ghsa: G.a, package: "left-pad" }]);
    const r = await runGate(unchanged(report([high("left-pad")]), [waiver(G.a, "left-pad", { scope })]).deps);
    expect(r.exitCode).toBe(EXIT.absolute);
    expect(linesWith(r, G.a, "left-pad", STATE.waiverInvalid)).toHaveLength(1);
  });

  it("every waiver in frontend/npm-audit-waivers.json carries its scope, its reason no longer opens with one, and every field is valid", () => {
    const list = JSON.parse(readFileSync(WAIVERS_PATH, "utf8"));
    // The file may hold no waiver: the last one, zod's, went with Phase 8 of
    // plan 2026-12-07-qontinui-web-has-89-open-npm-advisories-that-no-plan-fixes.
    // The gate refuses a file that is not a JSON array.
    expect(Array.isArray(list)).toBe(true);
    for (const w of list) {
      const at = `${w.ghsa} ${w.package}`;
      expect(["dev", "prod"], at).toContain(w.scope);
      expect(w.reason, at).not.toMatch(/^(dev|prod) scope:/);
      // Judged on its own expires day, so the date of the run decides nothing here.
      const judged = parseWaivers(JSON.stringify([w]), new Date(`${w.expires}T12:00:00Z`));
      expect(judged.problems, at).toEqual([]);
      expect(judged.valid.map((v) => v.scope), at).toEqual([w.scope]);
    }
  });

  it("shows why on the failing line, in its annotation and in the step summary, as the CLI prints them", async () => {
    const dir = mkdtempSync(join(tmpdir(), "npm-audit-gate-test-"));
    try {
      const summary = join(dir, "summary.md");
      const tree = { [MANIFEST_FILE]: PKG, [LOCK_FILE]: LOCK_A, [WAIVERS_FILE]: JSON.stringify([waiver(G.a, "left-pad", { scope: "dev" })]) };
      const { spawn } = fakeSpawn(tree, report([high("left-pad")]));
      const out = [];
      const code = await main(["--no-base", "--now", NOW.toISOString()], { spawn, env: { PATH: "/bin", GITHUB_STEP_SUMMARY: summary }, write: (t) => out.push(t), fetch: datesFetch() });
      // A literal: the header documents exit 4 for the absolute arm.
      expect(code).toBe(4);
      const lines = out.join("").split("\n");
      expect(lines.filter((l) => l.startsWith("  high") && l.includes(STATE.waiverInvalid) && l.includes(why("prod")))).toHaveLength(1);
      expect(lines.filter((l) => l.startsWith("::error title=npm audit gate (absolute arm)::left-pad") && l.includes(why("prod")))).toHaveLength(1);
      expect(readFileSync(summary, "utf8")).toContain(why("prod"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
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
    const exitAt = async (created, updated) =>
      (await runGate(unchanged(report([high("left-pad")]), undefined, { [G.a]: { created: daysAgo(created), updated: daysAgo(updated) } }).deps)).exitCode;
    expect(await exitAt(10, 2)).toBe(EXIT.pass); // updated + 7 = 5 days from now; created + 14 = 4 days from now
    expect(await exitAt(15, 1)).toBe(EXIT.absolute); // created + 14 passed a day ago, however recent the update
    expect(await exitAt(9, 9)).toBe(EXIT.absolute); // no update: created + 7 passed 2 days ago
  });

  it("keeps an advisory in grace through the last instant of its window, and fails it one millisecond later", async () => {
    const exitAt = async (now) =>
      (await runGate(harness({ audits: { [LOCK_A]: report([high("left-pad")]) }, dates: { [G.a]: { created: daysAgo(7), updated: null } }, now }).deps)).exitCode;
    expect(await exitAt(NOW)).toBe(EXIT.pass);
    expect(await exitAt(new Date(NOW.getTime() + 1))).toBe(EXIT.absolute);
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
    expect(text).toContain("This is not a clean result: the tree was not judged, and no advisory is listed because none was read.");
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
    const head = await runGate(unchanged("{not json").deps);
    expect(head.lines).toHaveLength(1);
    expect(head.lines[0]).toMatch(/could not audit: the report is not JSON .*\(the HEAD audit\) \(UNKNOWN; /);
    expect(head.lines[0]).toContain("This is not a clean result: the tree was not judged, and no advisory is listed because none was read.");
  });

  it("with BASE's audit unreadable and nothing failing at HEAD, ends with no verdict and says HEAD's audit was read", async () => {
    // HEAD's one high is waived, so the absolute arm fires on nothing.
    const h = changed("{not json", report([high("left-pad")]), [waiver(G.a, "left-pad")]);
    const r = await runGate(h.deps);
    expect(r.exitCode).toBe(EXIT.noVerdict);
    expect(r.verdict).toBe("unknown");
    expect(r.fired).toEqual([]);
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toMatch(
      /^npm-audit-gate: FAIL \(no verdict\) — could not audit: the report is not JSON .*\(the BASE audit\) \(UNKNOWN; re-run the job, and if the npm registry is down, wait for it\)\. /,
    );
    expect(r.lines[0]).toContain(
      "This is not a clean result: HEAD's audit was read and the absolute arm fired on nothing, but the diff arm, which compares HEAD's advisories with BASE's, could not be judged, so no advisory is listed.",
    );
    expect(r.lines[0]).not.toMatch(/GHSA-|left-pad/);
    expect(r.annotations).toEqual([expect.stringMatching(/^::error title=npm audit gate::could not audit: .*\(the BASE audit\)/)]);
    // HEAD's audit read at once, then BASE's tried twice.
    expect(h.audited.map((f) => f["package-lock.json"])).toEqual([LOCK_B, LOCK_A, LOCK_A]);
  });

  it("with BASE's audit unreadable, still fails on the absolute arm, listing what fails, with the diff arm shown UNKNOWN", async () => {
    const r = await runGate(changed("{not json", report([high("left-pad")])).deps);
    expect(r.exitCode).toBe(EXIT.absolute);
    expect(r.fired).toEqual(["absolute"]);
    expect(linesWith(r, "left-pad", G.a, STATE.pastGrace)).toHaveLength(1);
    const unknown = r.lines.filter((l) => l.startsWith("  UNKNOWN: "));
    expect(unknown).toHaveLength(1);
    expect(unknown[0]).toMatch(
      /^  UNKNOWN: could not audit: the report is not JSON .*\(the BASE audit\) \(UNKNOWN; re-run the job, and if the npm registry is down, wait for it\); this arm was not judged\.$/,
    );
    expect(r.lines.join("\n")).not.toContain("skipped: ");
    expect(r.lines).toContain("FAIL: arm(s) fired: absolute (exit 4).");
    expect(r.lines.at(-1)).toBe("The diff arm was not judged (UNKNOWN, above): with these fixed, the run has no verdict until the BASE audit can be read.");
    expect(r.annotations).toContainEqual(
      expect.stringMatching(/^::warning title=npm audit gate \(diff arm\)::could not audit: .*\(the BASE audit\) .*; this arm was not judged$/),
    );
  });

  it("with BASE's audit unreadable and none of the waived pairs reported at HEAD, ends on the waivers' check and keeps the BASE cause", async () => {
    const r = await runGate(changed("{not json", report([]), [waiver(G.a, "left-pad")]).deps);
    expect(r.exitCode).toBe(EXIT.noVerdict);
    expect(r.verdict).toBe("waived-pairs-absent");
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toMatch(
      /^npm-audit-gate: FAIL \(no verdict\) — could not audit: the audit at HEAD reported 0 advisories and none of the \(package, GHSA\) pairs the 1 waiver\(s\) in frontend\/npm-audit-waivers\.json name \(1 valid, 0 expired\), .*otherwise re-run the job; separately, could not audit: the report is not JSON .*\(the BASE audit\) \(UNKNOWN; re-run the job, and if the npm registry is down, wait for it\)\. This is not a clean result: the absolute arm ran and fired on nothing, and the diff arm could not be judged; the pass is withheld because the audit's answer is in doubt, so no advisory is listed\.$/,
    );
    expect(r.annotations).toEqual([
      expect.stringMatching(/^::error title=npm audit gate::could not audit: the audit at HEAD reported 0 advisories .*; separately, could not audit: .*\(the BASE audit\) \(UNKNOWN; /),
    ]);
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

describe("arm 6b — an audit that reports none of the waived pairs is UNKNOWN, never clean", () => {
  it("turns a pass into no verdict (exit 1), names the three remedies, and reads no date", async () => {
    const h = unchanged(report([]), [waiver(G.a, "left-pad"), waiver(G.b, "lodash")]);
    const r = await runGate(h.deps);
    expect(r.exitCode).toBe(EXIT.noVerdict);
    expect(r.verdict).toBe("waived-pairs-absent");
    expect(r.lines).toEqual([
      "npm-audit-gate: FAIL (no verdict) — could not audit: the audit at HEAD reported 0 advisories and none of the " +
        "(package, GHSA) pairs the 2 waiver(s) in frontend/npm-audit-waivers.json name (2 valid, 0 expired), so HEAD's " +
        "answer cannot be told from one that came back short (the count check cannot see one). If this change fixed every " +
        "waived advisory, delete those waivers; if a waiver names its pair wrongly, correct it; otherwise re-run the job. " +
        "This is not a clean result: the absolute arm ran and fired on nothing, and the diff arm was skipped; the pass is withheld because the audit's answer is in doubt, so no advisory is listed.",
    ]);
    expect(r.annotations).toEqual([expect.stringMatching(/^::error title=npm audit gate::could not audit: the audit at HEAD reported 0 advisories/)]);
    expect(h.dateCalls).toEqual([]);
  });

  it("counts only a waived pair: other advisories at HEAD do not anchor the audit", async () => {
    const moderate = vuln("lodash", "moderate", [via("lodash", G.c, "moderate")]);
    const r = await runGate(unchanged(report([moderate]), [waiver(G.a, "left-pad")]).deps);
    expect(r.exitCode).toBe(EXIT.noVerdict);
    expect(r.lines.join("\n")).toContain(
      "reported 1 advisories and none of the (package, GHSA) pairs the 1 waiver(s) in frontend/npm-audit-waivers.json name (1 valid, 0 expired)",
    );
  });

  it("judges only a pass: a run an arm failed keeps its verdict and lists what the audit reported", async () => {
    const r = await runGate(unchanged(report([high("lodash", G.c)]), [waiver(G.a, "left-pad")]).deps);
    expect(r.exitCode).toBe(EXIT.absolute);
    expect(linesWith(r, G.c, "lodash", STATE.pastGrace)).toHaveLength(1);
    const misnamed = await runGate(unchanged(report([high("left-pad", G.c)]), [waiver(G.c, "Left-Pad")]).deps);
    expect(misnamed.exitCode).toBe(EXIT.absolute);
    expect(linesWith(misnamed, G.c, "left-pad", STATE.pastGrace)).toHaveLength(1);
  });

  it("one waived pair present anchors it, in any severity and any scope", async () => {
    const moderate = vuln("left-pad", "moderate", [via("left-pad", G.a, "moderate")]);
    const r = await runGate(unchanged(report([moderate]), [waiver(G.a, "left-pad"), waiver(G.b, "lodash")]).deps);
    expect(r.exitCode).toBe(EXIT.pass);
    expect(r.absolute.unusedWaivers.map((w) => w.package)).toEqual(["left-pad", "lodash"]);
    const narrow = await runGate(unchanged(report([high("left-pad")]), [waiver(G.a, "left-pad", { scope: "dev" })]).deps);
    expect(narrow.exitCode).toBe(EXIT.absolute);
    expect(narrow.absolute.failing.map(({ state }) => state)).toEqual([STATE.waiverInvalid]);
  });

  it("is not a fix the diff arm reports: a change whose HEAD audit lost every waived pair has no verdict", async () => {
    const r = await runGate(changed(report([high("left-pad")]), report([]), [waiver(G.a, "left-pad")]).deps);
    expect(r.exitCode).toBe(EXIT.noVerdict);
    expect(r.verdict).toBe("waived-pairs-absent");
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0].endsWith(
      "This is not a clean result: both arms ran and fired on nothing; the pass is withheld because the audit's answer is in doubt, so no advisory is listed.",
    )).toBe(true);
  });

  it("stands on an expired waiver as on a valid one, so the check does not lapse when the waivers expire", async () => {
    const expiredOnly = await runGate(unchanged(report([]), [waiver(G.a, "left-pad", { expires: daysAhead(-1) })]).deps);
    expect(expiredOnly.exitCode).toBe(EXIT.noVerdict);
    expect(expiredOnly.verdict).toBe("waived-pairs-absent");
    expect(expiredOnly.lines.join("\n")).toContain(
      "none of the (package, GHSA) pairs the 1 waiver(s) in frontend/npm-audit-waivers.json name (0 valid, 1 expired)",
    );
    const mixed = await runGate(unchanged(report([]), [waiver(G.a, "left-pad"), waiver(G.b, "lodash", { expires: daysAhead(-1) })]).deps);
    expect(mixed.exitCode).toBe(EXIT.noVerdict);
    expect(mixed.lines.join("\n")).toContain("the 2 waiver(s) in frontend/npm-audit-waivers.json name (1 valid, 1 expired)");
    // An expired waiver whose pair HEAD still reports anchors the answer: a moderate advisory is not judged, so the run passes.
    const moderate = vuln("left-pad", "moderate", [via("left-pad", G.a, "moderate")]);
    const anchored = await runGate(unchanged(report([moderate]), [waiver(G.a, "left-pad", { expires: daysAhead(-1) })]).deps);
    expect(anchored.exitCode).toBe(EXIT.pass);
  });

  it("stands on a waiver: with none, valid or expired, an empty answer for HEAD passes on the control audit alone", async () => {
    const h = unchanged(report([]), []);
    expect((await runGate(h.deps)).exitCode).toBe(EXIT.pass);
    expect(h.controlAudited).toHaveLength(1);
  });
});

describe("arm 6c — the control audit: a source that does not report a known advisory gives no verdict", () => {
  const CONTROL_LOG = "npm-audit-gate: control audit (lodash 4.17.20) reported lodash GHSA-35jh-r3h4-6jhm: the audit source answers";
  const SHORT = () => ({ stdout: report([], 1) });
  /** HEAD unchanged from BASE, its audit `headReport`, with the control answered by `controlAudit`. */
  const withControl = (headReport, controlAudit, waivers) => harness({ audits: { [LOCK_A]: headReport }, waivers, controlAudit });

  it("pins lodash 4.17.20 and GHSA-35jh-r3h4-6jhm, in a lock the gate's own checks accept", () => {
    // Literals: read from the constants, the expected values would move with them.
    expect(CONTROL_PAIR).toEqual({ package: "lodash", version: "4.17.20", ghsa: "GHSA-35jh-r3h4-6jhm" });
    expect(Object.keys(CONTROL_FILES).sort()).toEqual(["package-lock.json", "package.json"]);
    expect(JSON.parse(CONTROL_FILES["package.json"]).dependencies).toEqual({ lodash: "4.17.20" });
    expect(JSON.parse(CONTROL_FILES["package-lock.json"]).lockfileVersion).toBe(3);
    const packages = parseLock(CONTROL_FILES["package-lock.json"]);
    expect(packages["node_modules/lodash"].version).toBe("4.17.20");
    expect(lockPackageCount(packages)).toBe(1);
  });

  it("with the pair reported, judges HEAD as before, logs that the source answers, and keeps the control's advisory out of the result", async () => {
    const h = unchanged(report([]));
    const r = await runGate(h.deps);
    expect(r.exitCode).toBe(EXIT.pass);
    expect(h.controlAudited).toEqual([CONTROL_FILES]);
    expect(h.logs.filter((l) => l.includes("control audit"))).toEqual([CONTROL_LOG]);
    expect(h.dateCalls).toEqual([]);
    expect([...r.lines, ...r.annotations].join("\n")).not.toContain("GHSA-35jh-r3h4-6jhm");
  });

  it("audits the control last, after HEAD and BASE", async () => {
    const h = changed(report([]), report([]));
    const order = [];
    const audit = (files) => {
      const lock = files["package-lock.json"];
      order.push(isControl(lock) ? "control" : lock === LOCK_B ? "head" : "base");
      return h.deps.audit(files);
    };
    expect((await runGate({ ...h.deps, audit })).exitCode).toBe(EXIT.pass);
    expect(order).toEqual(["head", "base", "control"]);
  });

  it.each([
    ["no advisory", SHORT, 0],
    ["another advisory of the same package", () => ({ stdout: report([high("lodash", G.a)], 1) }), 1],
    ["the pinned advisory under another package", () => ({ stdout: report([high("lodash-es", "GHSA-35jh-r3h4-6jhm")], 1) }), 1],
  ])("with a whole control report that carries %s, ends with no verdict naming the control and its pair", async (_label, controlAudit, size) => {
    const h = withControl(report([]), controlAudit);
    const r = await runGate(h.deps);
    expect(r.exitCode).toBe(1);
    expect(r.verdict).toBe("control-pair-absent");
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toContain(
      `could not audit: the control audit (lodash 4.17.20) reported ${size} advisories and not lodash GHSA-35jh-r3h4-6jhm, which is known against it`,
    );
    expect(r.lines[0]).toContain("repin CONTROL_FILES/CONTROL_PAIR in the script");
    expect(r.lines[0]).toContain("the absolute arm ran and fired on nothing, and the diff arm was skipped; the pass is withheld");
    expect(r.annotations).toEqual([expect.stringMatching(/^::error title=npm audit gate::could not audit: the control audit/)]);
    expect(h.logs).not.toContain(CONTROL_LOG);
  });

  it("with a control audit that cannot run, tries it twice and ends with no verdict naming the CONTROL audit", async () => {
    const h = withControl(report([]), () => spawnError("ETIMEDOUT"));
    const r = await runGate(h.deps);
    expect(r.exitCode).toBe(1);
    expect(r.verdict).toBe("unknown");
    expect(h.controlAudited).toHaveLength(2);
    expect(h.pauses).toBe(1);
    expect(r.lines[0]).toContain(
      "could not audit: npm did not run: spawnSync npm ETIMEDOUT (the CONTROL audit) (UNKNOWN; re-run the job, and if the npm registry is down, wait for it); " +
        "the control tree (lodash 4.17.20) must report lodash GHSA-35jh-r3h4-6jhm",
    );
  });

  it("with a control refusal a re-run meets again, tries it once and says to fix its cause or repin the control", async () => {
    const h = withControl(report([]), () => ({ stdout: OTHER_SHAPE }));
    const r = await runGate(h.deps);
    expect(r.exitCode).toBe(1);
    expect(h.controlAudited).toHaveLength(1);
    expect(r.lines[0]).toContain("(the CONTROL audit) (UNKNOWN; a re-run meets the same refusal, so fix what it names, or repin CONTROL_FILES/CONTROL_PAIR in the script if the control itself is at fault)");
  });

  it("with a control count short of the control's lock, names that lock and not HEAD's", async () => {
    const h = withControl(report([]), () => ({ stdout: report([], 0) }));
    const r = await runGate(h.deps);
    expect(r.exitCode).toBe(1);
    expect(r.verdict).toBe("unknown");
    expect(h.controlAudited).toHaveLength(1);
    expect(r.lines[0]).toContain("the report counts 0 dependencies but the control tree's lock lists 1 packages");
    expect(r.lines[0]).not.toContain(LOCK_FILE);
  });

  it("withholds the pass even when HEAD reports a waived pair: the waivers' check does not stand in for the control", async () => {
    const h = withControl(report([high("left-pad")]), SHORT, [waiver(G.a, "left-pad")]);
    const r = await runGate(h.deps);
    expect(r.exitCode).toBe(1);
    expect(r.verdict).toBe("control-pair-absent");
    expect(h.controlAudited).toHaveLength(1);
    expect(r.lines[0]).not.toContain("separately");
  });

  it("lets a control that answers on its second attempt pass the run", async () => {
    const r = await runGate(withControl(report([]), (n) => ({ stdout: n === 1 ? "" : CONTROL_REPORT })).deps);
    expect(r.exitCode).toBe(EXIT.pass);
  });

  it("does not run when an arm fired: that run keeps its verdict", async () => {
    for (const h of [
      withControl(report([high("left-pad")]), SHORT),
      harness({ headLock: LOCK_B, audits: { [LOCK_A]: report([]), [LOCK_B]: report([high("left-pad")]) }, dates: { [G.a]: { created: daysAgo(1), updated: null } }, controlAudit: SHORT }),
    ]) {
      expect([EXIT.absolute, EXIT.diff]).toContain((await runGate(h.deps)).exitCode);
      expect(h.controlAudited).toEqual([]);
    }
  });

  it("does not run when HEAD's audit cannot be read: that cause ends the run", async () => {
    const h = withControl("{not json", SHORT);
    expect((await runGate(h.deps)).lines[0]).toContain("(the HEAD audit)");
    expect(h.controlAudited).toEqual([]);
  });

  it("joins the waivers' check and an unreadable BASE to the control's cause, the control first", async () => {
    const h = harness({ headLock: LOCK_B, audits: { [LOCK_A]: "{not json", [LOCK_B]: report([]) }, waivers: [waiver(G.a, "left-pad")], controlAudit: SHORT });
    const r = await runGate(h.deps);
    expect(r.exitCode).toBe(1);
    expect(r.verdict).toBe("control-pair-absent");
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toMatch(
      /could not audit: the control audit .*; separately, could not audit: the audit at HEAD reported 0 advisories .*; separately, could not audit: .*\(the BASE audit\)/,
    );
  });

  it("keeps the waivers' check beside a control that answers: it alone sees a short answer for HEAD's own tree", async () => {
    const h = unchanged(report([]), [waiver(G.a, "left-pad")]);
    expect((await runGate(h.deps)).verdict).toBe("waived-pairs-absent");
    expect(h.logs).toContain(CONTROL_LOG);
  });

  it("lets RunOutOfTime under the control audit end the run as itself", async () => {
    const spent = new RunOutOfTime("the gate's 20-minute run budget ran out before npm audit; no verdict");
    const h = withControl(report([]), () => {
      throw spent;
    });
    expect(await runGate(h.deps).catch((e) => e)).toBe(spent);
  });

  it("main() fails the run (exit 1) when npm answers every tree with a whole count and no advisory, and passes when the control is reported", async () => {
    const tree = { [MANIFEST_FILE]: PKG, [LOCK_FILE]: LOCK_A };
    const run = async (controlOut) => {
      const { spawn } = fakeSpawn(tree, report([]), controlOut);
      const out = [];
      const code = await main(["--no-base"], { spawn, env: { PATH: "/bin" }, write: (t) => out.push(t), fetch: datesFetch() });
      return { code, text: out.join("") };
    };
    const empty = await run(report([]));
    expect(empty.code).toBe(1);
    expect(empty.text).toContain("could not audit: the control audit (lodash 4.17.20) reported 0 advisories");
    const answered = await run();
    expect(answered.code).toBe(0);
    expect(answered.text).toContain(`${CONTROL_LOG}\n`);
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
  it("fails as UNKNOWN when the report counts fewer dependencies than the lock lists, and is not tried twice", async () => {
    const h = unchanged(report([], 1));
    const r = await runGate(h.deps);
    expect(r.exitCode).toBe(EXIT.noVerdict);
    expect(r.lines.join("\n")).toContain("could not audit: the report counts 1 dependencies but frontend/package-lock.json lists 2 packages");
    // npm takes the count from the tree it loads from the lock, so a second attempt would count the same.
    expect(h.audited).toHaveLength(1);
    expect(h.pauses).toBe(0);
  });

  it("counts lock packages without the root or link entries", () => {
    const packages = { "": { name: "root" }, "node_modules/a": {}, "node_modules/b": { dev: true }, "node_modules/c": { link: true, resolved: "c" } };
    expect(lockPackageCount(packages)).toBe(2);
    expect(() => parseLock('{"lockfileVersion":1,"dependencies":{}}')).toThrow(/no `packages` map/);
  });
});

// ===================================== the remedy that fits a refusal

/** The error `f` throws; fails the test when it throws none. */
function thrownBy(f) {
  try {
    f();
  } catch (e) {
    return e;
  }
  throw new Error("expected a throw");
}

const NO_PACKAGES_MAP = '{"lockfileVersion":1,"dependencies":{}}';
const NO_PACKAGES_WHY = "frontend/package-lock.json is unreadable: it has no `packages` map (lockfileVersion 1; versions 2 and 3 carry one)";
const OTHER_SHAPE = JSON.stringify({ auditReportVersion: 1, advisories: {}, metadata: {} });
/** npm 11.21.2's answer to an override that changes a direct dependency's spec (measured: exit 1, this object on stdout). */
const EOVERRIDE_STDOUT = `{
  "error": {
    "code": "EOVERRIDE",
    "summary": "Override for left-pad@^1.3.0 conflicts with direct dependency",
    "detail": ""
  }
}
`;
const EOVERRIDE_STDERR = "npm error code EOVERRIDE\nnpm error Override for left-pad@^1.3.0 conflicts with direct dependency\n";
const NO_GHSA = () => report([vuln("x", "high", [via("x", G.a, "high", { url: "https://npmjs.com/advisories/1234" })])]);
/** What spawnSync returns for npm it could not start, or killed: an error with its code. */
const spawnError = (code) => ({ error: Object.assign(new Error(`spawnSync npm ${code}`), { code }) });

describe("the remedy a could-not-audit line gives — a re-run, or, for a refusal a re-run meets again, its cause or a person", () => {
  // Literals: the remedy is what the reader of a red run acts on.
  const RERUN = "(UNKNOWN; re-run the job, and if the npm registry is down, wait for it)";
  const FIX_AT_HEAD = "(UNKNOWN; a re-run meets the same refusal, so fix what it names first)";
  const BY_HAND_AT_BASE =
    "(UNKNOWN; a re-run meets the same refusal, so the diff arm cannot be judged against this BASE: a person judges what this change introduces)";

  it("classes each refusal where it is raised: the lock, a report's shape, an advisory with no GHSA and npm's EOVERRIDE repeat; text that is not JSON and npm's other errors do not", () => {
    expect(new AuditUnreadable("x").repeats).toBe(false);
    expect(thrownBy(() => parseLock("lockfile: no")).repeats).toBe(true);
    expect(thrownBy(() => parseLock(NO_PACKAGES_MAP)).repeats).toBe(true);
    expect(thrownBy(() => parseAudit("{not json")).repeats).toBe(false);
    expect(thrownBy(() => parseAudit('{"error":{"code":"E503","summary":"Service Unavailable"}}')).repeats).toBe(false);
    expect(thrownBy(() => parseAudit('{"error":"EOVERRIDE"}')).repeats).toBe(false);
    const eoverride = thrownBy(() => parseAudit(EOVERRIDE_STDOUT));
    expect(eoverride.message).toBe("npm reported an error: EOVERRIDE: Override for left-pad@^1.3.0 conflicts with direct dependency");
    expect(eoverride.repeats).toBe(true);
    expect(thrownBy(() => parseAudit('"a string"')).repeats).toBe(true);
    expect(thrownBy(() => parseAudit(OTHER_SHAPE)).repeats).toBe(true);
    expect(thrownBy(() => parseAudit(JSON.stringify({ auditReportVersion: 2, metadata: {} }))).repeats).toBe(true);
    expect(thrownBy(() => parseAudit(JSON.stringify({ auditReportVersion: 2, vulnerabilities: {} }))).repeats).toBe(true);
    expect(thrownBy(() => parseAudit(JSON.stringify({ auditReportVersion: 2, vulnerabilities: {}, metadata: {} }))).repeats).toBe(true);
    expect(thrownBy(() => parseAudit(report([{ name: "x", severity: "high", nodes: [] }]))).repeats).toBe(true);
    expect(thrownBy(() => parseAudit(report([vuln("x", "high", [42])]))).repeats).toBe(true);
    expect(thrownBy(() => parseAudit(NO_GHSA())).repeats).toBe(true);
  });

  it.each([
    ["a lock that does not parse", { headLock: "lockfile: no", audits: {} }, 0],
    ["a lock with no packages map", { headLock: NO_PACKAGES_MAP, audits: {} }, 0],
    ["a report of another shape", { audits: { [LOCK_A]: OTHER_SHAPE } }, 1],
    ["a report of another shape, with npm stderr", { audits: { [LOCK_A]: () => ({ stdout: OTHER_SHAPE, stderr: "npm warn config" }) } }, 1],
    ["a high advisory with no GHSA", { audits: { [LOCK_A]: NO_GHSA() } }, 1],
    ["a count short of the lock's", { audits: { [LOCK_A]: report([], 1) } }, 1],
    ["npm missing", { audits: { [LOCK_A]: () => spawnError("ENOENT") } }, 1],
    ["npm not executable", { audits: { [LOCK_A]: () => spawnError("EACCES") } }, 1],
    ["npm's EOVERRIDE, an override that changes a direct dependency's spec", { audits: { [LOCK_A]: () => ({ status: 1, stdout: EOVERRIDE_STDOUT, stderr: EOVERRIDE_STDERR }) } }, 1],
  ])("tries %s once, and at HEAD tells the reader to fix it, not to re-run", async (_label, opts, attempts) => {
    const h = harness(opts);
    const r = await runGate(h.deps);
    expect(r.exitCode).toBe(EXIT.noVerdict);
    expect(h.audited).toHaveLength(attempts);
    expect(h.pauses).toBe(0);
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toContain(`(the HEAD audit) ${FIX_AT_HEAD}. This is not a clean result: `);
    expect(r.lines[0]).not.toContain("re-run the job");
  });

  it.each([
    ["text that is not JSON", () => ({ stdout: "{not json" })],
    ["npm's error object (registry unreachable)", () => ({ stdout: '{"message":"request failed, reason: connect ECONNREFUSED 127.0.0.1:9","error":{"summary":"","detail":""}}' })],
    ["a child killed at its timeout (ETIMEDOUT)", () => spawnError("ETIMEDOUT")],
  ])("tries %s twice, and tells the reader to re-run", async (_label, answer) => {
    const h = harness({ audits: { [LOCK_A]: answer } });
    const r = await runGate(h.deps);
    expect(r.exitCode).toBe(EXIT.noVerdict);
    expect(h.audited).toHaveLength(2);
    expect(h.pauses).toBe(1);
    expect(r.lines[0]).toContain(`(the HEAD audit) ${RERUN}. This is not a clean result: `);
  });

  it("at BASE, a refusal a re-run meets again says the diff arm cannot be judged against that BASE, and a person judges the change", async () => {
    // HEAD's one high is waived, so the absolute arm fires on nothing; BASE's lock has no packages map, so npm never runs for it.
    const h = harness({ baseLock: NO_PACKAGES_MAP, headLock: LOCK_B, audits: { [LOCK_B]: report([high("left-pad")]) }, waivers: [waiver(G.a, "left-pad")] });
    const r = await runGate(h.deps);
    expect(r.exitCode).toBe(EXIT.noVerdict);
    expect(r.lines).toEqual([
      `npm-audit-gate: FAIL (no verdict) — could not audit: ${NO_PACKAGES_WHY} (the BASE audit) ${BY_HAND_AT_BASE}. ` +
        "This is not a clean result: HEAD's audit was read and the absolute arm fired on nothing, but the diff arm, which compares HEAD's " +
        "advisories with BASE's, could not be judged, so no advisory is listed.",
    ]);
    expect(h.audited.map((f) => f["package-lock.json"])).toEqual([LOCK_B]);
  });

  it("at BASE, beside an absolute arm that fires, shows the diff arm UNKNOWN with the same remedy", async () => {
    const r = await runGate(harness({ baseLock: NO_PACKAGES_MAP, headLock: LOCK_B, audits: { [LOCK_B]: report([high("left-pad")]) } }).deps);
    expect(r.exitCode).toBe(EXIT.absolute);
    expect(r.lines.filter((l) => l.startsWith("  UNKNOWN: "))).toEqual([
      `  UNKNOWN: could not audit: ${NO_PACKAGES_WHY} (the BASE audit) ${BY_HAND_AT_BASE}; this arm was not judged.`,
    ]);
  });

  it("at BASE, a refusal from the registry keeps the re-run remedy", async () => {
    const r = await runGate(changed("{not json", report([high("left-pad")]), [waiver(G.a, "left-pad")]).deps);
    expect(r.exitCode).toBe(EXIT.noVerdict);
    expect(r.lines[0]).toContain(`(the BASE audit) ${RERUN}. This is not a clean result: `);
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

  it.skipIf(typeof AbortSignal === "undefined" || typeof AbortSignal.timeout !== "function")(
    "bounds each request in flight: one that never answers ends at the timeout, twice, as unreadable",
    async () => {
      const inits = [];
      // A request that answers only by rejecting when its signal aborts, as fetch does.
      const fetch = (_url, init) =>
        new Promise((_resolve, reject) => {
          inits.push(init);
          init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
        });
      const d = await readAdvisoryDate(G.a, { fetch, headers: {}, timeoutMs: 50 });
      expect(d.unreadable).toMatch(/^no answer within \d+ s$/);
      expect(inits).toHaveLength(2);
      expect(inits.map((init) => init.signal.reason?.name)).toEqual(["TimeoutError", "TimeoutError"]);
    },
    3000,
  );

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

  it("throws RunOutOfTime on rather than answering { unreadable }, whether the budget ends before a request or before the retry pause", async () => {
    let t = 0;
    const answered = fakeFetch([{ status: 200, body: advisoryBody(G.a, daysAgo(9)) }]);
    const spent = budgeted({ fetch: answered.fetch }, makeDeadline(() => t));
    t = RUN_BUDGET_MS;
    const e = await readAdvisoryDate(G.a, { fetch: spent.fetch, headers: {} }).catch((x) => x);
    expect(e).toBeInstanceOf(RunOutOfTime);
    expect(e.message).toBe("the gate's 20-minute run budget ran out before a GitHub advisory read; no verdict");
    expect(answered.calls).toEqual([]);
    // The first attempt answers 503 inside the budget; the budget is spent before the retry.
    t = 0;
    const refused = fakeFetch([{ status: 503 }]);
    const late = budgeted({ fetch: refused.fetch, sleep: async () => {} }, makeDeadline(() => t));
    const pause = () => {
      t = RUN_BUDGET_MS;
      return late.sleep(1);
    };
    const e2 = await readAdvisoryDate(G.a, { fetch: late.fetch, headers: {}, pause }).catch((x) => x);
    expect(e2).toBeInstanceOf(RunOutOfTime);
    expect(e2.message).toBe("the gate's 20-minute run budget ran out before a retry pause; no verdict");
    expect(refused.calls).toHaveLength(1);
  });
});

// ================================================================ BASE

const SHA_RE = /^[0-9a-f]{40}$/;

/** A git with no shallow history. `fetchOk` is every fetch's answer, or a function of (shas, opts) giving it. */
function fakeGit({ head = "1".repeat(40), mergeBases = {}, ancestors = [], parent = "2".repeat(40), fetchOk = true, mainTip = "6".repeat(40) } = {}) {
  const calls = [];
  return {
    calls,
    revParse(rev) {
      calls.push(["revParse", rev]);
      return rev === "HEAD" ? head : rev === "HEAD^" ? parent : null;
    },
    remoteTip(ref) {
      calls.push(["remoteTip", ref]);
      return ref === "refs/heads/main" ? mainTip : null;
    },
    fetch(shas, opts) {
      calls.push(["fetch", shas, opts]);
      const bad = shas.find((s) => !SHA_RE.test(s));
      if (bad !== undefined) throw new Error(`fetch of ${bad}: the gate fetches commits by sha only`);
      return typeof fetchOk === "function" ? fetchOk(shas, opts) : fetchOk;
    },
    isShallow: () => false,
    mergeBase(a, b) {
      calls.push(["mergeBase", a, b]);
      return mergeBases[b] ?? null;
    },
    isAncestor: (a) => ancestors.includes(a),
  };
}

describe("bundled packages — the copies compiled into the Monaco web serves", () => {
  const MONACO = { version: "0.55.1", dependencies: { dompurify: "3.2.7", marked: "14.0.0" } };
  /** A lock with a monaco-editor entry; its own dompurify is the overridden copy npm audits. */
  const monacoLock = (entry = MONACO, marker = "") => lockOf(["monaco-editor", "dompurify"], marker, { "monaco-editor": entry });
  /** One advisory as GitHub's list endpoint gives it. */
  const listed = (ghsa, severity, extra = {}) => ({
    ghsa_id: ghsa,
    summary: "a bundled advisory",
    severity,
    withdrawn_at: null,
    vulnerabilities: [{ package: { ecosystem: "npm", name: "dompurify" }, vulnerable_version_range: "< 3.5.0" }],
    ...extra,
  });
  /** An unchanged lock with npm clean, and GitHub's answer per `name@version`. */
  function bundledHarness(answers, { lock = monacoLock(), baseLock = lock, waivers } = {}) {
    const clean = report([]);
    const h = harness({ baseLock, headLock: lock, audits: { [lock]: clean, [baseLock]: clean }, waivers });
    h.affecting = [];
    h.deps.readBundled = async ({ name, version }) => {
      h.affecting.push(`${name}@${version}`);
      const answer = answers[`${name}@${version}`] ?? [];
      if (answer instanceof Error) throw answer;
      return answer;
    };
    return h;
  }
  const HIGH = { "dompurify@3.2.7": [listed(G.a, "high")] };

  it("fails a high in a bundled package npm's own report does not list, and passes it with a waiver", async () => {
    const failed = await runGate(bundledHarness(HIGH).deps);
    expect(failed.exitCode).toBe(EXIT.absolute);
    const [line] = linesWith(failed, G.a, STATE.pastGrace);
    expect(line).toContain("monaco-editor/dompurify");
    expect(line).toContain("scope prod");
    expect(line).toContain("bundled in monaco-editor 0.55.1");
    expect(line).toContain("vulnerable < 3.5.0");

    const waived = await runGate(bundledHarness(HIGH, { waivers: [waiver(G.a, "monaco-editor/dompurify")] }).deps);
    expect(waived.exitCode).toBe(EXIT.pass);
    expect(waived.absolute.waived).toHaveLength(1);
  });

  it("is not covered by a waiver for the lock's own copy of the package", async () => {
    const r = await runGate(bundledHarness(HIGH, { waivers: [waiver(G.a, "dompurify")] }).deps);
    expect(r.exitCode).toBe(EXIT.absolute);
    expect(r.absolute.failing.map((f) => f.state)).toEqual([STATE.pastGrace]);
  });

  it("names every bundled package at HEAD, one with no advisory included", async () => {
    const r = await runGate(bundledHarness({ "dompurify@3.2.7": [listed(G.b, "medium"), listed(G.c, "low")] }).deps);
    expect(r.exitCode).toBe(EXIT.pass);
    expect(r.lines).toContain(
      "npm-audit-gate: bundled in monaco-editor 0.55.1: monaco-editor/dompurify 3.2.7 (2 advisories, 0 high/critical), monaco-editor/marked 14.0.0 (0 advisories, 0 high/critical).",
    );
  });

  it("asks nothing when the lock holds no monaco-editor", async () => {
    const h = bundledHarness({}, { lock: LOCK_A });
    expect((await runGate(h.deps)).exitCode).toBe(EXIT.pass);
    expect(h.affecting).toEqual([]);
  });

  it.each([
    ["no dependencies", { version: "0.55.1" }, "lists no `dependencies`"],
    ["empty dependencies", { version: "0.55.1", dependencies: {} }, "lists no `dependencies`"],
    ["a range", { version: "0.55.1", dependencies: { dompurify: "^3.2.7" } }, "does not pin dompurify"],
  ])("could not audit a monaco-editor entry with %s", async (_, entry, why) => {
    const r = await runGate(bundledHarness(HIGH, { lock: monacoLock(entry) }).deps);
    expect(r.exitCode).toBe(EXIT.noVerdict);
    expect(r.lines.join()).toContain("could not audit: ");
    expect(r.lines.join()).toContain(why);
  });

  it("could not audit when GitHub's list cannot be read", async () => {
    const r = await runGate(bundledHarness({ "marked@14.0.0": new AuditUnreadable("HTTP 503") }).deps);
    expect(r.exitCode).toBe(EXIT.noVerdict);
    expect(r.lines.join()).toContain("could not audit: HTTP 503 (the HEAD audit)");
  });

  it("does not call an advisory BASE's Monaco also bundles new, and reads each package version once", async () => {
    const h = bundledHarness(HIGH, { baseLock: monacoLock(MONACO, "base"), waivers: [waiver(G.a, "monaco-editor/dompurify")] });
    const r = await runGate(h.deps);
    expect(r.exitCode).toBe(EXIT.pass);
    expect(r.diff.introduced).toEqual([]);
    expect(h.affecting).toEqual(["dompurify@3.2.7", "marked@14.0.0"]);
  });

  it("fails the diff arm on a Monaco change that brings an advisory in, waived or not", async () => {
    const baseLock = monacoLock({ version: "0.60.0", dependencies: { dompurify: "3.5.1" } });
    const r = await runGate(bundledHarness(HIGH, { baseLock, waivers: [waiver(G.a, "monaco-editor/dompurify")] }).deps);
    expect(r.exitCode).toBe(EXIT.diff);
    expect(r.diff.introduced.map((a) => a.module)).toEqual(["monaco-editor/dompurify"]);
  });

  it("checks npm's answer and GitHub's each against its own waivers", async () => {
    // GitHub reports its waived pair; npm's answer lost the one it is waived for.
    const npmShort = await runGate(bundledHarness(HIGH, { waivers: [waiver(G.a, "monaco-editor/dompurify"), waiver(G.b, "left-pad")] }).deps);
    expect(npmShort.verdict).toBe("waived-pairs-absent");
    const githubShort = await runGate(bundledHarness({}, { waivers: [waiver(G.a, "monaco-editor/dompurify")] }).deps);
    expect(githubShort.verdict).toBe("waived-pairs-absent");
    expect(githubShort.lines.join()).toContain("reported 0 advisories for monaco-editor/dompurify and none");
  });

  it("checks each bundled package's list against its own waivers", async () => {
    // dompurify's waived pair is present; marked's list came back empty.
    const waivers = [waiver(G.a, "monaco-editor/dompurify"), waiver(G.b, "monaco-editor/marked")];
    const r = await runGate(bundledHarness(HIGH, { waivers }).deps);
    expect(r.verdict).toBe("waived-pairs-absent");
    expect(r.lines.join()).toContain("reported 0 advisories for monaco-editor/marked and none");
  });

  it("takes monaco-editor/<npm name> in a waiver, and no other two-part name", () => {
    const problems = (pkg) => parseWaivers(JSON.stringify([waiver(G.a, pkg)]), NOW).problems;
    for (const ok of ["monaco-editor/dompurify", "monaco-editor/@vscode/diff", "monaco-editor"]) expect(problems(ok), ok).toEqual([]);
    for (const bad of ["monaco-editor/", "monaco-editor/a/b", "monaco-editor/monaco-editor/a", "other/dompurify"]) expect(problems(bad), bad).toHaveLength(1);
  });

  describe("readAffecting", () => {
    const pair = { name: "@vscode/diff", version: "0.0.2-145" };
    const next = "https://api.github.com/advisories?ecosystem=npm&after=abc";
    const read = (answers, pause) => {
      const { fetch, calls } = fakeFetch(answers);
      return { calls, result: readAffecting(pair, { fetch, headers: { a: "b" }, pause }) };
    };

    it("follows every page and leaves withdrawn advisories out", async () => {
      const { calls, result } = read([
        { status: 200, body: [listed(G.a, "high"), listed(G.b, "high", { withdrawn_at: daysAgo(1) })], headers: { link: `<${next}>; rel="next", <x>; rel="last"` } },
        { status: 200, body: [listed(G.c, "low")], headers: { link: '<x>; rel="prev"' } },
      ]);
      expect((await result).map((a) => a.ghsa_id)).toEqual([G.a, G.c]);
      expect(calls.map((c) => c.url)).toEqual([
        "https://api.github.com/advisories?ecosystem=npm&affects=%40vscode%2Fdiff%400.0.2-145&per_page=100",
        next,
      ]);
    });

    it("starts over once after a pause, so a failed page leaves no partial list", async () => {
      let pauses = 0;
      const page = { status: 200, body: [listed(G.a, "high")], headers: { link: `<${next}>; rel="next"` } };
      const { calls, result } = read([page, { status: 502 }, { status: 200, body: [listed(G.c, "low")] }], () => pauses++);
      expect((await result).map((a) => a.ghsa_id)).toEqual([G.c]);
      expect([calls.length, pauses]).toEqual([3, 1]);
    });

    it.each([
      ["a refusal", { status: 403, headers: { "x-ratelimit-remaining": "0" } }, "HTTP 403 (rate limit exhausted)"],
      ["a request that throws", new Error("socket hang up"), "request failed (socket hang up)"],
      ["an answer that is not a list", { status: 200, body: { message: "no" } }, "the answer is not a list of advisories"],
      ["an entry with no GHSA", { status: 200, body: [{ severity: "high" }] }, "the answer is not a list of advisories"],
      ["a next page elsewhere", { status: 200, body: [], headers: { link: '<https://example.com/advisories?x>; rel="next"' } }, "not on the advisories endpoint"],
      ["an unquoted next link", { status: 200, body: [], headers: { link: `<${next}>; rel=next` } }, "in a form the gate does not read"],
      ["a next link with another parameter first", { status: 200, body: [], headers: { link: `<${next}>; title="x"; rel="next"` } }, "in a form the gate does not read"],
      ["pages without end", { status: 200, body: [], headers: { link: `<${next}>; rel="next"` } }, "more than 20 pages"],
    ])("is unreadable after %s", async (_, answer, why) => {
      const error = await read([answer]).result.catch((e) => e);
      expect(error).toBeInstanceOf(AuditUnreadable);
      expect(error.message).toContain("advisories for @vscode/diff@0.0.2-145, bundled in monaco-editor");
      expect(error.message).toContain(why);
    });

    it("sends the workflow's token through the production reader", async () => {
      const { fetch, calls } = fakeFetch([{ status: 200, body: [] }]);
      expect(await makeAffectingReader({ fetch, env: { GITHUB_TOKEN: "test-token-value" }, pause: () => {} })(pair)).toEqual([]);
      expect(calls[0].init.headers).toMatchObject({ Accept: "application/vnd.github+json", Authorization: "Bearer test-token-value" });
    });

    it("lets the spent run budget end the run", async () => {
      expect(await read([new RunOutOfTime("spent")]).result.catch((e) => e)).toBeInstanceOf(RunOutOfTime);
    });
  });
});

describe("resolveBase — BASE for each Actions event", () => {
  it("has no BASE for a schedule run, says why, and touches no git", () => {
    const git = fakeGit();
    expect(resolveBase({ eventName: "schedule", ref: "refs/heads/main" }, git)).toEqual({
      base: null,
      how: "a schedule run has no change to compare: it judges the tree as it stands, so the diff arm is skipped and only the absolute arm runs.",
    });
    expect(git.calls).toEqual([]);
  });

  it("refuses an event or a ref frontend-npm-audit.yml does not run on, before any git call (exit 2)", () => {
    // Literals: the workflow runs on pull_request, a push to main and schedule only.
    for (const [ctx, named] of [
      [{ eventName: "workflow_dispatch", ref: "refs/heads/main" }, "workflow_dispatch on refs/heads/main"],
      [{ eventName: "push", ref: "refs/heads/develop", before: "4".repeat(40) }, "push on refs/heads/develop"],
      [{ eventName: "push", ref: "refs/heads/merge-candidate/x" }, "push on refs/heads/merge-candidate/x"],
      [{ eventName: "push", ref: "refs/tags/main" }, "push on refs/tags/main"],
      [{ eventName: "push" }, "push on no ref"],
      [{ eventName: "merge_group", ref: "refs/heads/gh-readonly-queue/main/pr-1" }, "merge_group on refs/heads/gh-readonly-queue/main/pr-1"],
      [{ ref: "refs/heads/main" }, "an unnamed event on refs/heads/main"],
    ]) {
      const git = fakeGit();
      const e = thrown(() => resolveBase(ctx, git));
      expect(e).toBeInstanceOf(GateUsageError);
      expect(exitForError(e)).toBe(2);
      expect(e.message).toBe(`this gate runs on pull_request, a push to main and schedule (frontend-npm-audit.yml); ${named} is none of them`);
      expect(git.calls).toEqual([]);
    }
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

  it("falls back to HEAD^ on a push to main when origin names no main, and ends the run with no verdict when main's fetch fails", () => {
    const push = { eventName: "push", ref: "refs/heads/main", before: "0".repeat(40) };
    const tip = "6".repeat(40);
    // origin has no refs/heads/main: no merge-base to take, so the push's LAST RESORT.
    const logs = [];
    const unread = fakeGit({ mainTip: null });
    expect(resolveBase(push, unread, (l) => logs.push(l))).toEqual({ base: "2".repeat(40), how: "HEAD^ (LAST RESORT)" });
    expect(unread.calls.some((x) => x[0] === "mergeBase")).toBe(false);
    expect(logs.some((l) => l.startsWith("::warning title=npm audit gate::BASE fell back to HEAD^"))).toBe(true);
    // origin named main's tip and fetching it failed: git's failure, not an answer (exit 1).
    const failed = thrown(() => resolveBase(push, fakeGit({ fetchOk: (shas) => !shas.includes(tip) })));
    expect(failed).toBeInstanceOf(Error);
    expect(failed).not.toBeInstanceOf(GateUsageError);
    expect(failed.message).toBe(`git fetch of origin/main ${tip} failed`);
    expect(exitForError(failed)).toBe(1);
  });

  it("fetches main by the sha origin names for it, and takes the merge-base with that sha", () => {
    const tip = "6".repeat(40);
    const m = "5".repeat(40);
    const git = fakeGit({ mergeBases: { [tip]: m } });
    expect(resolveBase({ eventName: "push", ref: "refs/heads/main", before: "0".repeat(40) }, git)).toEqual({ base: m, how: `merge-base of HEAD with origin/main ${tip}` });
    expect(git.calls.filter((x) => x[0] !== "revParse")).toEqual([
      ["fetch", ["1".repeat(40)], { depth: 2, refetch: true }],
      ["remoteTip", "refs/heads/main"],
      ["fetch", [tip], { depth: 2 }],
      ["mergeBase", "1".repeat(40), tip],
    ]);
  });

  it("refuses an event sha that is not 40 lowercase hex characters before any git call, and allows a new branch's all-zero `before`", () => {
    const head = "3".repeat(40);
    for (const ctx of [
      { eventName: "pull_request", prBaseSha: "abc1234" },
      { eventName: "pull_request", prBaseSha: head, prHeadSha: "A".repeat(40) },
      { eventName: "push", ref: "refs/heads/main", before: "refs/heads/main" },
      { eventName: "push", ref: "refs/heads/main", before: `--upload-pack=x${"0".repeat(25)}` },
    ]) {
      const git = fakeGit();
      expect(() => resolveBase(ctx, git)).toThrow(GateUsageError);
      expect(() => resolveBase(ctx, git)).toThrow("is not a full commit sha (40 lowercase hex characters)");
      expect(git.calls).toEqual([]);
    }
    const tip = "6".repeat(40);
    const m = "5".repeat(40);
    const git = fakeGit({ mergeBases: { [tip]: m } });
    expect(resolveBase({ eventName: "push", ref: "refs/heads/main", before: "0".repeat(40) }, git)).toEqual({ base: m, how: `merge-base of HEAD with origin/main ${tip}` });
    expect(git.calls.some((x) => x[0] === "fetch" && x[1].includes("0".repeat(40)))).toBe(false);
  });
});

/** A fixture commit's sha: the sha-1 of its name, so a test names commits and the gate still sees full shas. */
const shaOf = (name) => createHash("sha1").update(name).digest("hex");

/** A linear history `tag-0` (the root, or a child of `root`) .. `tag-(n-1)` (the tip). */
function chain(tag, n, root = null) {
  const parents = {};
  for (let i = 0; i < n; i++) parents[`${tag}-${i}`] = i ? [`${tag}-${i - 1}`] : root ? [root] : [];
  return parents;
}

/**
 * The job's shallow clone behind resolveBase's git interface, modelling what
 * git does rather than what the gate's comments say. `parents` is the remote's
 * commit graph by name (name -> parent names, first parent first); the
 * interface speaks shas, shaOf(name), and fetch() refuses anything else. The
 * clone starts as actions/checkout leaves it, holding HEAD alone, and its
 * shallow boundary is every held commit whose parents it does not hold.
 * fetch() runs makeRealGit's rules over git's:
 *   - a depth fetch leaves out a sha already held unless `refetch` (the
 *     held-commit filter), and fetches nothing when none is left;
 *   - on a clone that is not shallow, a depth fetch holds the shas' whole
 *     history (no --depth flag), and a deepen or an unshallow does nothing;
 *   - depth N holds the N commits nearest each sha, and the farthest of them
 *     become boundary even when the clone held them complete: git cuts a held
 *     commit's history back to the depth;
 *   - deepen N applies that rule from every boundary commit below the shas,
 *     N + 1 deep (N more commits); unshallow holds everything;
 *   - a sha origin does not have fails the fetch, and so does a fetch git
 *     would run for which failFetch(shas, opts) is true: origin unreachable,
 *     say, which git also exits 128 for. A failed fetch adds nothing.
 * Every answer comes from what is held, never through the boundary, and
 * mergeBase and isAncestor throw for a commit the clone does not hold: git
 * exits 128 for one, and makeRealGit throws on that exit.
 */
function shallowClone(parents, { head, main = head, failFetch = () => false }) {
  const names = new Map(Object.keys(parents).map((n) => [shaOf(n), n]));
  const held = new Set([head]);
  const boundary = new Set((parents[head] ?? []).length ? [head] : []);
  const calls = [];
  const applyDepth = (tip, depth) => {
    const seen = new Set([tip]);
    let layer = [tip];
    for (let gen = 1; layer.length && gen <= depth; gen++) {
      const next = [];
      for (const x of layer) {
        held.add(x);
        const ps = parents[x] ?? [];
        if (gen < depth) {
          boundary.delete(x);
          for (const p of ps.filter((q) => !seen.has(q))) {
            seen.add(p);
            next.push(p);
          }
        } else if (ps.length) {
          boundary.add(x);
        }
      }
      layer = next;
    }
  };
  /** Every commit below `tips` on origin, the tips included. */
  const below = (tips) => {
    const seen = new Set();
    const stack = [...tips];
    while (stack.length) {
      const x = stack.pop();
      if (seen.has(x)) continue;
      seen.add(x);
      stack.push(...(parents[x] ?? []));
    }
    return seen;
  };
  /** `x` and every held commit below it, never through the boundary. */
  const reach = (x0) => {
    const seen = new Set();
    const stack = [x0];
    while (stack.length) {
      const x = stack.pop();
      if (seen.has(x)) continue;
      seen.add(x);
      if (!boundary.has(x)) stack.push(...(parents[x] ?? []).filter((p) => held.has(p)));
    }
    return seen;
  };
  const heldName = (sha) => (names.has(sha) && held.has(names.get(sha)) ? names.get(sha) : null);
  /** A held commit's name; for any other sha, what makeRealGit throws on git's exit 128. */
  const mustHold = (sha, command) => {
    const n = heldName(sha);
    if (!n) throw new Error(`git ${command} failed: exit 128 (the clone does not hold ${sha})`);
    return n;
  };
  return {
    calls,
    fetches: () => calls.filter((x) => x[0] === "fetch").map((x) => [x[1], x[2]]),
    revParse(rev) {
      if (rev === "HEAD") return shaOf(head);
      const nth = /^HEAD\^([12]?)$/.exec(rev);
      if (nth) {
        const p = boundary.has(head) ? undefined : (parents[head] ?? [])[Number(nth[1] || 1) - 1];
        return p ? shaOf(p) : null;
      }
      return heldName(rev) ? rev : null;
    },
    remoteTip(ref) {
      calls.push(["remoteTip", ref]);
      return ref === "refs/heads/main" ? shaOf(main) : null;
    },
    fetch(shas, opts) {
      calls.push(["fetch", shas, opts]);
      const bad = shas.find((s) => !SHA_RE.test(s));
      if (bad !== undefined) throw new Error(`fetch of ${bad}: the gate fetches commits by sha only`);
      const relative = opts.deepen !== undefined || opts.depth === "unshallow";
      const wanted = relative || opts.refetch ? shas : shas.filter((s) => !heldName(s));
      if (!wanted.length) return true;
      if (!boundary.size && relative) return true;
      if (failFetch(shas, opts) || wanted.some((s) => !names.has(s))) return false;
      const tips = wanted.map((s) => names.get(s));
      if (!boundary.size) for (const t of tips) applyDepth(t, Infinity);
      else if (opts.depth === "unshallow") for (const x of [...tips, ...boundary]) applyDepth(x, Infinity);
      else if (opts.deepen !== undefined) for (const b of [...boundary].filter((x) => below(tips).has(x))) applyDepth(b, opts.deepen + 1);
      else for (const t of tips) applyDepth(t, opts.depth);
      return true;
    },
    isShallow: () => boundary.size > 0,
    mergeBase(a, b) {
      calls.push(["mergeBase", a, b]);
      const ra = mustHold(a, "merge-base");
      const rb = mustHold(b, "merge-base");
      const fromB = reach(rb);
      const common = [...reach(ra)].filter((x) => fromB.has(x));
      // The best common ancestors: those below no other common ancestor.
      const under = new Set();
      const stack = common.flatMap((x) => (boundary.has(x) ? [] : (parents[x] ?? []).filter((p) => held.has(p))));
      while (stack.length) {
        const x = stack.pop();
        if (under.has(x)) continue;
        under.add(x);
        if (!boundary.has(x)) stack.push(...(parents[x] ?? []).filter((p) => held.has(p)));
      }
      const best = common.filter((x) => !under.has(x)).sort()[0];
      return best ? shaOf(best) : null;
    },
    isAncestor(a, b) {
      calls.push(["isAncestor", a, b]);
      const ra = mustHold(a, "merge-base --is-ancestor");
      return reach(mustHold(b, "merge-base --is-ancestor")).has(ra);
    },
  };
}

describe("resolveBase — what a shallow CI clone has to fetch", () => {
  it("needs no deepening for a PR whose base is the merge commit's first parent: the depth-2 refetch of HEAD holds it", () => {
    const parents = { ...chain("m", 10), "p-0": ["m-6"], merge: ["m-9", "p-0"] };
    const git = shallowClone(parents, { head: "merge" });
    expect(resolveBase({ eventName: "pull_request", prBaseSha: shaOf("m-9") }, git)).toEqual({ base: shaOf("m-9"), how: `merge-base of HEAD with PR base ${shaOf("m-9")}` });
    expect(git.fetches()).toEqual([
      [[shaOf("merge")], { depth: 2, refetch: true }],
      [[shaOf("m-9")], { depth: 1 }],
    ]);
  });

  it("deepens by 50 commits, not the whole history, when the PR base moved past the merge commit's first parent", () => {
    const parents = { ...chain("m", 12), "p-0": ["m-5"], merge: ["m-7", "p-0"] };
    const git = shallowClone(parents, { head: "merge" });
    expect(resolveBase({ eventName: "pull_request", prBaseSha: shaOf("m-11") }, git)).toEqual({ base: shaOf("m-7"), how: `merge-base of HEAD with PR base ${shaOf("m-11")}` });
    expect(git.fetches()).toEqual([
      [[shaOf("merge")], { depth: 2, refetch: true }],
      [[shaOf("m-11")], { depth: 1 }],
      [[shaOf("merge"), shaOf("m-11")], { deepen: 50 }],
    ]);
  });

  it("takes BASE from the merge commit's first parent when its second parent is the PR head, even ahead of the event's base sha, and fetches nothing more", () => {
    const parents = { ...chain("m", 12), "p-0": ["m-5"], merge: ["m-11", "p-0"] };
    const git = shallowClone(parents, { head: "merge" });
    // The event's base m-7 is an ancestor of the first parent m-11: it is also HEAD's merge-base with m-7.
    expect(resolveBase({ eventName: "pull_request", prBaseSha: shaOf("m-7"), prHeadSha: shaOf("p-0") }, git)).toEqual({
      base: shaOf("m-11"),
      how: `HEAD^1 ${shaOf("m-11")}, the first parent of the merge commit whose second parent is the PR head; the event's base sha is ${shaOf("m-7")}`,
    });
    expect(git.fetches()).toEqual([[[shaOf("merge")], { depth: 2, refetch: true }]]);
    const same = resolveBase({ eventName: "pull_request", prBaseSha: shaOf("m-11"), prHeadSha: shaOf("p-0") }, shallowClone(parents, { head: "merge" }));
    expect(same).toEqual({ base: shaOf("m-11"), how: `HEAD^1 ${shaOf("m-11")}, the first parent of the merge commit whose second parent is the PR head` });
  });

  it("takes the merge-base with the event's base sha when HEAD^2 is not the PR head, and when no PR head is given", () => {
    const parents = { ...chain("m", 12), "p-0": ["m-5"], merge: ["m-11", "p-0"] };
    const viaMergeBase = { base: shaOf("m-7"), how: `merge-base of HEAD with PR base ${shaOf("m-7")}` };
    const logs = [];
    const other = shallowClone(parents, { head: "merge" });
    expect(resolveBase({ eventName: "pull_request", prBaseSha: shaOf("m-7"), prHeadSha: shaOf("p-9") }, other, (l) => logs.push(l))).toEqual(viaMergeBase);
    expect(logs).toContain(`npm-audit-gate: BASE is not HEAD^1: HEAD^2 is ${shaOf("p-0")}, not the PR head ${shaOf("p-9")}; using the merge-base with the PR base.`);
    expect(other.fetches()[1]).toEqual([[shaOf("m-7")], { depth: 1 }]);
    expect(resolveBase({ eventName: "pull_request", prBaseSha: shaOf("m-7") }, shallowClone(parents, { head: "merge" }))).toEqual(viaMergeBase);
    expect(() => resolveBase({ eventName: "pull_request", prHeadSha: shaOf("p-9") }, shallowClone(parents, { head: "merge" }))).toThrow(
      "pull_request event without a base sha",
    );
  });

  it("reaches a multi-commit push's `before` with one bounded deepening, never unshallowing", () => {
    const git = shallowClone(chain("m", 200), { head: "m-199" });
    expect(resolveBase({ eventName: "push", ref: "refs/heads/main", before: shaOf("m-196") }, git)).toEqual({ base: shaOf("m-196"), how: `push 'before' ${shaOf("m-196")}` });
    expect(git.fetches()).toEqual([
      [[shaOf("m-199")], { depth: 2, refetch: true }],
      [[shaOf("m-196")], { depth: 1 }],
      [[shaOf("m-199"), shaOf("m-196")], { deepen: 50 }],
    ]);
  });

  it("unshallows only after deepening by 50 and then by 1000 commits has not reached `before`", () => {
    const logs = [];
    const git = shallowClone(chain("m", 1300), { head: "m-1299" });
    expect(resolveBase({ eventName: "push", ref: "refs/heads/main", before: shaOf("m-100") }, git, (l) => logs.push(l)).base).toBe(shaOf("m-100"));
    expect(git.fetches().slice(2)).toEqual([
      [[shaOf("m-1299"), shaOf("m-100")], { deepen: 50 }],
      [[shaOf("m-1299"), shaOf("m-100")], { deepen: 1000 }],
      [[shaOf("m-1299"), shaOf("m-100")], { depth: "unshallow" }],
    ]);
    expect(logs.filter((l) => l.includes("unshallowing"))).toHaveLength(1);
  });

  it("falls back to HEAD^, with a warning, after a force push: main's merge-base with the pushed main is HEAD itself", () => {
    const parents = { ...chain("m", 10), "old-4": ["m-3"], "old-5": ["old-4"] };
    const logs = [];
    const git = shallowClone(parents, { head: "m-9" });
    expect(resolveBase({ eventName: "push", ref: "refs/heads/main", before: shaOf("old-5") }, git, (l) => logs.push(l))).toEqual({
      base: shaOf("m-8"),
      how: "HEAD^ (LAST RESORT)",
    });
    expect(logs.some((l) => l.includes(`push 'before' ${shaOf("old-5")} is not an ancestor of HEAD (force push?)`))).toBe(true);
    expect(logs.some((l) => l.startsWith("::warning title=npm audit gate::BASE fell back to HEAD^"))).toBe(true);
  });

  it("deepens once more when main's tip is HEAD's child: the tip's depth-2 fetch cuts HEAD's own history back", () => {
    // Measured, git 2.53.0: after `git fetch --depth=2 <HEAD's child>`, HEAD is
    // a boundary commit and HEAD^ no longer resolves; one --deepen brings it back.
    const logs = [];
    const git = shallowClone(chain("m", 11), { head: "m-9", main: "m-10", failFetch: (shas) => shas.includes(shaOf("m-7")) });
    expect(resolveBase({ eventName: "push", ref: "refs/heads/main", before: shaOf("m-7") }, git, (l) => logs.push(l))).toEqual({
      base: shaOf("m-8"),
      how: "HEAD^ (LAST RESORT)",
    });
    expect(git.fetches()).toEqual([
      [[shaOf("m-9")], { depth: 2, refetch: true }],
      [[shaOf("m-7")], { depth: 1 }],
      [[shaOf("m-7")], { depth: 1 }],
      [[shaOf("m-10")], { depth: 2 }],
      [[shaOf("m-9")], { deepen: 50 }],
    ]);
    expect(logs.some((l) => l.startsWith("::warning title=npm audit gate::BASE fell back to HEAD^"))).toBe(true);
  });

  it("fetches main's tip by the sha `git ls-remote` reads for it, deepening with that sha as a tip", () => {
    // A push that created main (an all-zero `before`), with origin's main since moved to another line.
    const parents = { ...chain("m", 10), "x-0": ["m-6"], "x-1": ["x-0"] };
    const git = shallowClone(parents, { head: "x-1", main: "m-9" });
    expect(resolveBase({ eventName: "push", ref: "refs/heads/main", before: "0".repeat(40) }, git)).toEqual({
      base: shaOf("m-6"),
      how: `merge-base of HEAD with origin/main ${shaOf("m-9")}`,
    });
    expect(git.calls.filter((x) => x[0] === "remoteTip")).toEqual([["remoteTip", "refs/heads/main"]]);
    expect(git.fetches()).toEqual([
      [[shaOf("x-1")], { depth: 2, refetch: true }],
      [[shaOf("m-9")], { depth: 2 }],
      [[shaOf("x-1"), shaOf("m-9")], { deepen: 50 }],
    ]);
    expect(git.fetches().flatMap(([shas]) => shas).every((s) => SHA_RE.test(s))).toBe(true);
  });

  it("falls back to HEAD^, with a warning, when a pushed main shares no commit with origin's main, after deepening as far as it goes", () => {
    const logs = [];
    const git = shallowClone({ ...chain("m", 5), ...chain("x", 5) }, { head: "x-4", main: "m-4" });
    expect(resolveBase({ eventName: "push", ref: "refs/heads/main", before: "0".repeat(40) }, git, (l) => logs.push(l))).toEqual({
      base: shaOf("x-3"),
      how: "HEAD^ (LAST RESORT)",
    });
    expect(git.calls.filter((x) => x[0] === "remoteTip")).toEqual([["remoteTip", "refs/heads/main"]]);
    expect(logs.some((l) => l.startsWith("::warning title=npm audit gate::BASE fell back to HEAD^"))).toBe(true);
  });
});

describe("resolveBase — a fetch that git runs and that fails ends the run with no verdict, never a weaker BASE", () => {
  /** What resolveBase throws: a plain Error, which main() turns into exit 1 with no verdict. Returns its message. */
  const failure = (fn) => {
    const e = thrown(fn);
    expect(e).toBeInstanceOf(Error);
    expect(e).not.toBeInstanceOf(GateUsageError);
    expect(exitForError(e)).toBe(1);
    return e.message;
  };
  const deepening = (shas, opts) => opts.deepen !== undefined || opts.depth === "unshallow";

  it("throws at the failed deepen fetch of a multi-commit push whose `before` 50 more commits would reach, rather than falling back to HEAD^", () => {
    // Every deepening fetch fails (origin stopped answering after the first two
    // fetches): before this fix the gate read each failure as history that does
    // not reach `before`, blamed a force push, and compared HEAD^ alone.
    const logs = [];
    const git = shallowClone(chain("m", 200), { head: "m-199", failFetch: deepening });
    expect(failure(() => resolveBase({ eventName: "push", ref: "refs/heads/main", before: shaOf("m-196") }, git, (l) => logs.push(l)))).toBe(
      "git fetch --deepen=50 failed",
    );
    expect(git.fetches()).toEqual([
      [[shaOf("m-199")], { depth: 2, refetch: true }],
      [[shaOf("m-196")], { depth: 1 }],
      [[shaOf("m-199"), shaOf("m-196")], { deepen: 50 }],
    ]);
    expect(git.calls.some((x) => x[0] === "remoteTip")).toBe(false);
    expect(logs.filter((l) => l.includes("force push?") || l.includes("HEAD^"))).toEqual([]);
  });

  it("throws at a failed unshallow fetch, after deepening by 50 and by 1000 did not reach `before`", () => {
    const git = shallowClone(chain("m", 1300), { head: "m-1299", failFetch: (shas, opts) => opts.depth === "unshallow" });
    expect(failure(() => resolveBase({ eventName: "push", ref: "refs/heads/main", before: shaOf("m-100") }, git))).toBe("git fetch --unshallow failed");
    expect(git.fetches().slice(2).map(([, opts]) => opts)).toEqual([{ deepen: 50 }, { deepen: 1000 }, { depth: "unshallow" }]);
    expect(git.calls.some((x) => x[0] === "remoteTip")).toBe(false);
  });

  it("throws at a failed depth-2 refetch of HEAD, before any other git call", () => {
    const git = shallowClone(chain("m", 10), { head: "m-9", failFetch: (shas, opts) => opts.refetch === true });
    expect(failure(() => resolveBase({ eventName: "push", ref: "refs/heads/main", before: shaOf("m-8") }, git))).toBe(`git fetch of HEAD ${shaOf("m-9")} and its parents failed`);
    expect(git.calls).toEqual([["fetch", [shaOf("m-9")], { depth: 2, refetch: true }]]);
  });

  it("throws at a failed fetch of the PR base", () => {
    const parents = { ...chain("m", 12), "p-0": ["m-5"], merge: ["m-7", "p-0"] };
    const git = shallowClone(parents, { head: "merge", failFetch: (shas) => shas.includes(shaOf("m-11")) });
    expect(failure(() => resolveBase({ eventName: "pull_request", prBaseSha: shaOf("m-11") }, git))).toBe(`git fetch of the PR base ${shaOf("m-11")} failed`);
    expect(git.fetches().at(-1)).toEqual([[shaOf("m-11")], { depth: 1 }]);
  });

  it("throws at a failed fetch of origin/main's tip, rather than falling back to HEAD^", () => {
    const failMain = (shas) => shas.includes(shaOf("m-9"));
    // A push used to fall back to HEAD^ here.
    const git = shallowClone({ ...chain("m", 10), ...chain("d", 4, "m-5") }, { head: "d-3", main: "m-9", failFetch: failMain });
    expect(failure(() => resolveBase({ eventName: "push", ref: "refs/heads/main", before: "0".repeat(40) }, git))).toBe(
      `git fetch of origin/main ${shaOf("m-9")} failed`,
    );
  });

  it("reads a push's `before` that two fetches, made at once, cannot fetch as gone, as after a force push, and takes the merge-base with main instead", () => {
    const logs = [];
    // origin's main has since moved to another line (m-9), so the merge-base with it is below HEAD.
    const git = shallowClone({ ...chain("m", 10), ...chain("d", 4, "m-5") }, { head: "d-3", main: "m-9", failFetch: (shas) => shas.includes(shaOf("d-1")) });
    expect(resolveBase({ eventName: "push", ref: "refs/heads/main", before: shaOf("d-1") }, git, (l) => logs.push(l))).toEqual({
      base: shaOf("m-5"),
      how: `merge-base of HEAD with origin/main ${shaOf("m-9")}`,
    });
    expect(logs).toContain(`npm-audit-gate: push 'before' ${shaOf("d-1")} could not be fetched, twice; using merge-base with main.`);
    expect(git.fetches().slice(1, 4)).toEqual([
      [[shaOf("d-1")], { depth: 1 }],
      [[shaOf("d-1")], { depth: 1 }],
      [[shaOf("m-9")], { depth: 2 }],
    ]);
  });

  it("takes a push's `before` whose first fetch fails and whose retry, made at once, succeeds, with no read of origin's main", () => {
    const logs = [];
    let failed = 0;
    // One transient failure: the first fetch of d-1 fails, and every later one succeeds.
    const once = (shas) => shas.includes(shaOf("d-1")) && failed++ === 0;
    const git = shallowClone({ ...chain("m", 10), ...chain("d", 4, "m-5") }, { head: "d-3", main: "m-9", failFetch: once });
    expect(resolveBase({ eventName: "push", ref: "refs/heads/main", before: shaOf("d-1") }, git, (l) => logs.push(l))).toEqual({
      base: shaOf("d-1"),
      how: `push 'before' ${shaOf("d-1")}`,
    });
    expect(git.fetches().slice(1, 3)).toEqual([
      [[shaOf("d-1")], { depth: 1 }],
      [[shaOf("d-1")], { depth: 1 }],
    ]);
    expect(git.calls.filter((x) => x[0] === "remoteTip")).toEqual([]);
    expect(logs.filter((l) => l.includes("could not be fetched"))).toEqual([]);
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

  it("bounds the package and range the registry sent in each arm's annotation, as the log line does", async () => {
    // A package name with a backtick, 309 characters long, and a range of 2501.
    const name = `left-pad\`${"x".repeat(300)}`;
    const wide = vuln("left-pad", "high", [via(name, G.a, "high", { range: `<${"9".repeat(2500)}` })]);
    const shownName = `left-pad?${"x".repeat(205)}…`;
    const shownRange = `<${"9".repeat(1999)}…`;
    const r = await runGate(changed(report([]), report([wide])).deps);
    expect(r.exitCode).toBe(EXIT.both);
    expect(r.annotations.filter((a) => a.startsWith("::error "))).toEqual([
      `::error title=npm audit gate (diff arm)::${shownName} GHSA-2222-3333-4444 high (published 2026-11-17 (30d ago)): new at HEAD; vulnerable ${shownRange}`,
      `::error title=npm audit gate (absolute arm)::${shownName} GHSA-2222-3333-4444 high (published 2026-11-17 (30d ago)): past grace, no waiver; vulnerable ${shownRange}`,
    ]);
    const young = await runGate(unchanged(report([wide]), undefined, { [G.a]: { created: daysAgo(1) } }).deps);
    expect(young.exitCode).toBe(EXIT.pass);
    expect(young.annotations).toEqual([
      `::warning title=npm audit gate::high GHSA-2222-3333-4444 in ${shownName} fails this gate in 6 day(s) unless fixed or waived (published 2026-12-16 (1d ago))`,
    ]);
  });

  it("escapeAnnotation() escapes %, CR and LF in a command's message only", () => {
    expect(escapeAnnotation("::error title=t::50%\r\nnext")).toBe("::error title=t::50%25%0D%0Anext");
    expect(escapeAnnotation("plain 50%")).toBe("plain 50%");
  });

  it("shownSeverity() prints one of npm's own severity words, and anything else as `?`", () => {
    for (const word of ["critical", "high", "moderate", "low", "info"]) expect(shownSeverity(word)).toBe(word);
    expect(shownSeverity("severe")).toBe("?");
    // The parser's own word for a missing severity is not npm's.
    expect(shownSeverity("unknown")).toBe("?");
    expect(shownSeverity("high\n::warning::x")).toBe("?");
  });
});

// ================================================================== main

/** What npm prints for the tree in its cwd: `controlOut` for the control's lock, else `npmOut`. npm audit exits 1 when it finds advisories; the gate reads the report, not the code. */
function npmAnswer(opts, npmOut, controlOut = CONTROL_REPORT) {
  return { status: 1, stdout: isControl(readFileSync(join(opts.cwd, "package-lock.json"), "utf8")) ? controlOut : npmOut, stderr: "" };
}

/** A spawn stand-in answering the git reads main() makes, and npm by npmAnswer(). An npm call records the lock it ran over. */
function fakeSpawn(tree, npmOut, controlOut) {
  const calls = [];
  const spawn = (cmd, args = [], opts = {}) => {
    calls.push({ cmd, args, opts, ...(cmd === "git" ? {} : { lock: readFileSync(join(opts.cwd, "package-lock.json"), "utf8") }) });
    if (cmd === "git") {
      if (args[0] === "rev-parse") return { status: 0, stdout: `${"a".repeat(40)}\n`, stderr: "" };
      if (args[0] === "ls-tree") return { status: 0, stdout: tree[args.at(-1)] == null ? "" : `100644 blob x\t${args.at(-1)}\0`, stderr: "" };
      if (args[0] === "show") return { status: 0, stdout: tree[args[1].slice(args[1].indexOf(":") + 1)], stderr: "" };
      // Real git exits 128 (129 for a usage error) on a command it cannot run; 1 is a negative answer the module acts on.
      return { status: 128, stdout: "", stderr: `unexpected git ${args[0]}` };
    }
    return npmAnswer(opts, npmOut, controlOut);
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
    const npm = calls.find((c) => c.lock === LOCK_A);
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

  it("passes PR_HEAD_SHA to resolveBase: a pull_request run takes BASE from the merge commit's first parent, with one fetch", async () => {
    const [head, first, second, eventBase] = ["a", "b", "c", "d"].map((x) => x.repeat(40));
    const revs = { HEAD: head, "HEAD^1": first, "HEAD^2": second, [head]: head, [first]: first };
    const calls = [];
    const spawn = (cmd, args, opts) => {
      calls.push([cmd, ...args]);
      if (cmd !== "git") return npmAnswer(opts, report([]));
      if (args[1] === "--is-shallow-repository") return { status: 0, stdout: "true\n", stderr: "" };
      if (args[0] === "rev-parse") {
        const rev = revs[args[3].replace(/\^\{commit\}$/, "")];
        return rev ? { status: 0, stdout: `${rev}\n`, stderr: "" } : { status: 1, stdout: "", stderr: "" };
      }
      if (args[0] === "fetch") return { status: 0, stdout: "", stderr: "" };
      if (args[0] === "ls-tree") return { status: 0, stdout: tree[args.at(-1)] == null ? "" : `100644 blob x\t${args.at(-1)}\0`, stderr: "" };
      if (args[0] === "show") return { status: 0, stdout: tree[args[1].slice(args[1].indexOf(":") + 1)], stderr: "" };
      // Real git exits 128 (129 for a usage error) on a command it cannot run; 1 is a negative answer the module acts on.
      return { status: 128, stdout: "", stderr: `unexpected git ${args[0]}` };
    };
    const env = { PATH: "/bin", GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "pull_request", GITHUB_REF: "refs/pull/7/merge", PR_BASE_SHA: eventBase, PR_HEAD_SHA: second };
    const out = [];
    expect(await main([], { spawn, env, write: (t) => out.push(t), fetch: datesFetch() })).toBe(0);
    expect(out.join("")).toContain(
      `BASE=${first} (HEAD^1 ${first}, the first parent of the merge commit whose second parent is the PR head; the event's base sha is ${eventBase})`,
    );
    expect(calls.filter((x) => x[0] === "git" && x[1] === "fetch")).toHaveLength(1);
  });

  it("returns 1 with an ::error naming the fetch, and no verdict, when a git fetch fails while BASE is resolved, with git's words logged through logLine()", async () => {
    const head = "a".repeat(40);
    const calls = [];
    const spawn = (cmd, args) => {
      calls.push([cmd, ...args]);
      if (cmd !== "git") return { status: 1, stdout: report([]), stderr: "" };
      if (args[1] === "--is-shallow-repository") return { status: 0, stdout: "true\n", stderr: "" };
      if (args[0] === "rev-parse") return { status: 0, stdout: `${head}\n`, stderr: "" };
      // What git fetch exits when origin cannot be reached, with a second line that tries to forge a command.
      if (args[0] === "fetch") return { status: 128, stdout: "", stderr: "fatal: unable to access origin\n##[error]forged ::error::x" };
      return { status: 128, stdout: "", stderr: `unexpected git ${args[0]}` };
    };
    const env = { PATH: "/bin", GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/main", PUSH_BEFORE: "b".repeat(40) };
    const out = [];
    expect(await main([], { spawn, env, write: (t) => out.push(t), fetch: datesFetch() })).toBe(1);
    expect(out.join("")).toBe(
      "npm-audit-gate: git fetch said: fatal: unable to access origin\n" +
        "npm-audit-gate: git fetch said: ##?[error]forged ::error::x\n" +
        `::error title=npm audit gate::git fetch of HEAD ${head} and its parents failed\n` +
        "npm-audit-gate: no verdict, and nothing was judged: the run stopped before a verdict, whatever it had read. Re-run the job; if it stops here again, the lines above name the git or npm step that failed or ran slow (origin unreachable, or a runner too slow to finish in time).\n",
    );
    expect(calls.filter((c) => c[0] !== "git")).toEqual([]);
  });

  it("tells a run refused as given that a re-run meets the same refusal, and names the rebase", () => {
    expect(noVerdictRemedy(2)).toBe(
      "no verdict, and nothing was judged: the revisions or the event above cannot be judged as given, and a re-run of the same event meets the same refusal. A pull request whose head shares no commit with its base is rebased on main.",
    );
    expect(noVerdictRemedy(1)).toContain("Re-run the job;");
  });

  describe("a local run takes BASE from the clone's own origin/main, with no fetch", () => {
    const [head, origin, base] = ["a", "c", "d"].map((x) => x.repeat(40));
    /** main() outside Actions over a clone where `revs` resolve and HEAD's merge-base with origin/main is `mergeBase` (null: none). */
    const local = async (argv, { revs, mergeBase }) => {
      const calls = [];
      const spawn = (cmd, args, opts) => {
        calls.push([cmd, ...args]);
        if (cmd !== "git") return npmAnswer(opts, report([]));
        if (args[0] === "rev-parse") {
          const rev = revs[args[3].replace(/\^\{commit\}$/, "")];
          return rev ? { status: 0, stdout: `${rev}\n`, stderr: "" } : { status: 1, stdout: "", stderr: "" };
        }
        if (args[0] === "merge-base") {
          // git exits 128 for a name it cannot resolve: only the two resolved shas get an answer.
          if (args[1] !== head || args[2] !== origin) return { status: 128, stdout: "", stderr: `fatal: Not a valid object name ${args[2]}` };
          return mergeBase ? { status: 0, stdout: `${mergeBase}\n`, stderr: "" } : { status: 1, stdout: "", stderr: "" };
        }
        if (args[0] === "ls-tree") return { status: 0, stdout: tree[args.at(-1)] == null ? "" : `100644 blob x\t${args.at(-1)}\0`, stderr: "" };
        if (args[0] === "show") return { status: 0, stdout: tree[args[1].slice(args[1].indexOf(":") + 1)], stderr: "" };
        return { status: 128, stdout: "", stderr: `unexpected git ${args[0]}` };
      };
      const out = [];
      const code = await main(argv, { spawn, env: { PATH: "/bin" }, write: (t) => out.push(t), fetch: datesFetch() });
      return { code, text: out.join(""), calls };
    };
    const clone = { HEAD: head, [head]: head, [base]: base, "refs/remotes/origin/main": origin };
    const mergeBases = (calls) => calls.filter((c) => c[0] === "git" && c[1] === "merge-base");

    it("takes the merge-base of HEAD's sha with origin/main's sha, and fetches nothing", async () => {
      const r = await local([], { revs: clone, mergeBase: base });
      expect(r.code).toBe(0);
      expect(r.text).toContain(`npm-audit-gate: BASE=${base} (local merge-base of HEAD with origin/main, not fetched)`);
      expect(mergeBases(r.calls)).toEqual([["git", "merge-base", head, origin]]);
      expect(r.calls.some((c) => c[1] === "fetch" || c[1] === "ls-remote")).toBe(false);
    });

    it("exits 2 with the usage message, asking no merge-base, when the clone has no origin/main", async () => {
      const noOrigin = { ...clone };
      delete noOrigin["refs/remotes/origin/main"];
      const r = await local([], { revs: noOrigin, mergeBase: base });
      expect(r.code).toBe(2);
      expect(r.text).toBe("::error title=npm audit gate::no local origin/main to take a merge-base with; pass --base <rev> or --no-base\n");
      expect(mergeBases(r.calls)).toEqual([]);
      expect(r.calls.filter((c) => c[0] !== "git")).toEqual([]);
    });

    it("exits 2 when HEAD and origin/main have no merge-base, and when --head names no commit", async () => {
      const none = await local([], { revs: clone, mergeBase: null });
      expect(none.code).toBe(2);
      expect(none.text).toBe("::error title=npm audit gate::HEAD and the local origin/main have no merge-base in this clone; pass --base <rev> or --no-base\n");
      const nope = await local(["--head", "nope"], { revs: clone, mergeBase: base });
      expect(nope.code).toBe(2);
      expect(nope.text).toBe("::error title=npm audit gate::revision nope does not resolve to a commit\n");
      expect(mergeBases(nope.calls)).toEqual([]);
    });
  });
});

// ============================================================ run budget

/** The workflow that runs the gate, found from this file's own location. */
const WORKFLOW = join(dirname(fileURLToPath(import.meta.url)), "..", "..", ".github", "workflows", "frontend-npm-audit.yml");
/** Frontend CI: the path-filtered workflow that runs this file. */
const FRONTEND_CI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", ".github", "workflows", "frontend-ci.yml");

/** The `timeout-minutes` set directly under job `job` in a workflow's text: before the next job, or throws. */
function jobTimeoutMinutes(text, job) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => l.replace(/\s+#.*$/, "") === `  ${job}:`);
  if (start < 0) throw new Error(`no job ${job}`);
  for (const l of lines.slice(start + 1)) {
    if (/^\s*(#|$)/.test(l)) continue;
    if (/^ {0,2}\S/.test(l)) break;
    const m = /^ {4}timeout-minutes:\s*(\d+)\s*(#.*)?$/.exec(l);
    if (m) return Number(m[1]);
  }
  throw new Error(`job ${job} sets no timeout-minutes`);
}

/** What `fn` throws, or null. */
function thrown(fn) {
  try {
    fn();
  } catch (e) {
    return e;
  }
  return null;
}

describe("the run budget — the gate ends itself, red, before the job's timeout-minutes can cancel it", () => {
  it("is 20 minutes, at least 5 minutes under the job's timeout-minutes", () => {
    expect(RUN_BUDGET_MS).toBe(1200000);
    // The parser reads the named job's own key, not a neighbour's, and refuses a job that sets none.
    expect(jobTimeoutMinutes("jobs:\n  a:\n    timeout-minutes: 7\n  b:\n    # c\n    timeout-minutes: 9 # d\n", "b")).toBe(9);
    expect(() => jobTimeoutMinutes("jobs:\n  a:\n    runs-on: x\n  b:\n    timeout-minutes: 9\n", "a")).toThrow("job a sets no timeout-minutes");
    const minutes = jobTimeoutMinutes(readFileSync(WORKFLOW, "utf8"), "npm-audit-gate");
    // A kill at timeout-minutes concludes `cancelled`, which coord's main baseline does not read as red.
    expect(minutes * 60000).toBeGreaterThanOrEqual(RUN_BUDGET_MS + 5 * 60000);
  });

  // The workflow's timeout-minutes comment adds these bounds up (18.75 min of
  // audits at worst, about 5 min of date reads): a change to one changes the
  // sum it states, so the comment changes with it.
  it("bounds each child as the workflow's comment states: a git call at 3 min, an audit attempt at 180 s with a 15 s pause, a date read at 20 s with a 3 s pause, 6 at a time", async () => {
    expect(GIT_SPAWN_OPTIONS.timeout).toBe(180000);
    expect(auditSpawnOptions("/d", {}, "linux").timeout).toBe(180000);
    expect(AUDIT_RETRY_DELAY_MS).toBe(15000);
    expect(DATE_TIMEOUT_MS).toBe(20000);
    expect(DATE_RETRY_DELAY_MS).toBe(3000);
    let inFlight = 0;
    let most = 0;
    const read = await readAdvisoryDates(
      Array.from({ length: 13 }, (_, i) => `g${i}`),
      async (g) => {
        most = Math.max(most, ++inFlight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight--;
        return { created: g };
      },
    );
    expect(read.size).toBe(13);
    expect(most).toBe(6);
  });

  it("resolves BASE in at most seven git fetches and one `git ls-remote`, as the workflow's comment states: the two pushes that reach seven", () => {
    const prose = readFileSync(WORKFLOW, "utf8")
      .split(/\r?\n/)
      .map((l) => l.replace(/^\s*#\s?/, ""))
      .join(" ")
      .replace(/\s+/g, " ");
    expect(prose).toContain("resolving BASE makes at most seven fetches and one `git ls-remote`");
    const lsRemotes = (git) => git.calls.filter((x) => x[0] === "remoteTip").length;

    // 1. `before` is fetched on its retry and is not an ancestor of HEAD after deepening by 50, by 1000 and unshallowing;
    // then main's tip, which the now-full clone does not hold, is fetched whole.
    let failed = 0;
    const once = (shas) => shas.length === 1 && shas[0] === shaOf("x-2") && failed++ === 0;
    const g1 = shallowClone({ ...chain("m", 1300), ...chain("x", 3, "m-5"), ...chain("n", 2, "m-1299") }, { head: "m-1299", main: "n-1", failFetch: once });
    expect(resolveBase({ eventName: "push", ref: "refs/heads/main", before: shaOf("x-2") }, g1, () => {})).toEqual({
      base: shaOf("m-1298"),
      how: "HEAD^ (LAST RESORT)",
    });
    expect(g1.fetches()).toEqual([
      [[shaOf("m-1299")], { depth: 2, refetch: true }],
      [[shaOf("x-2")], { depth: 1 }],
      [[shaOf("x-2")], { depth: 1 }],
      [[shaOf("m-1299"), shaOf("x-2")], { deepen: 50 }],
      [[shaOf("m-1299"), shaOf("x-2")], { deepen: 1000 }],
      [[shaOf("m-1299"), shaOf("x-2")], { depth: "unshallow" }],
      [[shaOf("n-1")], { depth: 2 }],
    ]);
    expect(lsRemotes(g1)).toBe(1);

    // 2. `before` is gone (both fetches fail); main's tip is fetched at depth 2, and its merge-base with HEAD is found
    // only after deepening by 50, by 1000 and unshallowing.
    const gone = "e".repeat(40);
    const g2 = shallowClone({ ...chain("m", 1300), ...chain("d", 3, "m-100") }, { head: "d-2", main: "m-1299" });
    expect(resolveBase({ eventName: "push", ref: "refs/heads/main", before: gone }, g2, () => {})).toEqual({
      base: shaOf("m-100"),
      how: `merge-base of HEAD with origin/main ${shaOf("m-1299")}`,
    });
    expect(g2.fetches()).toEqual([
      [[shaOf("d-2")], { depth: 2, refetch: true }],
      [[gone], { depth: 1 }],
      [[gone], { depth: 1 }],
      [[shaOf("m-1299")], { depth: 2 }],
      [[shaOf("d-2"), shaOf("m-1299")], { deepen: 50 }],
      [[shaOf("d-2"), shaOf("m-1299")], { deepen: 1000 }],
      [[shaOf("d-2"), shaOf("m-1299")], { depth: "unshallow" }],
    ]);
    expect(lsRemotes(g2)).toBe(1);
  });

  it("makeDeadline: check() passes before the end and throws RunOutOfTime at and after it; cap() is a whole number of ms, at least 1 and at most the time left", () => {
    let t = 1000;
    const d = makeDeadline(() => t);
    expect(d.left()).toBe(RUN_BUDGET_MS);
    expect(thrown(() => d.check("git fetch"))).toBeNull();
    expect(d.cap(180000)).toBe(180000);
    t = 1000 + RUN_BUDGET_MS - 2500.5;
    expect(thrown(() => d.check("git fetch"))).toBeNull();
    // 2500.5 ms left: the cap is the whole milliseconds of it.
    expect(d.cap(180000)).toBe(2500);
    expect(d.cap(1000.9)).toBe(1000);
    t = 1000 + RUN_BUDGET_MS - 0.5;
    expect(thrown(() => d.check("git fetch"))).toBeNull();
    expect(d.cap(180000)).toBe(1);
    t = 1000 + RUN_BUDGET_MS;
    const atEnd = thrown(() => d.check("git fetch"));
    expect(atEnd).toBeInstanceOf(RunOutOfTime);
    expect(atEnd.message).toBe("the gate's 20-minute run budget ran out before git fetch; no verdict");
    // spent() is that error, made and not thrown.
    const made = d.spent("npm audit finished");
    expect(made).toBeInstanceOf(RunOutOfTime);
    expect(made.message).toBe("the gate's 20-minute run budget ran out before npm audit finished; no verdict");
    expect(d.cap(180000)).toBe(1);
    t += 60000;
    expect(thrown(() => d.check("npm audit"))).toBeInstanceOf(RunOutOfTime);
    let u = 0;
    const odd = makeDeadline(() => u, 1500);
    u = 1500;
    expect(thrown(() => odd.check("x")).message).toBe("the gate's 1500 ms run budget ran out before x; no verdict");
  });

  it("budgeted spawn: each child is killed at the smaller of its timeout and the time left, none starts once the budget is spent, and a kill after the end is RunOutOfTime", () => {
    let t = 0;
    const calls = [];
    let answer = { status: 0, stdout: "" };
    let during = () => {};
    const prims = budgeted(
      {
        spawn: (cmd, args, opts) => {
          calls.push({ cmd, args, opts });
          during();
          return answer;
        },
      },
      makeDeadline(() => t),
    );
    t = RUN_BUDGET_MS - 5000;
    expect(prims.spawn("git", ["fetch", "origin"], { timeout: 180000, killSignal: "SIGKILL" })).toBe(answer);
    expect(calls[0].opts).toEqual({ timeout: 5000, killSignal: "SIGKILL" });
    t = 0;
    prims.spawn("git", ["rev-parse"], { timeout: 180000 });
    prims.spawn("git", ["rev-parse"], {});
    expect(calls.slice(1).map((x) => x.opts.timeout)).toEqual([180000, RUN_BUDGET_MS]);
    // What spawnSync returns for a child it killed at its timeout (measured: error.code ETIMEDOUT, signal SIGKILL).
    const timedOut = () => ({ status: null, signal: "SIGKILL", error: Object.assign(new Error("spawnSync git ETIMEDOUT"), { code: "ETIMEDOUT" }) });
    // Killed at its own bound, inside the budget: the child comes back unchanged.
    answer = timedOut();
    expect(prims.spawn("git", ["fetch"], { timeout: 180000 })).toBe(answer);
    // Killed at the time left: the budget's kill, RunOutOfTime, even with the
    // clock a millisecond short of the end when the child comes back.
    t = RUN_BUDGET_MS - 5000;
    during = () => {
      t = RUN_BUDGET_MS - 1;
    };
    const cut = thrown(() => prims.spawn("git", ["fetch"], { timeout: 180000 }));
    expect(calls.at(-1).opts.timeout).toBe(5000);
    expect(cut).toBeInstanceOf(RunOutOfTime);
    expect(cut.message).toBe("the gate's 20-minute run budget ran out before git fetch finished; no verdict");
    // Cut short, but killed another way inside the budget (its output overflowed maxBuffer): unchanged.
    t = RUN_BUDGET_MS - 5000;
    during = () => {
      t = RUN_BUDGET_MS - 4000;
    };
    answer = { status: null, signal: "SIGKILL", error: Object.assign(new Error("spawnSync git ENOBUFS"), { code: "ENOBUFS" }) };
    expect(prims.spawn("git", ["fetch"], { timeout: 180000 })).toBe(answer);
    // Killed, at its own bound, after the budget ran out under it: RunOutOfTime.
    t = 0;
    answer = timedOut();
    during = () => {
      t = RUN_BUDGET_MS;
    };
    const late = thrown(() => prims.spawn("git", ["fetch"], { timeout: 180000 }));
    expect(late).toBeInstanceOf(RunOutOfTime);
    expect(late.message).toBe("the gate's 20-minute run budget ran out before git fetch finished; no verdict");
    // Spent: no child starts, and npm's Windows command string is named, never printed.
    const started = calls.length;
    expect(thrown(() => prims.spawn("git", ["merge-base", "a", "b"], {})).message).toBe("the gate's 20-minute run budget ran out before git merge-base; no verdict");
    const npm = thrown(() => prims.spawn(auditCommand("win32").command, [], { shell: true, timeout: 180000 }));
    expect(npm).toBeInstanceOf(RunOutOfTime);
    expect(npm.message).toBe("the gate's 20-minute run budget ran out before npm audit; no verdict");
    expect(calls).toHaveLength(started);
  });

  it("budgeted sleep and fetch: a pause is cut to the time left, and neither a pause nor a date read starts once the budget is spent", async () => {
    let t = 0;
    const slept = [];
    const fetched = [];
    const passThrough = { env: { PATH: "/bin" }, write: () => {}, readLocal: () => "", clock: () => t };
    const prims = budgeted(
      {
        ...passThrough,
        sleep: async (ms) => {
          slept.push(ms);
        },
        fetch: async (url) => {
          fetched.push(url);
          return { ok: true };
        },
      },
      makeDeadline(() => t),
    );
    for (const k of Object.keys(passThrough)) expect(prims[k]).toBe(passThrough[k]);
    t = RUN_BUDGET_MS - 3000;
    await prims.sleep(15000);
    await prims.sleep(1000);
    expect(slept).toEqual([3000, 1000]);
    await prims.fetch("https://api.github.com/advisories/x");
    expect(fetched).toHaveLength(1);
    t = RUN_BUDGET_MS;
    const pause = thrown(() => prims.sleep(15000));
    expect(pause).toBeInstanceOf(RunOutOfTime);
    expect(pause.message).toBe("the gate's 20-minute run budget ran out before a retry pause; no verdict");
    const read = thrown(() => prims.fetch("https://api.github.com/advisories/y"));
    expect(read).toBeInstanceOf(RunOutOfTime);
    expect(read.message).toBe("the gate's 20-minute run budget ran out before a GitHub advisory read; no verdict");
    expect(slept).toEqual([3000, 1000]);
    expect(fetched).toHaveLength(1);
  });

  it("runGate lets RunOutOfTime end the run as itself, from the waivers read, an audit, its retry pause or a date read, never as a verdict", async () => {
    const spent = new RunOutOfTime("the gate's 20-minute run budget ran out before git show; no verdict");
    const fail = () => {
      throw spent;
    };
    const waiversRead = unchanged(report([]));
    const readFile = waiversRead.deps.readFile;
    const fromWaivers = await runGate({ ...waiversRead.deps, readFile: (rev, path) => (path === WAIVERS_FILE ? fail() : readFile(rev, path)) }).catch((e) => e);
    expect(fromWaivers).toBe(spent);
    expect(await runGate({ ...unchanged(report([])).deps, audit: fail }).catch((e) => e)).toBe(spent);
    const retried = unchanged(() => ({ stdout: "not json" }));
    expect(await runGate({ ...retried.deps, pause: fail }).catch((e) => e)).toBe(spent);
    expect(retried.audited).toHaveLength(1);
    expect(await runGate({ ...unchanged(report([high("left-pad")])).deps, readDate: async () => fail() }).catch((e) => e)).toBe(spent);
    expect(exitForError(spent)).toBe(1);
  });

  it("main() returns 1, saying the budget ran out, when the budget runs out under a git child or the audit", async () => {
    /**
     * main() over a fake clock: `cost(cmd, args)` is what a child takes, in
     * ms, or "hang" (killed at the timeout it was given, which the clock
     * measures `skew` ms short).
     */
    const run = async (event, cost, skew = 0) => {
      let t = 0;
      const { spawn: answer } = fakeSpawn({ [MANIFEST_FILE]: PKG, [LOCK_FILE]: LOCK_A }, report([]));
      const spawn = (cmd, args, opts) => {
        const ms = cost(cmd, args);
        if (ms === "hang") {
          t += opts.timeout - skew;
          const error = Object.assign(new Error(`spawnSync ${cmd} ETIMEDOUT`), { code: "ETIMEDOUT" });
          return { status: null, signal: "SIGKILL", error, stdout: "", stderr: "" };
        }
        t += ms;
        if (cmd === "git" && args[1] === "--is-shallow-repository") return { status: 0, stdout: "true\n", stderr: "" };
        return answer(cmd, args, opts);
      };
      const env = { PATH: "/bin", GITHUB_ACTIONS: "true", GITHUB_REF: "refs/heads/main", ...event };
      const out = [];
      const code = await main([], { spawn, env, clock: () => t, sleep: async () => {}, write: (s) => out.push(s), fetch: datesFetch() });
      return { code, text: out.join("") };
    };
    const push = { GITHUB_EVENT_NAME: "push", PUSH_BEFORE: "b".repeat(40) };
    // HEAD's rev-parse takes all but a second of the budget, then the fetch hangs: the budget's cap kills it.
    const slowThenHang = (hangs) => (cmd, args) => (hangs(cmd, args) ? "hang" : cmd === "git" && args[0] === "rev-parse" && args[1] === "--verify" ? RUN_BUDGET_MS - 1000 : 0);
    const fetchHang = await run(push, slowThenHang((cmd, args) => cmd === "git" && args[0] === "fetch"));
    expect(fetchHang.code).toBe(1);
    expect(fetchHang.text).toContain("::error title=npm audit gate::the gate's 20-minute run budget ran out before git fetch finished; no verdict");
    // The same kill with the clock a millisecond short of the end when the fetch comes back: still the budget's.
    const skewed = await run(push, slowThenHang((cmd, args) => cmd === "git" && args[0] === "fetch"), 1);
    expect(skewed.code).toBe(1);
    expect(skewed.text).toContain("::error title=npm audit gate::the gate's 20-minute run budget ran out before git fetch finished; no verdict");
    const auditHang = await run({ GITHUB_EVENT_NAME: "schedule" }, slowThenHang((cmd) => cmd !== "git"));
    expect(auditHang.code).toBe(1);
    expect(auditHang.text).toContain("::error title=npm audit gate::the gate's 20-minute run budget ran out before npm audit finished; no verdict");
    // A fetch killed at its own 3-minute bound, well inside the budget, ends the run on git's own failure instead.
    const ownBound = await run(push, (cmd, args) => (cmd === "git" && args[0] === "fetch" ? "hang" : 0));
    expect(ownBound.code).toBe(1);
    expect(ownBound.text).toContain("git fetch failed: spawnSync git ETIMEDOUT");
    expect(ownBound.text).not.toContain("run budget");
  });
});

// ======================================================= the audit child

describe("the audit child — what npm sees", () => {
  it("runs npm audit over the lock only, every scope, against the public registry", () => {
    // Literals: plan Phase 2 Change 1 names `npm audit --package-lock-only
    // --json --registry=https://registry.npmjs.org/` over every scope, which
    // the three --include flags give. --offline=false and --prefix=. outrank
    // npm's builtin config and its walk up to a workspace root. Built from
    // AUDIT_REGISTRY or AUDIT_ARGS, the expected values would move with them
    // and pin nothing.
    expect(AUDIT_REGISTRY).toBe("https://registry.npmjs.org/");
    expect(AUDIT_ARGS).toEqual(["audit", "--package-lock-only", "--json", "--offline=false", "--prefix=.", "--include=dev", "--include=optional", "--include=peer", "--registry=https://registry.npmjs.org/"]);
    expect(auditCommand("linux")).toEqual({
      command: "npm",
      args: ["audit", "--package-lock-only", "--json", "--offline=false", "--prefix=.", "--include=dev", "--include=optional", "--include=peer", "--registry=https://registry.npmjs.org/"],
      shell: false,
    });
    expect(auditCommand("win32")).toEqual({
      command: "npm audit --package-lock-only --json --offline=false --prefix=. --include=dev --include=optional --include=peer --registry=https://registry.npmjs.org/",
      args: [],
      shell: true,
    });
    expect(auditSpawnOptions("/d", {}, "linux").shell).toBe(false);
  });

  it("strips npm_config_* in any case, NODE_ENV, NODE_OPTIONS and GITHUB_TOKEN, keeps the proxy and CA variables, and points the two rc files at distinct empty files", () => {
    const env = auditEnv({ PATH: "/bin", Npm_Config_Registry: "https://evil.example/", npm_config_omit: "dev", NODE_ENV: "production", node_options: "--require ./x.cjs", GITHUB_TOKEN: "t", HTTPS_PROXY: "http://proxy:3128", NODE_EXTRA_CA_CERTS: "/ca.pem" }, "/scratch");
    expect(env.PATH).toBe("/bin");
    expect(env.node_options).toBeUndefined();
    expect(env.HTTPS_PROXY).toBe("http://proxy:3128");
    expect(env.NODE_EXTRA_CA_CERTS).toBe("/ca.pem");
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
    // Exit 128 (outside a repository, say) is git's error, not "no such revision".
    expect(() => gitResolveRev("HEAD", () => ({ status: 128, stdout: "", stderr: "fatal: not a git repository" }))).toThrow(
      "git rev-parse HEAD failed: exit 128: fatal: not a git repository",
    );
  });

  it("makeRealGit reads only its commands' answers, exit 0 or the status each answers no with, and throws on any other, naming the command", () => {
    const [a, b] = ["1", "2"].map((x) => x.repeat(40));
    /** makeRealGit over a spawn that gives every git command the answer `r`. */
    const over = (r) => makeRealGit(() => r);
    const ok = (stdout) => ({ status: 0, stdout, stderr: "" });
    const exit = (status) => ({ status, stdout: "", stderr: "fatal: x" });
    // git merge-base: 0 prints the merge-base, 1 there is none.
    expect(over(ok(`${b}\n`)).mergeBase(a, b)).toBe(b);
    expect(over(exit(1)).mergeBase(a, b)).toBeNull();
    for (const s of [128, 2]) expect(() => over(exit(s)).mergeBase(a, b)).toThrow(`git merge-base failed: exit ${s}: fatal: x`);
    // git merge-base --is-ancestor: 0 yes, 1 no.
    expect(over(ok("")).isAncestor(a, b)).toBe(true);
    expect(over(exit(1)).isAncestor(a, b)).toBe(false);
    for (const s of [128, 2]) expect(() => over(exit(s)).isAncestor(a, b)).toThrow(`git merge-base --is-ancestor failed: exit ${s}: fatal: x`);
    // git rev-parse --verify --quiet: 0 prints the commit, 1 there is no such commit.
    expect(over(ok(`${a}\n`)).revParse("HEAD")).toBe(a);
    expect(over(exit(1)).revParse("HEAD")).toBeNull();
    for (const s of [128, 2]) expect(() => over(exit(s)).revParse("HEAD")).toThrow(`git rev-parse HEAD failed: exit ${s}: fatal: x`);
    // git ls-remote --exit-code: 0 lists the ref, 2 origin has no such ref.
    expect(over(ok(`${a}\trefs/heads/main\n`)).remoteTip("refs/heads/main")).toBe(a);
    expect(over(exit(2)).remoteTip("refs/heads/main")).toBeNull();
    for (const s of [128, 1]) expect(() => over(exit(s)).remoteTip("refs/heads/main")).toThrow(`git ls-remote failed: exit ${s}: fatal: x`);
    // git rev-parse --is-shallow-repository: exit 0 printing exactly true or false.
    expect(over(ok("true\n")).isShallow()).toBe(true);
    expect(over(ok("false\n")).isShallow()).toBe(false);
    expect(over(ok("false\r\n")).isShallow()).toBe(false);
    expect(() => over(ok("")).isShallow()).toThrow('git rev-parse --is-shallow-repository printed "", not true or false');
    expect(() => over(ok("yes\n")).isShallow()).toThrow('git rev-parse --is-shallow-repository printed "yes", not true or false');
    expect(() => over(exit(128)).isShallow()).toThrow("git rev-parse --is-shallow-repository failed: exit 128: fatal: x");
  });

  /**
   * A spawn stand-in for makeRealGit: `held` shas answer `rev-parse --verify
   * --quiet <sha>^{commit}` as git does (0 printing the sha; 1 and no output
   * for a commit not held), and the clone is shallow or not.
   */
  const gitSpawn = ({ held = [], shallow = true } = {}) => {
    const calls = [];
    const spawn = (cmd, args) => {
      calls.push(args);
      if (args[0] === "rev-parse" && args[1] === "--verify") {
        const sha = held.find((s) => args[3] === `${s}^{commit}`);
        return sha ? { status: 0, stdout: `${sha}\n`, stderr: "" } : { status: 1, stdout: "", stderr: "" };
      }
      if (args[1] === "--is-shallow-repository") return { status: 0, stdout: `${shallow}\n` };
      return { status: 0, stdout: "" };
    };
    return { spawn, calls, fetches: () => calls.filter((a) => a[0] === "fetch") };
  };

  it("never re-fetches a commit it already holds with a depth, and adds depth flags only to a shallow clone", () => {
    const held = "5".repeat(40);
    const missing = "6".repeat(40);
    const full = gitSpawn({ held: [held], shallow: false });
    expect(makeRealGit(full.spawn).fetch([held], { depth: 1 })).toBe(true);
    expect(full.calls.some((a) => a[0] === "fetch")).toBe(false);
    expect(makeRealGit(full.spawn).fetch([held, missing], { depth: 2 })).toBe(true);
    expect(full.fetches()).toEqual([["fetch", "--no-tags", "--quiet", "origin", missing]]);
    const shallow = gitSpawn({ held: [held] });
    makeRealGit(shallow.spawn).fetch([held, missing], { depth: 2 });
    // `refetch` names a held commit on purpose: HEAD, to deepen it from depth 1 to 2.
    makeRealGit(shallow.spawn).fetch([held], { depth: 2, refetch: true });
    expect(shallow.fetches()).toEqual([
      ["fetch", "--no-tags", "--quiet", "--depth=2", "origin", missing],
      ["fetch", "--no-tags", "--quiet", "--depth=2", "origin", held],
    ]);
  });

  it("reads which shas are held with `git rev-parse --verify --quiet`, and a git that fails there throws instead of fetching", () => {
    const sha = "5".repeat(40);
    for (const [r, message] of [
      [{ status: 128, stdout: "", stderr: "fatal: x" }, `git rev-parse ${sha} failed: exit 128: fatal: x`],
      [{ status: null, signal: "SIGKILL", stdout: "", stderr: "" }, "git rev-parse failed: killed by SIGKILL"],
    ]) {
      const calls = [];
      const git = makeRealGit((cmd, args) => {
        calls.push(args);
        return r;
      });
      expect(() => git.fetch([sha], { depth: 2 })).toThrow(message);
      // The held read is the only command run: no fetch follows a read that failed.
      expect(calls).toEqual([["rev-parse", "--verify", "--quiet", `${sha}^{commit}`]]);
    }
  });

  it("deepens with --deepen, naming every tip it is given whether held or not, and only on a shallow clone", () => {
    const held = "5".repeat(40);
    const missing = "6".repeat(40);
    const fetchArgs = (shallow) => {
      const g = gitSpawn({ held: [held], shallow });
      expect(makeRealGit(g.spawn).fetch([held, missing], { deepen: 50 })).toBe(true);
      return g.fetches();
    };
    expect(fetchArgs(true)).toEqual([["fetch", "--no-tags", "--quiet", "--deepen=50", "origin", held, missing]]);
    expect(fetchArgs(false)).toEqual([]);
  });

  it("fetches commits by full sha only: a refspec, a ref, a short or uppercase sha, an option or no commit at all throws before git runs", () => {
    for (const bad of ["+refs/heads/main:refs/remotes/origin/main", "refs/heads/main", "5".repeat(39), "A".repeat(40), `--upload-pack=x${"0".repeat(25)}`]) {
      for (const opts of [{ depth: 2 }, { deepen: 50 }, { depth: "unshallow" }, { depth: 2, refetch: true }]) {
        const g = gitSpawn();
        expect(() => makeRealGit(g.spawn).fetch(["5".repeat(40), bad], opts)).toThrow(/is not a full commit sha; the gate fetches commits by sha only/);
        expect(g.calls).toEqual([]);
      }
    }
    const g = gitSpawn();
    expect(() => makeRealGit(g.spawn).fetch([], { depth: 2 })).toThrow("git fetch: no commit to fetch");
    expect(g.calls).toEqual([]);
  });

  it("reads a remote ref's sha with `git ls-remote --exit-code` from the line naming exactly that ref", () => {
    const tip = "7".repeat(40);
    const decoy = "8".repeat(40);
    const answer = (r) => {
      const calls = [];
      const git = makeRealGit((cmd, args, opts) => {
        calls.push({ args, stdio: opts.stdio });
        return r;
      });
      return { tip: git.remoteTip("refs/heads/main"), calls };
    };
    // ls-remote matches the tail of every ref: an exact line is taken wherever it is listed.
    const both = answer({ status: 0, stdout: `${decoy}\trefs/x/refs/heads/main\n${tip}\trefs/heads/main\n` });
    expect(both.tip).toBe(tip);
    expect(both.calls).toEqual([{ args: ["ls-remote", "--exit-code", "origin", "refs/heads/main"], stdio: ["ignore", "pipe", "pipe"] }]);
    expect(answer({ status: 0, stdout: `${decoy}\trefs/x/refs/heads/main\n` }).tip).toBeNull();
    // Exit 2: origin has no such ref, an answer. 128: git could not ask, which is no answer.
    expect(answer({ status: 2, stdout: "" }).tip).toBeNull();
    // Its stderr is captured, not inherited, so a failure quotes git's own words; with none, its status stands alone.
    expect(thrownBy(() => answer({ status: 128, stdout: "", stderr: "fatal: unable to access origin\n" })).message).toBe(
      "git ls-remote failed: exit 128: fatal: unable to access origin",
    );
    expect(() => answer({ status: 128, stdout: "", stderr: null })).toThrow(/^git ls-remote failed: exit 128$/);
    expect(() => answer({ status: null, signal: "SIGKILL", stdout: "" })).toThrow(/git ls-remote failed: killed by SIGKILL/);
    expect(() => answer({ status: 0, stdout: "abc123\trefs/heads/main\n" })).toThrow("git ls-remote: origin's refs/heads/main is abc123, not a full commit sha");
  });

  it("relays what git fetch prints to the log, one line each behind a prefix, and inherits none of the job's stdio", () => {
    const logs = [];
    const stdios = [];
    const git = makeRealGit(
      (cmd, args, opts) => {
        if (args[0] === "rev-parse" && args[1] === "--verify") return { status: 1, stdout: "", stderr: "" };
        if (args[1] === "--is-shallow-repository") return { status: 0, stdout: "true\n", stderr: "" };
        stdios.push(opts.stdio);
        return { status: 128, stdout: "from stdout\n", stderr: "fatal: remote error: not our ref\n::error::forged\r\n\n`tick`\u0007 ##[error]x\n" };
      },
      (l) => logs.push(l),
    );
    expect(git.fetch(["5".repeat(40)], { depth: 1 })).toBe(false);
    expect(stdios).toEqual([["ignore", "pipe", "pipe"]]);
    // No line of git's starts a line: each is behind the prefix, its backticks and control characters made `?`.
    expect(logs).toEqual([
      "npm-audit-gate: git fetch said: from stdout",
      "npm-audit-gate: git fetch said: fatal: remote error: not our ref",
      "npm-audit-gate: git fetch said: ::error::forged",
      "npm-audit-gate: git fetch said: ?tick?? ##[error]x",
    ]);
    // A fetch that succeeds and prints nothing logs nothing.
    const quiet = [];
    const ok = makeRealGit(
      (cmd, args) => (args[1] === "--is-shallow-repository" ? { status: 0, stdout: "true\n", stderr: "" } : args[1] === "--verify" ? { status: 1, stdout: "", stderr: "" } : { status: 0, stdout: "", stderr: "" }),
      (l) => quiet.push(l),
    );
    expect(ok.fetch(["5".repeat(40)], { depth: 1 })).toBe(true);
    expect(quiet).toEqual([]);
  });
});

describe("the script file — what a CRLF copy loads", () => {
  it("starts with no hashbang: in a CRLF copy, vite hoists the imports above one, which does not parse", () => {
    // Measured, vite 7.3.5 under vitest 4.1.8: the SSR transform of a CRLF copy put
    // `#!/usr/bin/env node` below the hoisted imports, and this file could not load.
    // .gitattributes checks the script out LF, but a script or an editor can write it
    // CRLF. It is run as `node scripts/ci-npm-audit-gate.mjs` (mode 100644), so it needs none.
    const text = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "ci-npm-audit-gate.mjs"), "utf8");
    expect(text.startsWith("#!")).toBe(false);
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

  /** What realpathSync throws for a path naming no file. */
  const enoent = (p) => Object.assign(new Error(`ENOENT: no such file or directory, realpath '${p}'`), { code: "ENOENT" });

  it("reads an argv[1] that names no file as not this module, so importing the module never throws on it", () => {
    const gone = join(dirname(self), "gone.mjs");
    const real = (p) => {
      if (p === gone) throw enoent(p);
      return p;
    };
    expect(isEntryPath(gone, selfUrl, real)).toBe(false);
    // The real realpathSync, on an argv[1] naming a file that does not exist.
    const missing = join(dirname(self), "no-such-entry-file-for-this-test.mjs");
    expect(existsSync(missing)).toBe(false);
    expect(isEntryPath(missing, selfUrl)).toBe(false);
  });

  it("throws when this module's own path does not resolve, rather than answer false and skip main() with exit 0", () => {
    const linked = join(dirname(self), "linked.mjs");
    const real = (p) => {
      if (p === linked) return self;
      throw enoent(p);
    };
    expect(() => isEntryPath(linked, selfUrl, real)).toThrow("ENOENT");
  });
});

// ================================================= the script as CI runs it

/**
 * The environment the spawned run gives git and the gate: `base` without any
 * GIT_* variable, in any case (a git hook running this suite exports GIT_DIR
 * and GIT_INDEX_FILE, which would point the fixture's git at the hook's own
 * repository), plus the fixture's isolation: no hooks, no signing, a fixed
 * identity, no system or global config, and `main` as the first branch.
 */
function isolatedGitEnv(base, { hooksPath, globalConfig }) {
  const env = Object.fromEntries(Object.entries(base).filter(([k]) => !/^GIT_/i.test(k)));
  const config = [
    ["core.hooksPath", hooksPath],
    ["commit.gpgsign", "false"],
    ["tag.gpgsign", "false"],
    ["init.defaultBranch", "main"],
  ];
  Object.assign(env, {
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: globalConfig,
    GIT_AUTHOR_NAME: "fixture",
    GIT_AUTHOR_EMAIL: "fixture@example.invalid",
    GIT_COMMITTER_NAME: "fixture",
    GIT_COMMITTER_EMAIL: "fixture@example.invalid",
    GIT_CONFIG_COUNT: String(config.length),
  });
  config.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = key;
    env[`GIT_CONFIG_VALUE_${i}`] = value;
  });
  return env;
}

describe("the workflow — what its step hands the gate", () => {
  it("passes the PR head sha, against which a PR's merge commit is read", () => {
    expect(readFileSync(WORKFLOW, "utf8").split(/\r?\n/)).toContain("          PR_HEAD_SHA: ${{ github.event.pull_request.head.sha }}");
  });

  // resolveBase reads the event, the ref and these shas, and refuses every
  // event but these three before any git call (exit 2): a trigger added here,
  // a push filter widened or an env line dropped would fail every run of that
  // event, and nothing else checks the file before such a run does.
  it("runs on pull_request, a push to main and schedule only, with no paths filter, and passes the shas BASE is read from", () => {
    const text = readFileSync(WORKFLOW, "utf8");
    const on = parseYaml(text)?.on ?? {};
    expect(Object.keys(on).sort()).toEqual(["pull_request", "push", "schedule"]);
    expect(on.pull_request).toBeNull();
    expect(on.push).toEqual({ branches: ["main"] });
    expect(on.schedule).toHaveLength(1);
    const lines = text.split(/\r?\n/);
    expect(lines).toContain("          PR_BASE_SHA: ${{ github.event.pull_request.base.sha }}");
    expect(lines).toContain("          PUSH_BEFORE: ${{ github.event.before }}");
  });

  // The job's status is the gate's exit status only while its one run step is
  // the gate and nothing else: a `|| true`, a `continue-on-error` on the step
  // or the job, an `if:` that never matches, a `shell:` or a NODE_OPTIONS in
  // its env would each pass a run the gate fails, with every other test here
  // still green. qontinui-runner pins its pnpm gate's step the same way.
  it("runs the gate as the job's one run step, exactly that command, with nothing that can drop or change its exit status", () => {
    const job = parseYaml(readFileSync(WORKFLOW, "utf8"))?.jobs?.["npm-audit-gate"] ?? {};
    expect(Object.keys(job).sort()).toEqual(["name", "runs-on", "steps", "timeout-minutes"]);
    const runs = (job.steps ?? []).filter((step) => "run" in step);
    expect(runs).toHaveLength(1);
    const [gate] = runs;
    expect(Object.keys(gate).sort()).toEqual(["env", "name", "run", "working-directory"]);
    expect(gate.run).toBe("node scripts/ci-npm-audit-gate.mjs");
    expect(gate["working-directory"]).toBe("frontend");
    expect(Object.keys(gate.env).sort()).toEqual(["GITHUB_TOKEN", "PR_BASE_SHA", "PR_HEAD_SHA", "PUSH_BEFORE"]);
    for (const step of job.steps) {
      expect(step["continue-on-error"], `step ${step.name ?? step.uses} has continue-on-error`).toBeUndefined();
      expect(step.if, `step ${step.name ?? step.uses} has an if:`).toBeUndefined();
    }
  });

  // Frontend CI runs this file, and it is path-filtered. Without the audit
  // workflow in both filters, a PR that edits only that workflow runs none of
  // the tests here that read it (its triggers, its env, its run step, its timeout-minutes),
  // and the break first fails a later, unrelated frontend PR.
  it("is in both of Frontend CI's path filters, so a change to it alone runs these tests", () => {
    const ci = parseYaml(readFileSync(FRONTEND_CI, "utf8"));
    for (const trigger of ["pull_request", "push"]) {
      const paths = ci?.on?.[trigger]?.paths;
      expect(Array.isArray(paths), `frontend-ci.yml has no on.${trigger}.paths list`).toBe(true);
      expect(paths, `frontend-ci.yml on.${trigger}.paths does not list the audit workflow`).toContain(".github/workflows/frontend-npm-audit.yml");
    }
  });
});

describe("the script as the workflow runs it — `node scripts/ci-npm-audit-gate.mjs` in an Actions schedule run", () => {
  it("runs git with no GIT_* variable from the caller, so a hook's GIT_DIR or GIT_INDEX_FILE cannot redirect it", () => {
    const env = isolatedGitEnv(
      { PATH: "/bin", GIT_DIR: "/elsewhere/.git", GIT_INDEX_FILE: "/elsewhere/index", Git_Work_Tree: "/elsewhere", GITHUB_REF: "refs/heads/main" },
      { hooksPath: "/no-hooks", globalConfig: "/empty" },
    );
    expect(env.GIT_DIR).toBeUndefined();
    expect(env.GIT_INDEX_FILE).toBeUndefined();
    expect(env.Git_Work_Tree).toBeUndefined();
    expect(env.PATH).toBe("/bin");
    expect(env.GITHUB_REF).toBe("refs/heads/main");
    expect(env).toMatchObject({ GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/empty", GIT_CONFIG_COUNT: "4", GIT_CONFIG_KEY_0: "core.hooksPath", GIT_CONFIG_VALUE_0: "/no-hooks" });
  });

  // The one test that starts the gate the way the workflow does: a child
  // `node scripts/ci-npm-audit-gate.mjs`, run from frontend/, so the module's
  // own entry check, main()'s argv, the real git reads and the exit status are
  // all the production ones. The script is a copy committed at the fixture's
  // own frontend/scripts/, as the workflow's checkout holds it, so the run also
  // shows it needs nothing but the shared core, copied to its own place. Its I/O stays local: a throwaway git
  // repository holds the judged tree, and a stand-in `npm` first on PATH prints
  // a canned report. The report's one advisory is moderate, so no date is read
  // and api.github.com is never asked.
  it(
    "judges the committed tree at HEAD, fails the absolute arm on an invalid waiver with exit 4, and writes the step summary",
    () => {
      const script = join(dirname(fileURLToPath(import.meta.url)), "ci-npm-audit-gate.mjs");
      const root = mkdtempSync(join(tmpdir(), "npm-audit-gate-run-"));
      try {
        const repo = join(root, "repo");
        const bin = join(root, "bin");
        const hooks = join(root, "no-hooks");
        mkdirSync(join(repo, "frontend", "scripts"), { recursive: true });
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
        // Invalid, by its one defect: `expires` is no date. An invalid waiver fires the absolute arm on its own.
        const invalid = { ghsa: G.a, package: "left-pad", scope: "dev", reason: "fixture", expires: "never", plan: "2026-12-07-fixture-plan", phase: 1 };
        writeFileSync(join(repo, WAIVERS_FILE), JSON.stringify([invalid]));
        writeFileSync(join(repo, "frontend", "scripts", "ci-npm-audit-gate.mjs"), readFileSync(script));
        mkdirSync(join(repo, "scripts", "ci"), { recursive: true });
        writeFileSync(join(repo, "scripts", "ci", "audit-gate-core.mjs"), readFileSync(join(dirname(script), "..", "..", "scripts", "ci", "audit-gate-core.mjs")));
        const globalConfig = join(root, "empty-gitconfig");
        writeFileSync(globalConfig, "");

        // ONE environment for the fixture's git and for the gate: the caller's,
        // minus GITHUB_TOKEN and every GIT_* variable, plus the fixture's own.
        const env = isolatedGitEnv(
          Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== "GITHUB_TOKEN")),
          { hooksPath: hooks, globalConfig },
        );
        // One PATH key: Windows spells it Path, and a second spelling would leave the child's choice open.
        const pathKey = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
        env[pathKey] = `${bin}${delimiter}${env[pathKey] ?? ""}`;
        const summary = join(root, "step-summary.md");
        Object.assign(env, { GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "schedule", GITHUB_REF: "refs/heads/main", GITHUB_STEP_SUMMARY: summary });

        const git = (...args) => {
          const r = spawnSync("git", args, { cwd: repo, env, encoding: "utf8", timeout: 30_000 });
          if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${r.error?.message ?? r.stderr}`);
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

        const r = spawnSync(process.execPath, ["scripts/ci-npm-audit-gate.mjs"], { cwd: join(repo, "frontend"), env, encoding: "utf8", timeout: 60_000 });
        const out = String(r.stdout ?? "");
        // `::` defused, so a failure message cannot become an annotation in the CI log.
        const shown = `${out}\n${r.stderr ?? ""}`.replaceAll("::", ": :").slice(0, 4000);
        // A literal: the script's header documents exit 4 for the absolute arm.
        expect(r.status, shown).toBe(4);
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
