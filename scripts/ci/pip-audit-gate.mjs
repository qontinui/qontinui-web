/**
 * pip-audit-gate.mjs — the `pip audit gate` job of
 * .github/workflows/backend-pip-audit.yml. It fails on HIGH and CRITICAL
 * advisories against the packages backend/poetry.lock pins, and against those
 * the root poetry.lock pins while that file exists, in every dependency group.
 *
 * The two arms, the grace window, the waiver rules, BASE and the exit codes are
 * scripts/ci/audit-gate-core.mjs's, shared with the npm audit gate, whose
 * header (frontend/scripts/ci-npm-audit-gate.mjs) states them and why. In short:
 * an advisory this change introduces fails (waivers do not cover that), and so
 * does one past its grace that no valid waiver in backend/pip-audit-waivers.json
 * owns. What follows is only what differs here.
 *
 * The audit. scripts/ci/poetry_lock_pins.py states a lock as `name==version`
 * pins, and pip-audit asks OSV about each one:
 *   python -m pip_audit -r <list> --no-deps --disable-pip
 *     --vulnerability-service osv --format json
 * Nothing is resolved or installed. pip-audit exits 1 both when it finds an
 * advisory and when it fails, so its exit code is not the verdict; the report
 * is, and it must answer every pin that was asked, at that version. Anything
 * else is `could not audit: <reason>`, exit 1, with no advisory listed. OSV is
 * asked once per package, and pip-audit gives up at the first query that fails,
 * so the pins go in lists of at most LIST_MAX, each tried AUDIT_ATTEMPTS times.
 * Each distinct pin is audited once per run, whichever locks and revisions hold
 * it, so an advisory published while the gate runs is not taken for one the
 * change introduces. One list never holds a package at two versions, which
 * pip-audit refuses. Not detected: pip-audit reads only the first page of OSV's
 * answer for a package, so advisories on a second page would be missing.
 *
 * The control. CONTROL is a pin with a known advisory, audited in every run. A
 * run no arm failed whose answer lacks it has no verdict: OSV answering every
 * package with nothing would otherwise read as clean.
 *
 * Advisory identity. pip-audit's `id` is usually a PYSEC id with the GHSA among
 * its `aliases`, and one GHSA can come back under two records. An advisory is
 * keyed by its lock, its PEP 503 package name and its GHSA (each GHSA, when a
 * record names several), or by the OSV id when it has none. The lock is in the
 * key so that a package made vulnerable in one lock is new there even if the
 * other already had it. A waiver names the package and the id, and so covers
 * both locks.
 *
 * Severity and dates. pip-audit reports neither. They are GitHub's: the
 * advisories that affect the vulnerable pins, in one list request, then a read
 * of its own for each GHSA that list did not hold (GITHUB_TOKEN's 1,000 REST
 * requests an hour are shared by every workflow of the repository). An advisory
 * with no GHSA takes its dates from OSV and has severity `unknown`. A read that
 * gets no answer (an outage, a spent rate limit) leaves the run with no verdict:
 * judging every advisory whose severity is merely unread would name low ones as
 * failures. One GitHub or OSV answered without rating or dating is judged:
 * severity `unknown`, and an unreadable date counts as past its grace. One
 * GitHub withdrew is left out, as npm audit leaves it out, and the log says so.
 *
 * Scope. `dev` when the lock's groups for the package are exactly ["dev"], else
 * `prod`. A waiver judged in `dev` does not cover `prod`.
 *
 * Waivers: like the npm gate's, with `id` (a GHSA, PYSEC or other OSV id) in
 * place of `ghsa`, and `package` in its PEP 503 form.
 *
 * Usage, from the repository root, with pip-audit installed for `python`:
 *   node scripts/ci/pip-audit-gate.mjs
 * The npm gate's local evidence doors (--base, --head, --no-base, --waivers,
 * --now) work here too, and are refused in GitHub Actions.
 *
 * Plan: 2026-12-18-qontinui-web-has-331-open-pip-advisories-that-no-plan-fixes (Phase 2).
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  AuditUnreadable,
  DATE_RETRY_DELAY_MS,
  DATE_TIMEOUT_MS,
  EXIT,
  GHSA_RE,
  GateUsageError,
  RunOutOfTime,
  absoluteArm,
  advisoryFacts,
  affectingPages,
  budgeted,
  canonicalGhsa,
  chooseBase,
  cliOptions,
  decide,
  diffArm,
  escapeAnnotation,
  exitForError,
  failedRequest,
  gitReadFile,
  gitResolveRev,
  githubHeaders,
  isEntryPath,
  isJudged,
  isObject,
  logLine,
  makeDeadline,
  makeRealGit,
  noVerdict,
  noVerdictRemedy,
  parseWaivers,
  primitives,
  printable,
  readAdvisoryDates,
  readAdvisory,
  readTwice,
  repeating,
  writeSummary,
} from "./audit-gate-core.mjs";

export const BACKEND_LOCK = "backend/poetry.lock";
/** Judged only while it exists: Phase 3 of the plan above may delete it. */
export const ROOT_LOCK = "poetry.lock";
const LOCKS = [BACKEND_LOCK, ROOT_LOCK];

