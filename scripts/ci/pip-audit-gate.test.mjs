/**
 * Tests for pip-audit-gate.mjs: `node --test scripts/ci/*.test.mjs`, which the
 * gate's own job runs. Every git read, audit and network read is injected; the
 * locks are read by the real poetry_lock_pins.py, so `python` (3.11 or later)
 * must be on PATH. The rules the npm gate shares are also covered, in more
 * detail, by frontend/scripts/ci-npm-audit-gate.test.mjs.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { NPM_GATE } from "./audit-gate-core.mjs";
import { AUDIT_ATTEMPTS, BACKEND_LOCK, CONTROL, LIST_MAX, PIP_GATE, ROOT_LOCK, auditLists, main } from "./pip-audit-gate.mjs";

const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);
const NOW = "2026-12-26T12:00:00Z";
const OLD = "2026-10-01T00:00:00Z";
const RECENT = "2026-12-24T00:00:00Z";
const HIGH = "GHSA-2222-3333-4444";
const OTHER = "GHSA-5555-6666-7777";
const PLAN = "2026-12-18-a-plan";

const lock = (...packages) => packages.map(([name, version, groups = ["main"]]) => `[[package]]\nname = "${name}"\nversion = "${version}"\ngroups = ${JSON.stringify(groups)}\n`).join("\n");
const waiver = (over = {}) => ({ id: HIGH, package: "pillow", scope: "prod", reason: "not reached", expires: "2027-01-20", plan: PLAN, phase: 4, ...over });
const advisory = (id, severity = "high", published = OLD) => ({ ghsa_id: id, severity, summary: `about ${id}`, published_at: published, github_reviewed_at: published, updated_at: published });
const CONTROL_VULN = { id: "PYSEC-2019-217", aliases: ["CVE-2019-10906", CONTROL.ghsa], fix_versions: ["2.10.1"] };

/**
 * Run the gate's CLI over a fake repository and fake services.
 *   head, base   { path: text } at each revision; `base` null is a schedule run
 *   vulns        { "name==version": pip-audit vuln[] }
 *   github       { GHSA: advisory body }, all in GitHub's list; `down` is a
 *                service that refuses. unlisted: those read one by one only, a
 *                list being the answers to successive reads
 *   osv          { id: OSV body }
 *   audit        replaces pip-audit's answer: (pins, report) => spawn result
 *   event        the GITHUB_EVENT_NAME, in Actions
 */
async function run({ head = {}, base = null, waivers = [], vulns = {}, github = {}, unlisted = {}, osv = {}, audit, event, now = NOW }) {
  const out = [];
  const asked = [];
  const urls = [];
  const commands = [];
  const files = { [HEAD]: { [PIP_GATE.waiversFile]: JSON.stringify(waivers), ...head }, [BASE]: base ?? {} };
  const known = { [CONTROL.pin]: [CONTROL_VULN], ...vulns };
  const answer = (stdout, status = 0) => ({ status, stdout, stderr: "", signal: null });
  const deps = {
    clock: () => 0,
    env: event ? { GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: event, GITHUB_REF: "refs/heads/main" } : { GITHUB_TOKEN: "secret-token", PIP_AUDIT_FORMAT: "columns" },
    write: (t) => out.push(t),
    sleep: async () => {},
    async fetch(url) {
      urls.push(url);
      const json = (body, status = 200) => ({ ok: status === 200, status, headers: { get: () => null }, json: async () => body, text: async () => "" });
      if (url.startsWith("https://api.github.com/advisories?")) return github === "down" ? json({}, 503) : json(Object.values(github));
      const id = url.split("/").at(-1);
      const held = url.startsWith("https://api.osv.dev/") ? osv[id] : unlisted[id];
      const body = Array.isArray(held) ? held.shift() : held;
      if (body === "down") return json({}, 503);
      if (body === "cut") throw new Error("connection reset");
      return body ? json(body) : json({}, 404);
    },
    spawn(cmd, args, opts) {
      if (cmd === "git") {
        if (args[0] === "rev-parse") return answer(`${args.at(-1).startsWith("base") ? BASE : HEAD}\n`);
        if (args[0] === "ls-tree") return answer(files[args[3]][args.at(-1)] === undefined ? "" : "present");
        if (args[0] === "show") return answer(files[args[1].slice(0, 40)][args[1].slice(41)]);
        throw new Error(`unexpected git ${args.join(" ")}`);
      }
      assert.equal(cmd, "python");
      if (args.at(-1).endsWith("poetry_lock_pins.py")) return PASSTHROUGH(cmd, args, opts);
      for (const name of ["GITHUB_TOKEN", "PIP_AUDIT_FORMAT"]) assert.equal(opts.env[name], undefined);
      const pins = readFileSync(args[args.indexOf("-r") + 1], "utf8").trim().split("\n");
      asked.push(pins);
      commands.push(args);
      const report = {
        dependencies: pins.map((pin) => {
          const [name, version] = pin.split("==");
          return { name, version, vulns: known[pin] ?? [] };
        }),
        fixes: [],
      };
      return audit ? audit(pins, report) : answer(JSON.stringify(report), 1);
    },
  };
  const argv = event ? [] : ["--now", now, ...(base === null ? ["--no-base"] : ["--base", "base"])];
  const code = await main(argv, deps);
  return { code, out: out.join(""), asked, urls, commands };
}
const { spawnSync: PASSTHROUGH } = await import("node:child_process");