/** The gate descriptor (audit-gate-core.mjs, NPM_GATE, says what each field is). */
export const PIP_GATE = Object.freeze({
  label: "pip-audit-gate",
  annotationTitle: "pip audit gate",
  workflowFile: "backend-pip-audit.yml",
  tool: "pip-audit",
  auditName: "pip-audit",
  countNote: "(lock, package, advisory) entries",
  dateSource: "api.github.com or api.osv.dev",
  unreadableNote: "it is judged because neither service rates it",
  readsWaivedDates: true,
  waiversFile: "backend/pip-audit-waivers.json",
  idField: "id",
  idRe: /^(?:GHSA(?:-[23456789cfghjmpqrvwx]{4}){3}|(?!GHSA-)[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+)$/i,
  idHelp: "a GHSA id (GHSA-xxxx-xxxx-xxxx), or the PYSEC or other OSV id of an advisory that has none",
  nameRe: /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
  nameHelp: "the package's PEP 503 name (lowercase, single hyphens)",
  remedyText:
    "move the package to a patched version (poetry update <package> in the directory of the lock that holds it, then " +
    "scripts/ci/export-backend-requirements.sh for backend/requirements.txt), or drop it.",
});

/**
 * GHSA-462w-v97r-4m45 (high, Jinja2 < 2.10.1) was published in 2019. If it is
 * ever withdrawn, every run no arm fails ends with no verdict until this names
 * another pin and its advisory.
 */
export const CONTROL = Object.freeze({ pin: "jinja2==2.10", ghsa: "GHSA-462w-v97r-4m45" });

const PINS_SCRIPT = fileURLToPath(new URL("poetry_lock_pins.py", import.meta.url));
const OSV_API = "https://api.osv.dev/v1/vulns/";
export const AUDIT_ATTEMPTS = 3;
export const LIST_MAX = 25;
const AUDIT_RETRY_DELAY_MS = 15 * 1000;
/** One list: LIST_MAX OSV queries, one after another, at about half a second each on a busy desktop. */
const AUDIT_TIMEOUT_MS = 90 * 1000;
const PINS_TIMEOUT_MS = 60 * 1000;
/** Keeps the advisory list's URL short; at most this many pins are asked about in one request. */
const AFFECTS_PER_REQUEST = 50;
/** Never inherited by the audit's child: its own and pip's configuration, and the token. */
const STRIPPED_ENV_RE = /^(pip_.*|github_token)$/i;

/** The PEP 503 form of a package name. */
export const normalizedName = (name) => name.replace(/[-_.]+/g, "-").toLowerCase();

/** The ids an advisory is keyed and waived by: every GHSA it carries, else its own OSV id. */
export function advisoryIds({ id, aliases = [] }) {
  const ghsas = [id, ...aliases].filter((x) => typeof x === "string" && GHSA_RE.test(x)).map(canonicalGhsa);
  if (ghsas.length) return [...new Set(ghsas)].sort();
  // It goes into a URL and into a waiver, so nothing but an id passes.
  if (typeof id !== "string" || !PIP_GATE.idRe.test(id)) throw repeating(`an advisory's id is ${printable(id)}, which is not an OSV id`);
  return [id];
}

/**
 * pip-audit's JSON report as Map<pin, vuln[]>, one entry for each of `asked`.
 * Throws AuditUnreadable when the text is not a report, or does not answer
 * exactly the pins asked: a shorter answer is UNKNOWN, never clean.
 */
export function parseReport(text, asked) {
  let report;
  try {
    report = JSON.parse(text);
  } catch {
    throw new AuditUnreadable("pip-audit printed no JSON report");
  }
  if (!isObject(report) || !Array.isArray(report.dependencies)) throw repeating("pip-audit's report has no `dependencies` list");
  const answers = new Map();
  for (const d of report.dependencies) {
    if (!isObject(d) || typeof d.name !== "string") throw repeating("pip-audit's report has a dependency with no name");
    if (typeof d.version !== "string" || !Array.isArray(d.vulns)) {
      throw new AuditUnreadable(`pip-audit skipped ${printable(d.name, 214)}: ${printable(d.skip_reason ?? "no reason given", 200)}`);
    }
    if (!d.vulns.every(isObject)) throw repeating(`pip-audit's report on ${printable(d.name, 214)} holds something that is not an advisory`);
    answers.set(`${normalizedName(d.name)}==${d.version}`, d.vulns);
  }
  const missing = asked.filter((pin) => !answers.has(pin));
  if (missing.length || answers.size !== asked.length) {
    throw new AuditUnreadable(
      `pip-audit answered ${answers.size} packages of the ${asked.length} asked` + (missing.length ? ` (missing ${printable(missing.slice(0, 5).join(", "), 300)})` : ""),
    );
  }
  return answers;
}

/** The distinct `pins` as lists of at most LIST_MAX in which no package appears twice. */
export function auditLists(pins) {
  const lists = [];
  for (const pin of new Set(pins)) {
    const name = pin.split("==")[0];
    let list = lists.find((l) => l.size < LIST_MAX && !l.has(name));
    if (!list) lists.push((list = new Map()));
    list.set(name, pin);
  }
  return lists.map((l) => [...l.values()]);
}

/** One list's answers, tried AUDIT_ATTEMPTS times unless the refusal repeats. */
async function auditWithRetry(pins, audit, log, pause) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await audit(pins);
      if (res.error) {
        const missing = res.error.code === "ENOENT" || res.error.code === "EACCES";
        throw new AuditUnreadable(`pip-audit did not run: ${printable(res.error.message, 300)}`, { repeats: missing });
      }
      try {
        return parseReport(res.stdout ?? "", pins);
      } catch (e) {
        // The last line of a Python traceback is the one that names the cause.
        const said = String(res.stderr ?? "").trim().split(/\r?\n/).at(-1);
        if (!(e instanceof AuditUnreadable) || !said) throw e;
        throw new AuditUnreadable(`${e.message}; its last stderr line: ${printable(said, 400)}`, { repeats: e.repeats });
      }
    } catch (e) {
      if (!(e instanceof AuditUnreadable)) throw e;
      log(`${PIP_GATE.label}: audit attempt ${attempt} of ${AUDIT_ATTEMPTS} unreadable: ${e.message}`);
      if (e.repeats || attempt === AUDIT_ATTEMPTS) throw e;
      await pause();
    }
  }
}