const PILLOW = { head: { [BACKEND_LOCK]: lock(["Pillow", "12.0.0"]) }, vulns: { "pillow==12.0.0": [{ id: "PYSEC-2026-1", aliases: ["CVE-2026-1", HIGH], fix_versions: ["13.0.0"] }] }, github: { [HIGH]: advisory(HIGH) } };

describe("the absolute arm", () => {
  it("fails on a high advisory past its grace that no waiver owns, and names it", async () => {
    const r = await run(PILLOW);
    assert.equal(r.code, 4);
    assert.match(r.out, new RegExp(`high +${HIGH}  pillow  past grace, no waiver  published 2026-10-01 .*scope prod  vulnerable 12\\.0\\.0 \\(fixed in 13\\.0\\.0\\)  at backend/poetry\\.lock pillow 12\\.0\\.0`));
  });

  it("passes when a valid waiver owns it, though the lock spells the package `Pillow`", async () => {
    const r = await run({ ...PILLOW, waivers: [waiver()] });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /waived until 2027-01-20 \(25d left\), owner 2026-12-18-a-plan phase 4/);
  });

  for (const [name, over, why] of [
    ["expired", { expires: "2026-12-25" }, "waiver expired"],
    ["running more than 30 days", { expires: "2027-01-26" }, "a waiver may run at most 30 days"],
    ["naming no plan", { plan: undefined }, "`plan` must be the stem"],
    ["naming another package", { package: "aiohttp" }, "past grace, no waiver"],
    ["whose package is not in its PEP 503 form", { package: "Pillow" }, "PEP 503 name"],
    ["whose id is no advisory id", { id: "pillow" }, "`id` must be a GHSA id"],
    ["whose id is a misspelled GHSA", { id: "GHSA-1111-aaaa" }, "`id` must be a GHSA id"],
  ]) {
    it(`fails on a waiver ${name}`, async () => {
      const r = await run({ ...PILLOW, waivers: [waiver(over)] });
      assert.equal(r.code, 4);
      assert.ok(r.out.includes(why), r.out);
    });
  }

  it("warns about an advisory inside its grace, and passes", async () => {
    const r = await run({ ...PILLOW, github: { [HIGH]: advisory(HIGH, "critical", RECENT) } });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /::warning title=pip audit gate::critical GHSA-2222-3333-4444 in pillow fails this gate in 5 day\(s\)/);
  });

  it("does not judge a medium advisory", async () => {
    const r = await run({ ...PILLOW, github: { [HIGH]: advisory(HIGH, "medium") } });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /0 high\/critical judged, 1 moderate\/low\/info not judged/);
  });

  it("judges a severity GitHub does not rate, and an advisory GitHub does not have, as past its grace", async () => {
    const unrated = await run({ ...PILLOW, github: { [HIGH]: advisory(HIGH, null) } });
    assert.equal(unrated.code, 4);
    const absent = await run({ ...PILLOW, github: {} });
    assert.equal(absent.code, 4);
    assert.match(absent.out, /past grace, no waiver  date unreadable/);
    assert.match(absent.out, /GHSA-2222-3333-4444: HTTP 404\).*it is judged because neither service rates it/);
    assert.equal((await run({ ...PILLOW, github: {}, waivers: [waiver()] })).code, 0);
  });

  it("reads an advisory the list leaves out on its own, and takes its severity from there", async () => {
    for (const [severity, code] of [["high", 4], ["low", 0]]) {
      const r = await run({ ...PILLOW, github: {}, unlisted: { [HIGH]: advisory(HIGH, severity) } });
      assert.equal(r.code, code, r.out);
      assert.equal(r.urls.length, 2);
      assert.equal(r.urls[1], `https://api.github.com/advisories/${HIGH}`);
    }
  });

  it("leaves out an advisory GitHub withdrew, at both revisions, and says so", async () => {
    const withdrawn = { ...advisory(HIGH), withdrawn_at: OLD };
    const gone = { ...PILLOW, github: { [HIGH]: withdrawn }, unlisted: { [HIGH]: withdrawn } };
    const clean = { [BACKEND_LOCK]: lock(["pillow", "13.0.0"]) };
    for (const over of [{}, { base: clean }, { base: PILLOW.head, head: clean }]) {
      const r = await run({ ...gone, ...over });
      assert.equal(r.code, 0, r.out);
      assert.match(r.out, new RegExp(`left out, withdrawn by GitHub: ${HIGH}\\.`));
      assert.match(r.out, /HEAD has 0 advisories \(\(lock, package, advisory\) entries, every scope\)/);
      assert.doesNotMatch(r.out, /fixed by this change: 1/);
    }
  });

  it("judges an advisory GitHub answers for without a readable date", async () => {
    const r = await run({ ...PILLOW, github: {}, unlisted: { [HIGH]: { ...advisory(HIGH), published_at: null } } });
    assert.equal(r.code, 4);
    assert.match(r.out, /the answer has no readable published_at/);
  });

  it("judges each GHSA a record names", async () => {
    const two = { ...PILLOW, vulns: { "pillow==12.0.0": [{ id: "PYSEC-2026-1", aliases: [HIGH, OTHER], fix_versions: [] }] }, github: { [HIGH]: advisory(HIGH, "low"), [OTHER]: advisory(OTHER) } };
    const r = await run(two);
    assert.equal(r.code, 4);
    assert.match(r.out, new RegExp(`high +${OTHER}  pillow  past grace, no waiver`));
  });

  it("judges a package the lock holds at two versions once, in the wider of their scopes", async () => {
    const vuln = PILLOW.vulns["pillow==12.0.0"];
    const two = { ...PILLOW, head: { [BACKEND_LOCK]: lock(["pillow", "11.0.0", ["dev"]], ["pillow", "12.0.0"]) }, vulns: { "pillow==11.0.0": vuln, "pillow==12.0.0": vuln } };
    const r = await run({ ...two, waivers: [waiver({ scope: "dev" })] });
    assert.equal(r.code, 4);
    assert.match(r.out, /failing: 1\n/);
    assert.match(r.out, /at backend\/poetry\.lock pillow 11\.0\.0, backend\/poetry\.lock pillow 12\.0\.0/);
    assert.match(r.urls[0], /affects=pillow%4011\.0\.0%2Cpillow%4012\.0\.0&/);
    assert.equal((await run({ ...two, waivers: [waiver()] })).code, 0);
  });

  it("judges an advisory with no GHSA, dated by OSV, and a waiver covers it by its OSV id", async () => {
    const only = { ...PILLOW, vulns: { "pillow==12.0.0": [{ id: "PYSEC-2026-1", aliases: ["CVE-2026-1"], fix_versions: [] }] }, osv: { "PYSEC-2026-1": { id: "PYSEC-2026-1", published: OLD, modified: OLD } } };
    const bare = await run(only);
    assert.equal(bare.code, 4);
    assert.match(bare.out, /PYSEC-2026-1  pillow  past grace, no waiver  published 2026-10-01/);
    assert.equal((await run({ ...only, waivers: [waiver({ id: "PYSEC-2026-1" })] })).code, 0);
  });

  it("covers a package in the main group with a `prod` waiver, never with a `dev` one", async () => {
    const dev = { ...PILLOW, waivers: [waiver({ scope: "dev" })] };
    const both = await run({ ...dev, head: { [BACKEND_LOCK]: lock(["pillow", "12.0.0", ["main", "dev"]]) } });
    assert.equal(both.code, 4);
    assert.match(both.out, /its waiver was judged in dev scope, and at HEAD it reaches scope prod/);
    assert.equal((await run({ ...dev, head: { [BACKEND_LOCK]: lock(["pillow", "12.0.0", ["dev", "main"]]) } })).code, 4);
    assert.equal((await run({ ...dev, head: { [BACKEND_LOCK]: lock(["pillow", "12.0.0", ["dev"]]) } })).code, 0);
  });

  it("judges the root lock as well, while it exists", async () => {
    const r = await run({ ...PILLOW, head: { [BACKEND_LOCK]: lock(["certifi", "1.0"]), [ROOT_LOCK]: lock(["pillow", "12.0.0"]) } });
    assert.equal(r.code, 4);
    assert.match(r.out, /at poetry\.lock pillow 12\.0\.0/);
  });
});