/** One revision's locks (Map<path, {pins, groups, skipped}>) and the run's answers, as the core's advisory map. */
export function advisoriesOf(locks, answers) {
  const out = new Map();
  for (const [lock, { pins, groups }] of locks) {
    for (const pin of pins) {
      const [name, version] = pin.split("==");
      for (const vuln of answers.get(pin)) {
        for (const advisoryId of advisoryIds(vuln)) {
          const key = `${lock}\u0000${name}\u0000${advisoryId}`;
          const scope = groups[pin].length === 1 && groups[pin][0] === "dev" ? "dev" : "prod";
          const known = out.get(key);
          if (known?.ranges.includes(version)) continue;
          const fixed = Array.isArray(vuln.fix_versions) && vuln.fix_versions.length ? `fixed in ${vuln.fix_versions.join(", ")}` : "no fixed version listed";
          const vulnerable = `${version} (${fixed})`;
          const node = `${lock} ${name} ${version}`;
          if (known) {
            // The lock holds the package at two versions, and both have it.
            known.vulnerable += `, ${vulnerable}`;
            known.ranges.push(version);
            known.nodes.push(node);
            if (scope === "prod") known.scope = scope;
            continue;
          }
          out.set(key, {
            key,
            module: name,
            advisoryId,
            severity: "unknown",
            title: "",
            vulnerable,
            ranges: [version],
            nodes: [node],
            scope,
            dateState: "not read",
            created: null,
            updated: null,
          });
        }
      }
    }
  }
  return out;
}