describe("the diff arm", () => {
  const before = { [BACKEND_LOCK]: lock(["pillow", "13.0.0"]) };

  it("fails on an advisory the change introduces, waived or not, in its grace or not", async () => {
    const r = await run({ ...PILLOW, base: before, waivers: [waiver()], github: { [HIGH]: advisory(HIGH, "high", RECENT) } });
    assert.equal(r.code, 3);
    assert.match(r.out, /pillow  new at HEAD/);
  });

  it("does not fail on one BASE already had, and says what the change fixed", async () => {
    const r = await run({
      ...PILLOW,
      head: { [BACKEND_LOCK]: lock(["pillow", "12.0.0"], ["certifi", "2.0"]) },
      base: { [BACKEND_LOCK]: lock(["pillow", "12.0.0"], ["certifi", "1.0"]) },
      waivers: [waiver()],
      vulns: { ...PILLOW.vulns, "certifi==1.0": [{ id: OTHER, aliases: [], fix_versions: ["2.0"] }] },
      github: { [HIGH]: advisory(HIGH), [OTHER]: advisory(OTHER) },
    });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /introduced: 0/);
    assert.match(r.out, new RegExp(`${OTHER}  certifi  fixed at HEAD`));
  });

  it("counts a package made vulnerable in one lock as new there, though the other lock had it", async () => {
    const root = lock(["pillow", "12.0.0"]);
    const r = await run({ ...PILLOW, head: { ...PILLOW.head, [ROOT_LOCK]: root }, base: { ...before, [ROOT_LOCK]: root }, waivers: [waiver()] });
    assert.equal(r.code, 3);
    assert.match(r.out, /introduced: 1/);
  });

  it("compares the root lock when only it changed", async () => {
    const same = { [BACKEND_LOCK]: lock(["certifi", "1.0"]) };
    const r = await run({ ...PILLOW, head: { ...same, [ROOT_LOCK]: lock(["pillow", "12.0.0"]) }, base: { ...same, [ROOT_LOCK]: lock(["pillow", "13.0.0"]) }, waivers: [waiver()] });
    assert.equal(r.code, 3);
    assert.match(r.out, /introduced: 1/);
  });

  it("is UNKNOWN, with no verdict, when BASE's lock cannot be read", async () => {
    const r = await run({ ...PILLOW, base: { [BACKEND_LOCK]: "not a lock" }, waivers: [waiver()] });
    assert.equal(r.code, 1);
    assert.match(r.out, /could not audit: backend\/poetry\.lock could not be read/);
  });
});

describe("an audit that did not answer", () => {
  const noVerdict = async (over, why) => {
    const r = await run({ ...PILLOW, ...over });
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, why);
    assert.doesNotMatch(r.out, new RegExp(`${HIGH}|past grace|PASS`));
    return r;
  };

  it("has no verdict on output that is not a report, after its attempts, quoting the last stderr line", async () => {
    const r = await noVerdict({ audit: () => ({ status: 1, stdout: "", stderr: "Traceback\nSSLError: EOF\n" }) }, /could not audit: pip-audit printed no JSON report; its last stderr line: SSLError: EOF/);
    assert.equal(r.asked.length, AUDIT_ATTEMPTS);
  });

  it("passes when a second attempt answers", async () => {
    let calls = 0;
    const r = await run({ ...PILLOW, waivers: [waiver()], audit: (_, report) => ({ status: 1, stdout: calls++ ? JSON.stringify(report) : "", stderr: "" }) });
    assert.equal(r.code, 0, r.out);
  });

  it("has no verdict when the report leaves out a package it was asked about", async () => {
    await noVerdict({ audit: (_, report) => ({ status: 0, stdout: JSON.stringify({ dependencies: report.dependencies.slice(1) }), stderr: "" }) }, /could not audit: pip-audit answered 1 packages of the 2 asked \(missing pillow==12\.0\.0\)/);
  });

  it("has no verdict when the report answers for another version than the one asked", async () => {
    await noVerdict(
      { audit: (_, report) => ({ status: 0, stdout: JSON.stringify({ dependencies: report.dependencies.map((d) => (d.name === "pillow" ? { ...d, version: "11.0.0" } : d)) }), stderr: "" }) },
      /could not audit: pip-audit answered 2 packages of the 2 asked \(missing pillow==12\.0\.0\)/,
    );
  });

  it("has no verdict when the last read of an advisory got no answer, though the first found none", async () => {
    for (const last of ["down", "cut"]) {
      const r = await run({ ...PILLOW, github: {}, unlisted: { [HIGH]: [undefined, last] } });
      assert.equal(r.code, 1, r.out);
    }
  });

  it("has no verdict when the report answers for a package it was not asked about", async () => {
    await noVerdict(
      { audit: (_, report) => ({ status: 0, stdout: JSON.stringify({ dependencies: [...report.dependencies, { name: "extra", version: "1", vulns: [] }] }), stderr: "" }) },
      /could not audit: pip-audit answered 3 packages of the 2 asked/,
    );
  });

  it("has no verdict when GitHub's list, or an advisory it leaves out, cannot be read", async () => {
    const list = await noVerdict({ github: "down" }, /could not audit: GitHub's advisory list, which gives each advisory's severity, could not be read: HTTP 503/);
    assert.equal(list.urls.length, 2); // the list, twice, and no request per advisory
    const r = await run({ ...PILLOW, github: {}, unlisted: { [HIGH]: "down" } });
    assert.equal(r.code, 1);
    assert.match(r.out, /could not audit: the severity and dates of 1 advisory\(ies\) could not be read from api\.github\.com or api\.osv\.dev \(GHSA-2222-3333-4444: HTTP 503\)/);
    assert.doesNotMatch(r.out, /past grace|PASS/);
  });

  it("has no verdict when pip-audit skipped a package", async () => {
    await noVerdict({ audit: (pins) => ({ status: 0, stdout: JSON.stringify({ dependencies: pins.map((p) => ({ name: p.split("==")[0], skip_reason: "not on PyPI" })) }), stderr: "" }) }, /could not audit: pip-audit skipped pillow: not on PyPI/);
  });

  it("has no verdict when every package comes back clean, the control among them", async () => {
    await noVerdict({ vulns: { [CONTROL.pin]: [] } }, /could not audit: OSV did not report GHSA-462w-v97r-4m45 against the control pin/);
  });

  it("has no verdict when pip-audit is missing, tried once", async () => {
    const r = await noVerdict({ audit: () => ({ status: null, stdout: null, stderr: null, error: Object.assign(new Error("spawnSync python ENOENT"), { code: "ENOENT" }) }) }, /could not audit: pip-audit did not run: spawnSync python ENOENT/);
    assert.equal(r.asked.length, 1);
  });

  it("has no verdict without the backend lock, or with a waivers file that is not a list", async () => {
    await noVerdict({ head: { [ROOT_LOCK]: lock(["pillow", "12.0.0"]) } }, /could not audit: backend\/poetry\.lock is absent at HEAD/);
    await noVerdict({ waivers: {} }, /pip-audit-waivers\.json must be a JSON array/);
  });
});