/**
 * Set every advisory's severity, title and dates. Returns the ones a service
 * answered for without a readable date, each with why, and the ids GitHub
 * withdrew; throws AuditUnreadable when a read got no answer.
 */
async function readFacts(advisories, { readAffecting, readOne }) {
  const affects = [...new Set(advisories.filter((a) => GHSA_RE.test(a.advisoryId)).flatMap((a) => a.ranges.map((v) => `${a.module}@${v}`)))].sort();
  const facts = new Map();
  for (let i = 0; i < affects.length; i += AFFECTS_PER_REQUEST) {
    for (const body of await readAffecting(affects.slice(i, i + AFFECTS_PER_REQUEST))) {
      const read = advisoryFacts(body);
      if (typeof read !== "string") facts.set(canonicalGhsa(body.ghsa_id), read);
    }
  }
  const rest = await readAdvisoryDates(
    advisories.map((a) => a.advisoryId).filter((id) => !facts.has(id)),
    readOne,
  );
  const unanswered = [...rest].filter(([, f]) => f.unreadable !== undefined && !f.answered);
  if (unanswered.length) {
    const [id, { unreadable: why }] = unanswered[0];
    throw new AuditUnreadable(`the severity and dates of ${unanswered.length} advisory(ies) could not be read from ${PIP_GATE.dateSource} (${id}: ${printable(why, 200)})`);
  }
  const unreadable = [];
  for (const a of advisories) {
    const f = facts.get(a.advisoryId) ?? rest.get(a.advisoryId);
    if (f.unreadable === undefined) {
      Object.assign(a, { severity: f.severity, title: f.title, created: f.created, published: f.published, updated: f.updated, dateState: "read" });
    } else {
      a.dateState = "unreadable";
      unreadable.push({ advisory: a, why: f.unreadable });
    }
  }
  return { unreadable, withdrawn: [...rest].filter(([, f]) => f.withdrawn).map(([id]) => id) };
}

/** The no-verdict answer for an AuditUnreadable. */
function couldNotAudit(e) {
  const remedy = e.repeats ? "a re-run meets the same refusal, so fix what it names first" : "re-run the job, and if api.osv.dev or api.github.com is down or refuses for its rate limit, wait for it";
  return `could not audit: ${e.message} (UNKNOWN; ${remedy})`;
}

/**
 * The gate, with its I/O injected:
 *   resolveRev(rev)       -> commit sha | null
 *   readFile(rev, path)   -> string | null      (null = absent at that rev)
 *   lockPins(text)        -> { pins, groups, skipped }; throws AuditUnreadable
 *   audit(pins)           -> { stdout, stderr?, error? }
 *   readAffecting(names)  -> Promise<GitHub advisory[]>  for `name@version` strings
 *                            throws AuditUnreadable
 *   readOne(id)           -> Promise<advisoryFacts | {unreadable, answered?}>
 *   now, log(line), pause()
 * `base` null runs the absolute arm only, saying `noBaseWhy`.
 */