describe("the run", () => {
  it("speaks as the pip gate throughout, never as the npm one", async () => {
    for (const r of [await run(PILLOW), await run({ ...PILLOW, waivers: [waiver()] }), await run({ ...PILLOW, audit: () => ({ status: 1, stdout: "" }) }), await run({ event: "workflow_dispatch" })]) {
      assert.match(r.out, /pip-audit-gate|pip audit gate/);
      assert.doesNotMatch(r.out, /npm/i);
      assert.doesNotMatch(r.out, /secret-token/);
    }
  });

  it("judges the tree alone on a schedule, and refuses an event its workflow does not run on", async () => {
    const vulns = {};
    const scheduled = await run({ ...PILLOW, vulns, event: "schedule" });
    assert.equal(scheduled.code, 0, scheduled.out);
    assert.match(scheduled.out, /a schedule run has no change to compare/);
    const refused = await run({ event: "workflow_dispatch" });
    assert.equal(refused.code, 2);
    assert.match(refused.out, /backend-pip-audit\.yml/);
  });

  it("asks about each pin once, in lists that never hold a package twice", async () => {
    const pins = Array.from({ length: LIST_MAX + 5 }, (_, i) => `p${i}==1`);
    const lists = auditLists([...pins, ...pins, "p0==2"]);
    assert.deepEqual(lists.flat().sort(), [...pins, "p0==2"].sort());
    for (const list of lists) {
      assert.ok(list.length <= LIST_MAX);
      assert.equal(new Set(list.map((p) => p.split("==")[0])).size, list.length);
    }
  });

  it("asks OSV, for the pins of the list alone, and installs nothing", async () => {
    const [args] = (await run(PILLOW)).commands;
    assert.deepEqual(args.slice(0, 6), ["-I", "-X", "utf8", "-m", "pip_audit", "-r"]);
    assert.deepEqual(args.slice(7, 13), ["--no-deps", "--disable-pip", "--vulnerability-service", "osv", "--format", "json"]);
  });

  it("reads GitHub's advisories in one list request when it holds them all", async () => {
    const gate = await run(PILLOW);
    assert.equal(gate.code, 4);
    assert.equal(gate.urls.length, 1);
    assert.match(gate.urls[0], /advisories\?ecosystem=pip&affects=pillow%4012\.0\.0&/);
  });
});

it("the npm gate's waiver names keep the bundled prefix in its one spelling", () => {
  for (const name of ["monaco-editor/dompurify", "monaco-editor/JSONStream", "@babel/core", "JSONStream"]) assert.match(name, NPM_GATE.nameRe);
  for (const name of ["Monaco-Editor/dompurify", "a/b", ""]) assert.doesNotMatch(name, NPM_GATE.nameRe);
});

it("the committed waivers are valid in form, and each names a plan", () => {
  const list = JSON.parse(readFileSync(new URL("../../backend/pip-audit-waivers.json", import.meta.url), "utf8"));
  assert.ok(Array.isArray(list));
  for (const w of list) {
    assert.deepEqual(Object.keys(w).sort(), ["expires", "id", "package", "phase", "plan", "reason", "scope"]);
    assert.match(w.id, PIP_GATE.idRe);
    assert.match(w.package, PIP_GATE.nameRe);
  }
});