export async function runGate({ base, head, noBaseWhy = "", resolveRev, readFile, lockPins, audit, readAffecting, readOne, now = new Date(), log = () => {}, pause = () => {}, waiversOverride = null }) {
  const gate = PIP_GATE;
  const none = (verdict, message, judged) => noVerdict(verdict, message, judged, gate);
  const resolved = (rev) => {
    const sha = resolveRev(rev);
    if (!sha) throw new GateUsageError(`revision ${rev} does not resolve to a commit`);
    return sha;
  };
  // Read by sha, so a ref that moves during the run cannot mix two commits.
  const headSha = resolved(head);
  const baseSha = base === null ? null : resolved(base);
  log(`${gate.label}: auditing HEAD ${headSha} (${head})${base === null ? `; no BASE: ${noBaseWhy}` : ` against BASE ${baseSha} (${base})`}`);

  const waiversSource = waiversOverride ? waiversOverride.source : gate.waiversFile;
  let waivers;
  try {
    waivers = parseWaivers(waiversOverride ? waiversOverride.text : readFile(headSha, gate.waiversFile), now, waiversSource, gate);
  } catch (e) {
    if (e instanceof RunOutOfTime) throw e;
    return none("waivers-unreadable", e.message);
  }
  const waiversNote = waivers.absent
    ? `no ${gate.waiversFile} at ${head}: the waiver list is empty.`
    : `waivers from ${waiversSource}: ${waivers.valid.length} valid, ${waivers.expired.length} expired, ${waivers.problems.length} invalid.`;

  const textsAt = (sha) => new Map(LOCKS.map((l) => [l, readFile(sha, l)]).filter(([, text]) => text !== null));
  const headTexts = textsAt(headSha);
  if (!headTexts.has(BACKEND_LOCK)) return none("no-lockfile", `could not audit: ${BACKEND_LOCK} is absent at ${head}`);
  const baseTexts = baseSha === null ? null : textsAt(baseSha);
  const unchanged = baseTexts !== null && LOCKS.every((l) => baseTexts.get(l) === headTexts.get(l));

  const pinned = (texts) => new Map([...texts].map(([lock, text]) => [lock, lockPins(text, lock)]));
  try {
    const headLocks = pinned(headTexts);
    let baseLocks = null;
    let diffUnknownWhy = "";
    if (baseTexts !== null && !unchanged) {
      try {
        baseLocks = pinned(baseTexts);
      } catch (e) {
        if (!(e instanceof AuditUnreadable)) throw e;
        diffUnknownWhy = `could not audit: ${e.message} (BASE; UNKNOWN; a person judges what this change introduces)`;
      }
    }

    const pins = [...headLocks.values(), ...(baseLocks?.values() ?? [])].flatMap((l) => l.pins);
    const answers = new Map();
    for (const list of auditLists([...pins, CONTROL.pin])) {
      for (const [pin, vulns] of await auditWithRetry(list, audit, log, pause)) answers.set(pin, vulns);
    }

    const headAdvisories = advisoriesOf(headLocks, answers);
    const baseAdvisories = baseLocks && advisoriesOf(baseLocks, answers);
    const { unreadable, withdrawn } = await readFacts([...headAdvisories.values(), ...(baseAdvisories?.values() ?? [])], { readAffecting, readOne });
    if (withdrawn.length) {
      log(`${gate.label}: left out, withdrawn by GitHub: ${withdrawn.join(", ")}.`);
      for (const map of [headAdvisories, baseAdvisories ?? new Map()]) {
        for (const [key, a] of map) if (withdrawn.includes(a.advisoryId)) map.delete(key);
      }
    }
    const diff = baseAdvisories && diffArm(baseAdvisories, headAdvisories);
    const absolute = absoluteArm(headAdvisories, waivers, now);
    const audited = [...headLocks].map(([lock, { pins: p, skipped }]) => `${lock} ${p.length} packages${skipped.length ? `, not audited: ${skipped.join(", ")}` : ""}`).join("; ");
    const result = decide({
      diff,
      absolute,
      head: headAdvisories,
      now,
      diffSkippedWhy: base === null ? noBaseWhy : `${LOCKS.join(" and ")} are the same at ${base} and ${head}.`,
      diffUnknownWhy,
      unreadableDates: unreadable.filter(({ advisory: a }) => isJudged(a.severity) && headAdvisories.get(a.key) === a),
      waiversNote,
      bundled: `audited: ${audited}.`,
      gate,
    });
    if (result.fired.length) return result;
    if (!answers.get(CONTROL.pin).some((v) => advisoryIds(v).includes(CONTROL.ghsa))) {
      return none(
        "control-absent",
        `could not audit: OSV did not report ${CONTROL.ghsa} against the control pin ${CONTROL.pin}, which is known to have it, so an audit that ` +
          "reports nothing cannot be told from a clean one. Re-run the job; if it ends here again, check whether that advisory was withdrawn, and repin CONTROL",
        "neither arm fired, but the pass is withheld because the audit's answer is in doubt, so no advisory is listed",
      );
    }
    return result;
  } catch (e) {
    if (!(e instanceof AuditUnreadable)) throw e;
    return none("unknown", couldNotAudit(e));
  }
}

/** An advisory OSV alone holds: its dates, with a severity nobody rated in GitHub's words. */
function osvFacts(body) {
  if (Number.isNaN(Date.parse(body.published))) return "the answer has no readable `published`";
  return {
    severity: "unknown",
    title: typeof body.summary === "string" ? body.summary : "",
    created: body.published,
    published: body.published,
    updated: typeof body.modified === "string" ? body.modified : null,
  };
}

/** GitHub's advisories against `affects`, tried twice; throws AuditUnreadable. */
async function readAffectingTwice(affects, io) {
  let why = "";
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (attempt > 1) await io.pause();
    try {
      return await affectingPages("pip", affects, io);
    } catch (e) {
      if (e instanceof RunOutOfTime) throw e;
      why = e instanceof AuditUnreadable ? e.message : failedRequest(e, io.timeoutMs);
    }
  }
  throw new AuditUnreadable(`GitHub's advisory list, which gives each advisory's severity, could not be read: ${why}`);
}

/** runGate's real I/O, over the core's primitives(). */
export function realDeps(log, { spawn, sleep, env, fetch }) {
  const childEnv = Object.fromEntries(Object.entries(env).filter(([k]) => !STRIPPED_ENV_RE.test(k)));
  // -I: neither PYTHON* variables nor the working directory reach the interpreter.
  const python = (args, opts) =>
    spawn("python", ["-I", "-X", "utf8", ...args], { encoding: "utf8", env: childEnv, maxBuffer: 256 * 1024 * 1024, killSignal: "SIGKILL", ...opts });
  const github = { fetch, headers: githubHeaders(env, PIP_GATE), pause: () => sleep(DATE_RETRY_DELAY_MS), timeoutMs: DATE_TIMEOUT_MS };
  return {
    resolveRev: (rev) => gitResolveRev(rev, spawn),
    readFile: (rev, path) => gitReadFile(rev, path, spawn),
    lockPins(text, lock) {
      const r = python([PINS_SCRIPT], { input: text, timeout: PINS_TIMEOUT_MS });
      if (r.error || r.status !== 0) {
        throw repeating(`${lock} could not be read: ${printable(r.error?.message ?? (String(r.stderr).trim() || `exit ${r.status}`), 400)}`);
      }
      return JSON.parse(r.stdout);
    },
    audit(pins) {
      const dir = mkdtempSync(join(env.RUNNER_TEMP || tmpdir(), "pip-audit-gate-"));
      try {
        const list = join(dir, "pins.txt");
        writeFileSync(list, `${pins.join("\n")}\n`);
        const args = ["-m", "pip_audit", "-r", list, "--no-deps", "--disable-pip", "--vulnerability-service", "osv"];
        return python([...args, "--format", "json", "--progress-spinner", "off", "--cache-dir", join(dir, "cache")], { cwd: dir, timeout: AUDIT_TIMEOUT_MS });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    readAffecting: (affects) => readAffectingTwice(affects, github),
    readOne: (id) => (GHSA_RE.test(id) ? readAdvisory(id, github) : readTwice(`${OSV_API}${id}`, { ...github, headers: { "User-Agent": PIP_GATE.label } }, osvFacts)),
    log,
    pause: () => sleep(AUDIT_RETRY_DELAY_MS),
  };
}

/** The CLI, over primitives(deps): a test replaces any of them through `deps`. */
export async function main(argv, deps = {}) {
  const gate = PIP_GATE;
  const unbudgeted = primitives(deps);
  const prims = budgeted(unbudgeted, makeDeadline(unbudgeted.clock), gate);
  const { env, write } = prims;
  // logLine() keeps a value inside a line from forming a workflow command of its own.
  const say = (l) => write(`${logLine(l)}\n`);
  const error = (msg) => say(escapeAnnotation(`::error title=${gate.annotationTitle}::${msg}`));
  const cli = cliOptions(argv, env, prims.readLocal, say, gate);
  if (cli.usage) {
    error(cli.usage);
    return EXIT.usage;
  }
  let result;
  try {
    const chosen = chooseBase(cli, env, makeRealGit(prims.spawn, say, gate), say, gate);
    if (chosen.usage) {
      error(chosen.usage);
      return EXIT.usage;
    }
    result = await runGate({ ...chosen, head: cli.values.head, now: cli.now, waiversOverride: cli.waiversOverride, ...realDeps(say, prims) });
  } catch (e) {
    const code = exitForError(e);
    const remedy = `${gate.label}: ${noVerdictRemedy(code, gate)}`;
    error(e.message);
    say(remedy);
    writeSummary([`${gate.label}: no verdict (exit ${code}): ${e.message}`, remedy], env, gate);
    return code;
  }
  for (const l of result.lines) say(l);
  for (const a of result.annotations) say(escapeAnnotation(a));
  writeSummary(result.lines, env, gate);
  return result.exitCode;
}

if (isEntryPath(process.argv[1], import.meta.url)) {
  // exitCode, not exit(): stdout is a pipe in CI, and exit() can cut its tail.
  process.exitCode = await main(process.argv.slice(2));
}
