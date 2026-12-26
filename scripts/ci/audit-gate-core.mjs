/**
 * audit-gate-core.mjs — what qontinui-web's dependency audit gates share:
 *   frontend/scripts/ci-npm-audit-gate.mjs  (npm audit, frontend/package-lock.json)
 *   scripts/ci/pip-audit-gate.mjs           (pip-audit, the two poetry.lock files)
 *
 * It holds the two arms (diff and absolute), the grace window, the waiver
 * rules, the verdict and its rendering, the advisory reads from GitHub, the
 * resolution of BASE, and the bounded git and child-process plumbing. The npm
 * gate's header states each of those rules and why; they are the same here.
 * What an audit tool is asked, and how its report is read into the entry shape
 * below, belongs to each gate.
 *
 * An advisory entry, as every function here reads it:
 *   { key, module, advisoryId, severity, title, vulnerable, ranges, nodes,
 *     scope, dateState, created, published?, updated }
 *
 * What differs in wording between the gates is a GATE DESCRIPTOR, the last
 * parameter (`gate`) of each function that needs one; it defaults to NPM_GATE.
 *
 * Imports Node built-ins only, so CI runs it with no install step.
 *
 * Plans: 2026-12-07-qontinui-web-has-89-open-npm-advisories-that-no-plan-fixes
 * (Phase 2, the rules) and
 * 2026-12-18-qontinui-web-has-331-open-pip-advisories-that-no-plan-fixes
 * (Phase 2, the move here).
 */

import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

/** A GHSA id. Case-insensitive, as the matchers that compare a waiver with an advisory are. */
export const GHSA_RE = /^GHSA(-[23456789cfghjmpqrvwx]{4}){3}$/i;

/**
 * The npm gate's descriptor, and the default everywhere below:
 *   label            the prefix of every log line
 *   annotationTitle  the title of its annotations and of its step summary
 *   workflowFile     the workflow that runs it, named when an event is refused
 *   tool, auditName  the audit tool, and one run of it, as a sentence names them
 *   countNote        what one entry of its advisory count is
 *   dateSource       where its advisories' dates are read
 *   unreadableNote   what an advisory whose date could not be read is, as the warning says it
 *   readsWaivedDates whether the dates of a waived advisory are read too
 *   waiversFile      its waivers, repo-relative
 *   idField, idRe, idHelp    a waiver's advisory id: its key, its form, and that form in words
 *   nameRe, nameHelp         a waiver's `package`: its form, and that form in words
 *   remedyText       what fixes an advisory, as the failing run says it
 */
export const NPM_GATE = Object.freeze({
  label: "npm-audit-gate",
  annotationTitle: "npm audit gate",
  workflowFile: "frontend-npm-audit.yml",
  tool: "npm",
  auditName: "npm audit",
  countNote: "(package, GHSA) pairs",
  dateSource: "api.github.com",
  unreadableNote: "this is a date read failure, not an extra advisory",
  readsWaivedDates: false,
  waiversFile: "frontend/npm-audit-waivers.json",
  idField: "ghsa",
  idRe: GHSA_RE,
  idHelp: "a GHSA id (GHSA-xxxx-xxxx-xxxx)",
  // An npm name, or exactly `monaco-editor/<npm name>` for a package bundled in Monaco.
  nameRe: /^(?:monaco-editor\/)?(?:@[A-Za-z0-9~][\w.~-]*\/)?[A-Za-z0-9~][\w.~-]*$/,
  nameHelp: "the npm package name the advisory is against, or monaco-editor/<npm name> for one bundled in Monaco",
  remedyText: "move the package to a patched version (a direct bump, a scoped npm update, or an overrides entry for a transitive), or drop it.",
});

export const ADVISORY_API = "https://api.github.com/advisories/";

/** The list endpoint: the advisories that affect one package version. */
export const AFFECTING_API = "https://api.github.com/advisories?";

/**
 * Severities that are NOT judged (moderate, low, info). Every other severity
 * is judged, including an unrecognised or missing one (it needs a human).
 */
export const IGNORED_SEVERITIES = new Set(["moderate", "low", "info"]);

export const GRACE_DAYS = 7;

/** The grace window never runs past this many days after `created`, however often `updated` moves. */
export const GRACE_CAP_DAYS = 14;

export const WAIVER_MAX_DAYS = 30;

/** A valid waiver this close to its expiry is announced, with its owner. */
export const WAIVER_SOON_DAYS = 7;

/** The dependency scopes a waiver's judgment may be made in (its `scope`); scopeCovers() says what each covers. */
const WAIVER_SCOPES = Object.freeze(["dev", "prod"]);

export const EXIT = { pass: 0, noVerdict: 1, usage: 2, diff: 3, absolute: 4, both: 5 };

/** The four failure states, exactly one per failure line. */
export const STATE = {
  newAtHead: "new at HEAD",
  pastGrace: "past grace, no waiver",
  waiverExpired: "waiver expired",
  waiverInvalid: "waiver invalid",
};

const DAY_MS = 24 * 60 * 60 * 1000;

const SEVERITY_ORDER = ["critical", "high", "moderate", "low", "info"];

const MAX_NODES_SHOWN = 3;

/** The clone's own view of main: a local run's merge-base reads it, and nothing fetches it. */
const MAIN_REF = "refs/remotes/origin/main";

/** A full commit sha as git prints it: the only form an event sha may take, and the only thing the gate fetches. */
const SHA_RE = /^[0-9a-f]{40}$/;

/** The ref of the one push each gate's workflow runs on; resolveBase refuses a push to any other. */
const MAIN_PUSH_REF = "refs/heads/main";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** A plan stem: a real date, then lowercase words joined by single hyphens. */
const PLAN_STEM_RE = /^(\d{4}-\d{2}-\d{2})-[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** A control character or a backtick: never printed raw (workflow commands, the summary's code fence). */
const UNPRINTABLE_RE = /[\u0000-\u001f\u007f`]/g;

const HAS_UNPRINTABLE_RE = /[\u0000-\u001f\u007f`]/;

export const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * A value as it may be printed (a waiver field, a package name, an audit tool's error):
 * one line, no backticks, at most `max` characters, and a cut is marked with
 * a trailing `…`.
 */
export function printable(v, max = 120) {
  const s = String(v).replace(UNPRINTABLE_RE, "?");
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

const CONTROL_RE = /[\u0000-\u001f\u007f]/g;

/**
 * One log line as it may reach the runner. actions/runner reads a workflow
 * command in two forms: `::cmd::data`, which must begin its (trimmed) line,
 * and the legacy `##[cmd]data`, which it finds ANYWHERE in a line. So:
 *   - every control character (CR and LF above all) becomes `?`, and no value
 *     inside the line can start a physical line of its own;
 *   - every `##[` becomes `##?[`, and no value inside the line can carry a
 *     legacy command. The gate itself never prints `##[`.
 * main() prints every stdout line through this; printable() is the per-value
 * guard. Neither covers what an EARLIER step writes to $GITHUB_ENV or
 * $GITHUB_PATH, which is outside this script.
 */
export function logLine(l) {
  let s = String(l).replace(CONTROL_RE, "?");
  while (s.includes("##[")) s = s.replaceAll("##[", "##?[");
  return s;
}

/**
 * The step-summary block for these lines. The code fence is one backtick
 * longer than the longest backtick run in the content (at least three), so no
 * line can close it early (CommonMark's own rule for fences).
 */
export function summaryBlock(lines, gate = NPM_GATE) {
  const body = lines.map(logLine).join("\n");
  // reduce, not Math.max(...runs): a spread of ~100k runs overflows the call stack.
  const longest = (body.match(/`+/g) ?? []).reduce((m, run) => Math.max(m, run.length), 0);
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `### ${gate.annotationTitle}\n\n${fence}\n${body}\n${fence}\n`;
}

/**
 * Escape the message part of a workflow command (`::cmd props::message`) so a
 * `%`, CR or LF inside it (git stderr, for example) is not cut short or
 * garbled in the annotation. Lines that are not workflow commands pass through.
 */
export function escapeAnnotation(line) {
  const m = /^(::[a-z-]+(?: [^:]*)?::)([\s\S]*)$/.exec(line);
  if (!m) return line;
  return m[1] + m[2].replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}

/** Text without a leading UTF-8 BOM, which JSON.parse rejects. */
export function withoutBom(text) {
  return typeof text === "string" && text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * The audit could not be performed, or its output is not a report: UNKNOWN, exit 1.
 * `repeats`: a re-run meets the same refusal, because its cause is in the files
 * judged, in the advisory data or in the tool the job runs, not in the registry
 * or the network. Such a refusal is tried once, and its remedy is not a re-run.
 */
export class AuditUnreadable extends Error {
  constructor(message, { repeats = false } = {}) {
    super(message);
    this.repeats = repeats;
  }
}

/** An AuditUnreadable a re-run meets again. */
export const repeating = (message) => new AuditUnreadable(message, { repeats: true });

/** A usage-class failure: bad rev, malformed event sha, unresolvable BASE. Exit 2. */
export class GateUsageError extends Error {}

/** The run budget (RUN_BUDGET_MS) is spent: the run ends with no verdict, exit 1. */
export class RunOutOfTime extends Error {}

/**
 * The exit code for an exception that escaped the gate: 2 (usage / BASE
 * unresolved) only for a GateUsageError, which is what 2 is documented to
 * mean; anything else (a RunOutOfTime, or a git read or fetch that failed) is
 * 1, no verdict. Either way the run fails closed.
 */
export function exitForError(e) {
  return e instanceof GateUsageError ? EXIT.usage : EXIT.noVerdict;
}

/** What a run that ended before any verdict tells its reader to do, by its exit code (main()'s catch). */
export function noVerdictRemedy(code, gate = NPM_GATE) {
  if (code === EXIT.usage) {
    return "no verdict, and nothing was judged: the revisions or the event above cannot be judged as given, and a re-run of the same event meets the same refusal. A pull request whose head shares no commit with its base is rebased on main.";
  }
  return `no verdict, and nothing was judged: the run stopped before a verdict, whatever it had read. Re-run the job; if it stops here again, the lines above name the git or ${gate.tool} step that failed or ran slow (origin unreachable, or a runner too slow to finish in time).`;
}

/** Is this severity one the gate judges (high, critical, or unrecognised)? */
export const isJudged = (severity) => !IGNORED_SEVERITIES.has(severity);

/** Unrecognised severities rank FIRST (most severe): they need a human. */
export function severityRank(s) {
  const r = SEVERITY_ORDER.indexOf(s);
  return r < 0 ? -1 : r;
}

/** A GHSA id in one spelling (upper-case prefix, lower-case body), so keys from two reports compare. */
export function canonicalGhsa(id) {
  return `GHSA${id.slice(4).toLowerCase()}`;
}

function bySeverity(a, b) {
  return severityRank(a.severity) - severityRank(b.severity) || a.module.localeCompare(b.module) || a.advisoryId.localeCompare(b.advisoryId);
}

/** UTC midnight of a YYYY-MM-DD string, or NaN. */
function utcDay(s) {
  if (typeof s !== "string" || !DATE_RE.test(s)) return NaN;
  const t = Date.parse(`${s}T00:00:00Z`);
  // Reject roll-over dates such as 2026-02-31.
  return Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== s ? NaN : t;
}

function todayUtc(now) {
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
}

/** Whole days from today (UTC) to a waiver's `expires` day: 0 on the day itself. */
function daysLeft(w, now) {
  return Math.round((utcDay(w.expires) - todayUtc(now)) / DAY_MS);
}

/**
 * Parse and judge a waivers file against `now`. Returns
 *   { valid, expired: [{ghsa, package, scope, reason, expires, plan, phase}],
 *     invalid: [{ghsa, package}]  (invalid entries whose ghsa and package parse),
 *     problems: [string], absent: boolean }
 * Throws a plain Error when the text is not a JSON array at all (exit 1).
 * `text === null` (file absent) is an empty list.
 */
export function parseWaivers(text, now, source = undefined, gate = NPM_GATE) {
  source ??= gate.waiversFile;
  if (text === null || text === undefined) return { valid: [], expired: [], invalid: [], problems: [], absent: true };
  const list = waiverList(text, source);
  const today = todayUtc(now);
  const valid = [];
  const expired = [];
  const invalid = [];
  const problems = [];
  list.forEach((w, i) => {
    const at = `${source}[${i}]`;
    if (!isObject(w)) {
      problems.push(`${at} is not an object`);
      return;
    }
    const id = w[gate.idField];
    const label = `${at} (${printable(id ?? "?")} ${printable(w.package ?? "?", 214)})`;
    const idOk = typeof id === "string" && gate.idRe.test(id);
    const packageOk = typeof w.package === "string" && gate.nameRe.test(w.package);
    const bad = (why) => {
      problems.push(`${label}: ${why}`);
      // An invalid waiver that still names an advisory marks that advisory `waiver invalid`.
      if (idOk && packageOk) invalid.push({ ghsa: id, package: w.package });
    };
    if (!idOk) return bad(`\`${gate.idField}\` must be ${gate.idHelp}`);
    if (!packageOk) return bad(`\`package\` must be ${gate.nameHelp}`);
    if (typeof w.reason !== "string" || !w.reason.trim()) return bad("`reason` must name the exposure and what fixes it");
    if (HAS_UNPRINTABLE_RE.test(w.reason)) return bad("`reason` must be one line of text with no backticks");
    if (!WAIVER_SCOPES.includes(w.scope)) {
      return bad(`\`scope\` must be "dev" or "prod", the dependency scope the waiver was judged in (it is ${w.scope === undefined ? "absent" : printable(JSON.stringify(w.scope))})`);
    }
    const stem = typeof w.plan === "string" ? PLAN_STEM_RE.exec(w.plan) : null;
    if (!stem || Number.isNaN(utcDay(stem[1]))) return bad("`plan` must be the stem of the plan that fixes the advisory (YYYY-MM-DD-slug)");
    if (!Number.isInteger(w.phase) || w.phase < 1) return bad("`phase` must be the number of that plan's phase that fixes it, a positive integer");
    const exp = utcDay(w.expires);
    if (Number.isNaN(exp)) return bad("`expires` must be a real date written YYYY-MM-DD");
    const entry = { ghsa: id, package: w.package, scope: w.scope, reason: w.reason, expires: w.expires, plan: w.plan, phase: w.phase };
    const daysOut = Math.round((exp - today) / DAY_MS);
    if (daysOut < 0) {
      expired.push(entry);
      return;
    }
    if (daysOut > WAIVER_MAX_DAYS) return bad(`expires ${w.expires}, ${daysOut} days out; a waiver may run at most ${WAIVER_MAX_DAYS} days`);
    valid.push(entry);
  });
  return { valid, expired, invalid, problems, absent: false };
}

/** A waivers file's text as its JSON array; a plain Error (no verdict, exit 1) when it is not one. */
function waiverList(text, source) {
  let list;
  try {
    list = JSON.parse(withoutBom(text));
  } catch (e) {
    throw new Error(`${source} is not JSON (${printable(e.message, 200)})`);
  }
  if (!Array.isArray(list)) throw new Error(`${source} must be a JSON array`);
  return list;
}

/** Does this waiver name this advisory? (GHSA case-insensitively, the package exactly.) */
export const names = (w, a) => w.ghsa.toLowerCase() === a.advisoryId.toLowerCase() && w.package === a.module;

/**
 * Does a waiver judged in `waiverScope` cover an advisory whose scope at HEAD
 * is `advisoryScope` (scopeOf)? A `prod` judgment covers every scope; a `dev`
 * one covers only an advisory whose scope is exactly `dev`. No other scope is
 * provably dev-only (prod, optional, peer, dev/optional, a `+` mix, `?`), so
 * a dev waiver does not cover it.
 */
function scopeCovers(waiverScope, advisoryScope) {
  return waiverScope === "prod" || (waiverScope === "dev" && advisoryScope === "dev");
}

/** The valid waiver that names this advisory and covers its scope, or undefined. */
export function coveringWaiver(waivers, a) {
  return waivers.valid.find((w) => names(w, a) && scopeCovers(w.scope, a.scope));
}

/** Why a valid waiver that names this advisory does not cover it: the scope it was judged in, and the advisory's at HEAD. */
function scopeReason(w, a) {
  return `its waiver was judged in ${w.scope} scope, and at HEAD it reaches scope ${printable(a.scope)}`;
}

/** The owner a waiver names, as printed beside what it covers. */
function owner(w) {
  return `${printable(w.plan, 200)} phase ${w.phase}`;
}

/** Pure: the DIFF arm. Which judged advisories HEAD introduces and which it fixes, relative to BASE. */
export function diffArm(base, head) {
  const introduced = [...head.values()].filter((a) => !base.has(a.key) && isJudged(a.severity)).sort(bySeverity);
  const fixed = [...base.values()].filter((a) => !head.has(a.key) && isJudged(a.severity)).sort(bySeverity);
  return { introduced, fixed, fired: introduced.length > 0 };
}

function parseTime(s) {
  if (typeof s !== "string") return NaN;
  return Date.parse(s);
}

/**
 * The date the grace window runs from: the later of `created` and `updated`,
 * as an ISO string, or null when `created` is missing or unreadable (the
 * advisory is then treated as old). An unreadable `updated` is ignored.
 */
export function advisoryDate(a) {
  const c = parseTime(a.created);
  if (Number.isNaN(c)) return null;
  const u = parseTime(a.updated);
  return new Date(!Number.isNaN(u) && u > c ? u : c).toISOString();
}

/**
 * When the advisory's grace window ends, in epoch ms, or null when `created`
 * is unreadable (the advisory is then old):
 *   min(advisoryDate + GRACE_DAYS, created + GRACE_CAP_DAYS)
 * The cap closes the loophole a bare max(created, updated) would open: every
 * edit to an advisory would otherwise restart its window, so one edited weekly
 * would never fail.
 */
export function graceEndsAt(a) {
  const d = advisoryDate(a);
  if (d === null) return null;
  return Math.min(Date.parse(d) + GRACE_DAYS * DAY_MS, parseTime(a.created) + GRACE_CAP_DAYS * DAY_MS);
}

/** The state of an unwaived advisory past its grace: exactly one of three. */
export function failureState(a, waivers) {
  if (waivers.invalid.some((w) => names(w, a))) return STATE.waiverInvalid;
  if (waivers.expired.some((w) => names(w, a))) return STATE.waiverExpired;
  return STATE.pastGrace;
}

/**
 * Pure: the ABSOLUTE arm over HEAD's advisories.
 *   failing — [{advisory, state, reason?}]: judged, no valid waiver names it,
 *             and past its grace (or its date unreadable); or named by a valid
 *             waiver that does not cover its scope, whatever its grace (state
 *             `waiver invalid`, and `reason` says why)
 *   inGrace — judged, no valid waiver names it, inside its grace window (warnings)
 *   waived  — [{advisory, waiver}]: judged, covered by a valid waiver, whatever
 *             its age (a valid waiver is checked first, so its date is not needed)
 *   unusedWaivers — valid waivers that cover no advisory at HEAD, less each one
 *                   a failing advisory's `reason` names (warnings)
 *   expiredWaivers — expired waivers (warnings: they cover nothing, so an
 *                    advisory one used to cover is failing on its own)
 * An invalid waiver (waivers.problems) fires the arm on its own; an expired one does not.
 */
export function absoluteArm(head, waivers, now) {
  const failing = [];
  const inGrace = [];
  const waived = [];
  const used = new Set();
  for (const a of [...head.values()].filter((x) => isJudged(x.severity)).sort(bySeverity)) {
    const w = coveringWaiver(waivers, a);
    if (w) {
      used.add(w);
      waived.push({ advisory: a, waiver: w });
      continue;
    }
    // A valid waiver names it but was judged in a scope that does not cover
    // the advisory's at HEAD: that judgment no longer holds, so the advisory
    // fails now, as an invalid waiver's would, rather than waiting out a grace.
    const narrow = waivers.valid.find((x) => names(x, a));
    if (narrow) {
      used.add(narrow);
      failing.push({ advisory: a, state: STATE.waiverInvalid, reason: scopeReason(narrow, a) });
      continue;
    }
    const end = graceEndsAt(a);
    if (end !== null && now.getTime() <= end) {
      inGrace.push(a);
      continue;
    }
    failing.push({ advisory: a, state: failureState(a, waivers) });
  }
  return {
    failing,
    inGrace,
    waived,
    unusedWaivers: waivers.valid.filter((w) => !used.has(w)),
    expiredWaivers: waivers.expired,
    problems: waivers.problems,
    fired: failing.length > 0 || waivers.problems.length > 0,
  };
}

/**
 * The advisory's dates as a line prints them, with the age beside the date the
 * grace runs from: `published P (Nd ago)`, or `published P, reviewed R (Nd
 * ago)` when GitHub reviewed it later, then `, updated U` when an update moved
 * it; `date unreadable` when they could not be read.
 */
function dateNote(a, now) {
  if (a.dateState === "unreadable") return "date unreadable";
  if (a.dateState !== "read") return "date not read";
  const c = parseTime(a.created);
  const p = parseTime(a.published);
  const age = `(${Math.floor((now.getTime() - c) / DAY_MS)}d ago)`;
  const from = !Number.isNaN(p) && day(p) !== day(c) ? `published ${day(p)}, reviewed ${day(c)} ${age}` : `published ${day(c)} ${age}`;
  const later = advisoryDate(a).slice(0, 10);
  return later !== day(c) ? `${from}, updated ${later}` : from;
}

/**
 * A severity as a line prints it: one of npm's own words (SEVERITY_ORDER)
 * only, anything else `?`, the parser's own `unknown` included. The value
 * comes from the registry and opens a table line, and the runner trims
 * leading spaces before it matches `::command::`.
 */
export function shownSeverity(s) {
  return SEVERITY_ORDER.includes(s) ? s : "?";
}

/** An advisory's package and GHSA in an annotation, bounded as advisoryLine bounds them. */
function annotated(a) {
  return `${printable(a.module, 214)} ${printable(a.advisoryId, 200)}`;
}

/**
 * One advisory as a table line: severity, GHSA, package, state, date, then the
 * detail. `judged`, the scope a covering waiver was judged in, prints beside
 * the advisory's own scope.
 */
function advisoryLine(a, state, now, tail = "", judged = null) {
  const shown = a.nodes.slice(0, MAX_NODES_SHOWN).map((n) => printable(n, 400)).join(", ") || "?";
  const more = a.nodes.length > MAX_NODES_SHOWN ? ` (+${a.nodes.length - MAX_NODES_SHOWN} more)` : "";
  const scope = judged === null ? printable(a.scope) : `${printable(a.scope)} (waiver judged ${printable(judged)})`;
  return (
    `  ${shownSeverity(a.severity).padEnd(8)} ${printable(a.advisoryId, 200)}  ${printable(a.module, 214)}  ${state}  ${dateNote(a, now)}` +
    `  scope ${scope}  vulnerable ${printable(a.vulnerable, 2000)}  at ${shown}${more}  "${printable(a.title || "?", 200)}"${tail}`
  );
}

/** A failing line's tail: why the waiver that names it does not cover it, then when its grace ended, once it has. */
function failingTail(a, reason, now) {
  const end = graceEndsAt(a);
  const ended = end !== null && now.getTime() > end ? `  grace ended ${day(end)}` : "";
  return `${reason ? `  not covered: ${reason}` : ""}${ended}`;
}

const day = (ms) => new Date(ms).toISOString().slice(0, 10);

export const none = (rows) => (rows.length ? rows : ["  (none)"]);

/**
 * Pure verdict over the two arms. `diff` is null when the arm was skipped,
 * or when it is UNKNOWN: `diffUnknownWhy`, BASE's could-not-audit message,
 * then says why. An arm that fires
 * decides the run whatever the other is; with nothing fired, an UNKNOWN arm
 * leaves the run with no verdict, and no advisory is listed.
 */
export function decide({ diff, absolute, head, now, diffSkippedWhy, diffUnknownWhy = "", unreadableDates = [], waiversNote = "", bundled = "", gate = NPM_GATE }) {
  if (diffUnknownWhy && !absolute.fired) {
    return noVerdict(
      "unknown",
      diffUnknownWhy,
      "HEAD's audit was read and the absolute arm fired on nothing, but the diff arm, which compares HEAD's advisories with BASE's, " +
        "could not be judged, so no advisory is listed",
      gate,
    );
  }
  const judged = [...head.values()].filter((a) => isJudged(a.severity)).length;
  const lines = [
    `${gate.label}: HEAD has ${head.size} advisories (${gate.countNote}, every scope): ${judged} high/critical judged, ` +
      `${head.size - judged} moderate/low/info not judged.`,
  ];
  if (bundled) lines.push(`${gate.label}: ${bundled}`);
  if (waiversNote) lines.push(`${gate.label}: ${waiversNote}`);
  const annotations = [];
  const datesWarning = unreadableDatesWarning(unreadableDates, gate);
  if (datesWarning) {
    lines.push(datesWarning.line);
    annotations.push(datesWarning.annotation);
  }
  const diffReport = diffArmReport(diff, diffSkippedWhy, diffUnknownWhy, now, gate);
  lines.push(...diffReport.lines, ...absoluteArmLines(absolute, now, gate));
  annotations.push(...diffReport.annotations, ...absoluteArmAnnotations(absolute, now, gate));
  return renderVerdict({ diff, absolute, diffUnknownWhy, lines, annotations, gate });
}

/** The warning, as a line and an annotation, for the advisory dates that could not be read; null when there are none. */
function unreadableDatesWarning(unreadableDates, gate) {
  if (!unreadableDates.length) return null;
  const shown = unreadableDates.slice(0, 5).map(({ advisory: a, why }) => `${printable(a.advisoryId)}: ${printable(why, 200)}`);
  const more = unreadableDates.length > 5 ? `; +${unreadableDates.length - 5} more` : "";
  const msg =
    `could not read the date of ${unreadableDates.length} advisory(ies) from ${gate.dateSource} (${shown.join("; ")}${more}). ` +
    `Each counts as past its grace and is marked "date unreadable"; ${gate.unreadableNote}.`;
  return { line: `${gate.label}: WARNING — ${msg}`, annotation: `::warning title=${gate.annotationTitle}::${msg}` };
}

/** The DIFF arm's lines and annotations: what the change introduces and fixes, or why the arm was skipped or is UNKNOWN. */
function diffArmReport(diff, diffSkippedWhy, diffUnknownWhy, now, gate) {
  const lines = ["", "(a) DIFF arm — high/critical advisories this change introduces (waivers do not cover this arm):"];
  const annotations = [];
  if (diffUnknownWhy) {
    const msg = `${diffUnknownWhy}; this arm was not judged`;
    lines.push(`  UNKNOWN: ${msg}.`);
    annotations.push(`::warning title=${gate.annotationTitle} (diff arm)::${msg}`);
    return { lines, annotations };
  }
  if (diff === null) {
    lines.push(`  skipped: ${diffSkippedWhy}`);
    return { lines, annotations };
  }
  lines.push(`  introduced: ${diff.introduced.length}`, ...none(diff.introduced.map((a) => advisoryLine(a, STATE.newAtHead, now))));
  lines.push(`  fixed by this change: ${diff.fixed.length}`, ...none(diff.fixed.map((a) => advisoryLine(a, "fixed at HEAD", now))));
  for (const a of diff.introduced) {
    annotations.push(
      `::error title=${gate.annotationTitle} (diff arm)::${annotated(a)} ${shownSeverity(a.severity)} (${dateNote(a, now)}): ${STATE.newAtHead}; vulnerable ${printable(a.vulnerable, 2000)}`,
    );
  }
  return { lines, annotations };
}

/** The ABSOLUTE arm's lines: what fails, the waiver problems, the expired waivers, what is waived and what is in grace. */
function absoluteArmLines(absolute, now, gate) {
  const lines = [
    "",
    `(b) ABSOLUTE arm — high/critical advisories past their grace (${GRACE_DAYS} days from the later of published and updated, ` +
      `at most ${GRACE_CAP_DAYS} from published; an advisory GitHub reviewed after publishing it counts as published at its review) ` +
      "with no valid waiver:",
  ];
  lines.push(
    `  failing: ${absolute.failing.length}`,
    ...none(absolute.failing.map(({ advisory: a, state, reason }) => advisoryLine(a, state, now, failingTail(a, reason, now)))),
  );
  lines.push(`  waiver problems: ${absolute.problems.length}`, ...none(absolute.problems.map((p) => `  ${p}`)));
  lines.push(
    `  expired waivers (warning only; they cover nothing): ${absolute.expiredWaivers.length}`,
    ...absolute.expiredWaivers.map((w) => `  ${printable(w.ghsa)} ${printable(w.package, 214)} expired ${w.expires}, owner ${owner(w)}`),
  );
  lines.push(
    `  waived: ${absolute.waived.length}${gate.readsWaivedDates ? "" : " (a waived advisory's date is not read: a valid waiver covers it whatever its age)"}`,
    ...none(
      absolute.waived.map(({ advisory: a, waiver: w }) =>
        advisoryLine(a, `waived until ${w.expires} (${daysLeft(w, now)}d left), owner ${owner(w)}`, now, `  reason: ${printable(w.reason, 300)}`, w.scope),
      ),
    ),
  );
  lines.push(
    `  in the grace window (warning only): ${absolute.inGrace.length}`,
    ...none(absolute.inGrace.map((a) => advisoryLine(a, `in grace until ${day(graceEndsAt(a))}`, now))),
  );
  return lines;
}

/** The ABSOLUTE arm's annotations: an error per failure and per invalid waiver, then its warnings. */
function absoluteArmAnnotations(absolute, now, gate) {
  const annotations = [];
  for (const { advisory: a, state, reason } of absolute.failing) {
    const why = reason ? ` (not covered: ${reason})` : "";
    annotations.push(
      `::error title=${gate.annotationTitle} (absolute arm)::${annotated(a)} ${shownSeverity(a.severity)} (${dateNote(a, now)}): ${state}${why}; vulnerable ${printable(a.vulnerable, 2000)}`,
    );
  }
  for (const p of absolute.problems) annotations.push(`::error title=${gate.annotationTitle} (absolute arm)::waiver invalid: ${p}`);
  for (const a of absolute.inGrace) {
    const left = Math.max(0, Math.ceil((graceEndsAt(a) - now.getTime()) / DAY_MS));
    annotations.push(
      `::warning title=${gate.annotationTitle}::${shownSeverity(a.severity)} ${printable(a.advisoryId, 200)} in ${printable(a.module, 214)} fails this gate in ${left} day(s) unless fixed or waived (${dateNote(a, now)})`,
    );
  }
  for (const w of absolute.unusedWaivers) {
    annotations.push(`::warning title=${gate.annotationTitle}::waiver ${w.ghsa} (${w.package}, owner ${owner(w)}) covers no advisory at HEAD; delete it from ${gate.waiversFile}`);
  }
  for (const w of absolute.expiredWaivers) {
    const still = absolute.failing.some(({ advisory: a }) => names(w, a));
    annotations.push(
      `::warning title=${gate.annotationTitle}::waiver ${w.ghsa} (${w.package}, owner ${owner(w)}) EXPIRED on ${w.expires} and covers nothing; ` +
        (still ? "the advisory it covered fails this run. Land the fix, or renew the waiver with a new expiry" : `delete it from ${gate.waiversFile}`),
    );
  }
  for (const { waiver: w } of absolute.waived) {
    const left = daysLeft(w, now);
    if (left <= WAIVER_SOON_DAYS) {
      annotations.push(`::warning title=${gate.annotationTitle}::waiver ${w.ghsa} (${w.package}) expires ${w.expires}, in ${left} day(s); owner ${owner(w)}: land the fix or renew it`);
    }
  }
  return annotations;
}

/** The verdict over the arms that fired, with its closing lines, and the exit code: the renderer decide() ends in. */
function renderVerdict({ diff, absolute, diffUnknownWhy, lines, annotations, gate }) {
  const diffFired = diff !== null && diff.fired;
  const fired = [diffFired && "diff", absolute.fired && "absolute"].filter(Boolean);
  lines.push("");
  if (!fired.length) {
    lines.push("PASS: neither arm fired.");
    return { exitCode: EXIT.pass, verdict: "pass", fired, lines, annotations, diff, absolute };
  }
  const exitCode = fired.length === 2 ? EXIT.both : diffFired ? EXIT.diff : EXIT.absolute;
  lines.push(
    `FAIL: arm(s) fired: ${fired.join(", ")} (exit ${exitCode}).`,
    `Fix: ${gate.remedyText} ` +
      `Until that fix lands, a waiver in ${gate.waiversFile} may own the advisory for at most ${WAIVER_MAX_DAYS} days: ` +
      "it names the plan and phase that fix it, and the scope it was judged in. A waiver does not cover the diff arm.",
  );
  if (diffUnknownWhy) {
    lines.push("The diff arm was not judged (UNKNOWN, above): with these fixed, the run has no verdict until the BASE audit can be read.");
  }
  return { exitCode, verdict: fired.join("+"), fired, lines, annotations, diff, absolute };
}

/** Each date read is bounded; a GHSA is tried twice, with a pause between. */
export const DATE_TIMEOUT_MS = 20 * 1000;

export const DATE_RETRY_DELAY_MS = 3 * 1000;

const DATE_CONCURRENCY = 6;

export function timeoutSignal(ms) {
  return typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(ms) : undefined;
}

/**
 * What a gate reads from one advisory of GitHub's API (a `/advisories/<GHSA>`
 * body, or an item of the list): { severity, title, created, published,
 * reviewed, updated }, with `withdrawn: true` when GitHub withdrew it, or a
 * string saying why it cannot be read. severity is
 * one of SEVERITY_ORDER's words (GitHub's `medium` is npm's `moderate`), or
 * `unknown`, which is judged. published = published_at, reviewed =
 * github_reviewed_at (null when absent or unreadable), updated = updated_at,
 * and created = the later of published and reviewed, the date the grace runs
 * from (the npm gate's header says why). A github_reviewed_at that cannot be
 * read is ignored, which can only shorten the grace.
 */
export function advisoryFacts(body) {
  if (Number.isNaN(parseTime(body.published_at))) return "the answer has no readable published_at";
  const reviewed = parseTime(body.github_reviewed_at);
  const severity = body.severity === "medium" ? "moderate" : body.severity;
  return {
    severity: SEVERITY_ORDER.includes(severity) ? severity : "unknown",
    title: typeof body.summary === "string" ? body.summary : "",
    created: !Number.isNaN(reviewed) && reviewed > parseTime(body.published_at) ? body.github_reviewed_at : body.published_at,
    published: body.published_at,
    reviewed: Number.isNaN(reviewed) ? null : body.github_reviewed_at,
    updated: typeof body.updated_at === "string" ? body.updated_at : null,
    ...(body.withdrawn_at ? { withdrawn: true } : {}),
  };
}

/**
 * GET a JSON object from `url`, tried twice, and return `pick(body)`; a string
 * from `pick` is the reason the body does not answer. Returns { unreadable:
 * "<why>" } when neither attempt answers, with `answered: true` when the last
 * one was answered but holds no such record (a 404, or a body `pick` refused),
 * which a re-run does not change. A RunOutOfTime (the run budget spent
 * before a request or a pause) is thrown on. Never prints a header: the token
 * is in `headers`.
 */
export async function readTwice(url, { fetch, headers, pause = () => {}, timeoutMs = DATE_TIMEOUT_MS }, pick) {
  let why = "not tried";
  let answered = false;
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (attempt > 1) await pause();
    answered = false;
    try {
      const res = await fetch(url, { headers, signal: timeoutSignal(timeoutMs) });
      if (!res.ok) {
        why = httpFailure(res);
        answered = res.status === 404;
        // Drain the body so the connection is released; its text is not printed.
        await res.text?.().catch(() => "");
        continue;
      }
      const body = await res.json();
      const picked = isObject(body) ? pick(body) : "the answer is not a JSON object";
      if (typeof picked !== "string") return picked;
      why = picked;
      answered = true;
    } catch (e) {
      if (e instanceof RunOutOfTime) throw e;
      why = failedRequest(e, timeoutMs);
    }
  }
  return answered ? { unreadable: why, answered } : { unreadable: why };
}

/** Read one advisory's facts (advisoryFacts) from GitHub's global advisory API, or { unreadable: "<why>" }. */
export function readAdvisory(ghsa, io) {
  return readTwice(`${ADVISORY_API}${ghsa}`, io, (body) =>
    typeof body.ghsa_id === "string" && body.ghsa_id.toLowerCase() === ghsa.toLowerCase() ? advisoryFacts(body) : "the answer is not this advisory",
  );
}

/** readAdvisory's dates alone: { created, published, reviewed, updated } or { unreadable: "<why>" }. */
export async function readAdvisoryDate(ghsa, io) {
  const facts = await readAdvisory(ghsa, io);
  if (facts.unreadable !== undefined) return { unreadable: facts.unreadable };
  const { created, published, reviewed, updated } = facts;
  return { created, published, reviewed, updated };
}

/** More pages than this is not an answer the gate reads as whole. */
const MAX_AFFECTING_PAGES = 20;

/**
 * Every advisory GitHub lists against any of `affects` (`name@version` strings) in
 * `ecosystem`, withdrawn ones left out, following the list's `next` links to the
 * last page. One attempt: throws AuditUnreadable when it cannot be read whole.
 */
export async function affectingPages(ecosystem, affects, { fetch, headers, timeoutMs }) {
  const found = [];
  let url = `${AFFECTING_API}${new URLSearchParams({ ecosystem, affects: affects.join(","), per_page: "100" })}`;
  for (let page = 1; url; page++) {
    if (page > MAX_AFFECTING_PAGES) throw new AuditUnreadable(`more than ${MAX_AFFECTING_PAGES} pages`);
    const res = await fetch(url, { headers, signal: timeoutSignal(timeoutMs) });
    if (!res.ok) {
      const status = httpFailure(res);
      // Drain the body so the connection is released; its text is not printed.
      await res.text?.().catch(() => "");
      throw new AuditUnreadable(status);
    }
    const body = await res.json();
    if (!Array.isArray(body) || !body.every((a) => isObject(a) && typeof a.ghsa_id === "string" && GHSA_RE.test(a.ghsa_id))) {
      throw new AuditUnreadable("the answer is not a list of advisories");
    }
    found.push(...body.filter((a) => !a.withdrawn_at));
    url = nextPage(res.headers?.get?.("link"));
  }
  return found;
}

/**
 * The `next` URL of a Link header, or null on the last page. A header that
 * names a next page in a form this does not read is refused, not taken for the
 * last page. The token goes with the request, so only this endpoint's own URL
 * is followed.
 */
function nextPage(link) {
  const next = /<([^>]*)>\s*;\s*rel="next"/.exec(link ?? "")?.[1];
  if (next === undefined) {
    if (/\brel\s*=[^,]*\bnext\b/i.test(link ?? "")) throw new AuditUnreadable("the Link header names a next page in a form the gate does not read");
    return null;
  }
  if (!next.startsWith(AFFECTING_API)) throw new AuditUnreadable("the next page is not on the advisories endpoint");
  return next;
}

/** An HTTP refusal, as a reason prints it. */
export function httpFailure(res) {
  return `HTTP ${res.status}${res.headers?.get?.("x-ratelimit-remaining") === "0" ? " (rate limit exhausted)" : ""}`;
}

/** A request that threw, as a reason prints it. */
export function failedRequest(e, timeoutMs) {
  return e?.name === "TimeoutError" || e?.name === "AbortError"
    ? `no answer within ${Math.round(timeoutMs / 1000)} s`
    : `request failed (${printable(e?.cause?.code ?? e?.message ?? e, 120)})`;
}

/** Read each GHSA once (deduplicated), a few at a time. Returns Map<GHSA, result>. */
export async function readAdvisoryDates(ghsas, readOne, concurrency = DATE_CONCURRENCY) {
  const unique = [...new Set(ghsas)];
  const out = new Map();
  let next = 0;
  const worker = async () => {
    while (next < unique.length) {
      const g = unique[next++];
      out.set(g, await readOne(g));
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, unique.length) }, worker));
  return out;
}

/** GitHub's REST headers, the token only when it is set. */
export function githubHeaders(env, gate = NPM_GATE) {
  const headers = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": gate.label };
  if (env.GITHUB_TOKEN) headers.Authorization = `Bearer ${env.GITHUB_TOKEN}`;
  return headers;
}

/** The real date reader. */
export function makeDateReader({ fetch, env, pause }) {
  return (ghsa) => readAdvisoryDate(ghsa, { fetch, headers: githubHeaders(env), pause });
}

/** A run with no verdict: `message` says why, and `judged` what was judged and why no advisory is listed. */
export function noVerdict(verdict, message, judged = "the tree was not judged, and no advisory is listed because none was read", gate = NPM_GATE) {
  return {
    exitCode: EXIT.noVerdict,
    verdict,
    fired: [],
    lines: [`${gate.label}: FAIL (no verdict) — ${message}. This is not a clean result: ${judged}.`],
    annotations: [`::error title=${gate.annotationTitle}::${message}`],
  };
}

const ZERO_SHA = /^0+$/;

/**
 * How far the shallow history below HEAD is deepened, step by step, before
 * the whole history is fetched: a push of a few commits, or a PR base that
 * moved past the merge ref's first parent, is reached by the first step, and
 * an unshallow (the whole history below the commits it names) is the last
 * resort.
 */
export const DEEPEN_STEPS = Object.freeze([50, 1000]);

/**
 * Decide BASE for a CI run, with git injected:
 *   git.revParse(rev)             -> sha | null
 *   git.remoteTip(ref)            -> the sha `ref` names on origin | null
 *   git.fetch(shas, {depth?, deepen?, refetch?}) -> boolean
 *        every item is a full commit sha: makeRealGit's fetch throws on
 *        anything else, a refspec included. depth: N holds N commits from
 *        each sha, and a sha already held is left out unless `refetch`, since
 *        git cuts a held commit's history back to the depth. The cut reaches
 *        a held commit inside the depth too: a depth-2 fetch of main's tip
 *        when the tip is HEAD's child makes HEAD a boundary commit, so HEAD^
 *        then costs a deepen step (measured, git 2.53.0); deepen: N holds
 *        N more commits below the shallow boundary; depth "unshallow" holds
 *        the whole history below the shas. On a clone that is not shallow, a
 *        depth fetch holds the shas' whole history, and a deepen or an
 *        unshallow fetches nothing.
 *   git.isShallow()               -> boolean
 *   git.mergeBase(a, b)           -> sha | null
 *   git.isAncestor(a, b)          -> boolean
 * A read's null or false is git's own negative answer, and a git that failed
 * throws (makeRealGit). A fetch's false means git ran and failed, and it ends
 * the run with no verdict (a plain Error, exit 1) rather than reading as
 * history that does not reach BASE; only the push's `before` fetch takes its
 * false as an answer (branchBase says why).
 * ctx = { eventName, ref, prBaseSha, prHeadSha, before }: one of the events
 * the gate's workflow runs on (pull_request, a push to main, schedule),
 * with each sha that is present 40 lowercase hex characters. Returns
 * { base, how }, with base null for a `schedule` run (no change to compare);
 * throws GateUsageError for any other event or ref, for a malformed sha, or
 * when no BASE can be determined.
 */
export function resolveBase(ctx, git, log = () => {}, gate = NPM_GATE) {
  if (ctx.eventName === "schedule") {
    return {
      base: null,
      how: "a schedule run has no change to compare: it judges the tree as it stands, so the diff arm is skipped and only the absolute arm runs.",
    };
  }
  // No trigger of the workflow produces any other event or ref: a BASE for one
  // would be a guess no run has tested, so it is refused rather than made.
  if (ctx.eventName !== "pull_request" && !(ctx.eventName === "push" && ctx.ref === MAIN_PUSH_REF)) {
    throw new GateUsageError(
      `this gate runs on pull_request, a push to main and schedule (${gate.workflowFile}); ` +
        `${printable(ctx.eventName ?? "an unnamed event")} on ${printable(ctx.ref ?? "no ref")} is none of them`,
    );
  }
  checkEventShas(ctx);
  const head = git.revParse("HEAD");
  if (!head) throw new GateUsageError("HEAD does not resolve");
  // HEAD and its parents: enough for a PR merge commit, whose parents are the
  // base tip and the PR head, and for a single-commit push. `refetch`: HEAD is
  // already present (at depth 1), and this fetch exists to deepen it.
  if (!git.fetch([head], { depth: 2, refetch: true })) throw new Error(`git fetch of HEAD ${head} and its parents failed`);
  const deep = makeDeepener(git, head, log, gate);
  if (ctx.eventName === "pull_request") return prBase(ctx, git, deep, log, gate);
  return branchBase(ctx, git, head, deep, log, gate);
}

/** Refuse an event sha that is present but not a full lowercase commit sha. A new branch's all-zero `before` is one. */
function checkEventShas(ctx) {
  const shas = [
    ["PR_BASE_SHA", ctx.prBaseSha],
    ["PR_HEAD_SHA", ctx.prHeadSha],
    ["PUSH_BEFORE", ctx.before],
  ];
  for (const [name, value] of shas) {
    if (value === undefined || value === null || value === "") continue;
    if (typeof value !== "string" || !SHA_RE.test(value)) {
      throw new GateUsageError(`${name} ${printable(value)} is not a full commit sha (40 lowercase hex characters)`);
    }
  }
}

/**
 * resolveBase's deepening, shared by its paths so that each step runs at most
 * once per run: the shallow history is deepened by each of DEEPEN_STEPS, then
 * unshallowed, only while the clone is still shallow. A multi-commit push puts
 * `before` below HEAD^, and the whole history for every such push would cost
 * each one a full clone. deepened(probe, tips) is probe()'s answer, asked
 * again after each step until it answers or the history is whole, each step
 * fetching HEAD and `tips`; mergeBase(other, tips) is HEAD's merge-base with
 * `other`, found that way. A step whose fetch fails throws: the history that
 * fetch would have brought could reach BASE, so no answer is read from it.
 */
function makeDeepener(git, head, log, gate) {
  let step = 0;
  const deepenOnce = (tips) => {
    if (step > DEEPEN_STEPS.length || !git.isShallow()) return false;
    const shas = [head, ...tips];
    if (step < DEEPEN_STEPS.length) {
      const n = DEEPEN_STEPS[step++];
      log(`${gate.label}: the shallow history does not reach the comparison point; deepening it by ${n} commits.`);
      if (!git.fetch(shas, { deepen: n })) throw new Error(`git fetch --deepen=${n} failed`);
    } else {
      step++;
      log(`${gate.label}: deepening by ${DEEPEN_STEPS.join(" and ")} commits did not reach the comparison point; unshallowing.`);
      if (!git.fetch(shas, { depth: "unshallow" })) throw new Error("git fetch --unshallow failed");
    }
    return true;
  };
  const deepened = (probe, tips) => {
    let answer = probe();
    while (!answer && deepenOnce(tips)) answer = probe();
    return answer;
  };
  return { deepened, mergeBase: (other, tips) => deepened(() => git.mergeBase(head, other), tips) };
}

/**
 * BASE for a pull_request run. HEAD is GitHub's merge commit for the PR, so
 * when its second parent is the PR head, BASE is its first parent: the base
 * branch's tip the PR was merged onto, held since HEAD's depth-2 fetch, which
 * can be newer than the event's base sha. Otherwise BASE is HEAD's merge-base
 * with the event's base sha.
 */
function prBase(ctx, git, deep, log, gate) {
  if (ctx.prHeadSha) {
    const second = git.revParse("HEAD^2");
    const first = second === ctx.prHeadSha ? git.revParse("HEAD^1") : null;
    if (first) {
      const payload = ctx.prBaseSha && ctx.prBaseSha !== first ? `; the event's base sha is ${ctx.prBaseSha}` : "";
      return { base: first, how: `HEAD^1 ${first}, the first parent of the merge commit whose second parent is the PR head${payload}` };
    }
    const why = second === ctx.prHeadSha ? "HEAD^1 does not resolve" : `HEAD^2 is ${second ?? "absent"}, not the PR head ${ctx.prHeadSha}`;
    log(`${gate.label}: BASE is not HEAD^1: ${why}; using the merge-base with the PR base.`);
  }
  if (!ctx.prBaseSha) throw new GateUsageError("pull_request event without a base sha");
  if (!git.fetch([ctx.prBaseSha], { depth: 1 })) throw new Error(`git fetch of the PR base ${ctx.prBaseSha} failed`);
  const m = deep.mergeBase(ctx.prBaseSha, [ctx.prBaseSha]);
  if (!m) throw new GateUsageError(`no merge-base between HEAD and PR base ${ctx.prBaseSha}`);
  return { base: m, how: `merge-base of HEAD with PR base ${ctx.prBaseSha}` };
}

/**
 * BASE for a push to main: the push's `before` when HEAD descends from it;
 * otherwise HEAD's merge-base with origin's main, and HEAD^ when that
 * merge-base is HEAD itself or cannot be found.
 */
function branchBase(ctx, git, head, deep, log, gate) {
  const before = ctx.before ?? "";
  if (before && !ZERO_SHA.test(before)) {
    // The one fetch whose false is an answer, not an error. After a force
    // push origin may no longer serve `before`, and git fetch exits 128 both
    // for that and for a transport failure, so its exit code cannot tell them
    // apart. An origin that cannot be reached fails the very next git command
    // too, mainMergeBase's ls-remote, which exits 128 and throws; only a
    // failure that has cleared by then reads as `before` gone, as after a
    // force push. So the fetch is tried once more first, at once: a failure
    // that clears before the ls-remote clears for that retry too, which meets
    // origin when the ls-remote would. A pause before it would only give an
    // outage still on at that moment time to end: such a run now ends at the
    // ls-remote with no verdict, which is not a wrong BASE.
    if (git.fetch([before], { depth: 1 }) || git.fetch([before], { depth: 1 })) {
      if (deep.deepened(() => git.isAncestor(before, head), [before])) return { base: before, how: `push 'before' ${before}` };
      log(`${gate.label}: push 'before' ${before} is not an ancestor of HEAD (force push?); using merge-base with main.`);
    } else {
      log(`${gate.label}: push 'before' ${before} could not be fetched, twice; using merge-base with main.`);
    }
  }
  const main = mainMergeBase(git, deep);
  if (main.base && main.base !== head) return { base: main.base, how: main.how };
  return headParentBase(git, deep, log, gate);
}

/**
 * HEAD's merge-base with main as origin has it now: the tip is read with
 * `git ls-remote` and fetched by its sha. Returns { base, how }, base null
 * when there is no merge-base or origin has no refs/heads/main. A failed
 * ls-remote throws (makeRealGit), and so does a
 * failed fetch of the tip: origin has just named that sha, so its fetch
 * failing is an error, not an answer. When the tip is HEAD's child, that
 * fetch cuts HEAD's own history back (resolveBase's git contract), so the
 * HEAD^ read after it costs one deepen step.
 */
function mainMergeBase(git, deep) {
  const tip = git.remoteTip("refs/heads/main");
  if (!tip) return { base: null, how: "origin has no refs/heads/main" };
  if (!git.fetch([tip], { depth: 2 })) throw new Error(`git fetch of origin/main ${tip} failed`);
  return { base: deep.mergeBase(tip, [tip]), how: `merge-base of HEAD with origin/main ${tip}` };
}

/** A push's LAST RESORT, HEAD^, with a warning. */
function headParentBase(git, deep, log, gate) {
  const parent = deep.deepened(() => git.revParse("HEAD^"), []);
  if (!parent) throw new GateUsageError("UNKNOWN BASE: no usable before, no merge-base with main, no HEAD^");
  log(
    `::warning title=${gate.annotationTitle}::BASE fell back to HEAD^ (no usable push 'before' and no merge-base with main below HEAD). ` +
      "Only the LAST commit's dependency changes are compared by the diff arm.",
  );
  return { base: parent, how: "HEAD^ (LAST RESORT)" };
}

/**
 * Bounds on the gate's child processes, so a hang ends the gate's own run
 * with no verdict (exit 1, never a pass): each git call is killed at
 * GIT_TIMEOUT_MS, and each audit attempt at the bound its gate sets. A git call
 * killed at its bound throws, whichever git operation it was; a timed-out
 * audit is unreadable and retried as often as its gate says. Those
 * bounds alone do not keep the run inside the job's timeout-minutes, and a
 * job killed there concludes `cancelled`, which coord's main baseline does
 * not count as red. So the gate ends itself first, red: once RUN_BUDGET_MS is
 * spent budgeted() starts nothing more, and it kills each child at the
 * smaller of its bound and the time left.
 */
const GIT_TIMEOUT_MS = 3 * 60 * 1000;

export const GIT_SPAWN_OPTIONS = Object.freeze({ encoding: "utf8", maxBuffer: 256 * 1024 * 1024, timeout: GIT_TIMEOUT_MS, killSignal: "SIGKILL" });

/** Run git under GIT_SPAWN_OPTIONS. `spawn` is injectable for tests. */
export function gitRun(args, opts = {}, spawn = spawnSync) {
  return spawn("git", args, { ...GIT_SPAWN_OPTIONS, ...opts });
}

/**
 * Why a git run failed, for an error message: the error that kept it from
 * running, the signal that killed it, or its exit status and stderr (its
 * status alone when stderr is empty).
 */
function gitFailure(r) {
  if (r.error) return String(r.error.message ?? r.error);
  if (r.signal) return `killed by ${r.signal}`;
  const stderr = printable(String(r.stderr ?? "").trim(), 400);
  return stderr ? `exit ${r.status}: ${stderr}` : `exit ${r.status}`;
}

/**
 * Whether a git that ran to its exit (`r`: neither unrun nor killed) gave
 * `negative`, the exit status its command answers no with, rather than 0.
 * Any other status is not an answer, and throws `<what> failed`: 128 is
 * git's error exit (a commit not held, origin unreachable, no repository).
 */
function isNegative(r, negative, what) {
  if (r.status === 0) return false;
  if (r.status === negative) return true;
  throw new Error(`${what} failed: ${gitFailure(r)}`);
}

/**
 * The commit `rev` names, or null when it names none (git's exit 1). A git
 * that did not run, was killed (a timeout, say), or exited any other way (128
 * outside a repository) is not "no such revision": it throws. `spawn` is
 * injectable for tests.
 */
export function gitResolveRev(rev, spawn = spawnSync) {
  const r = gitRun(["rev-parse", "--verify", "--quiet", `${rev}^{commit}`], {}, spawn);
  if (r.error || r.signal) throw new Error(`git rev-parse ${rev} failed: ${gitFailure(r)}`);
  return isNegative(r, 1, `git rev-parse ${rev}`) ? null : r.stdout.trim();
}

/**
 * `path` (repo-relative, whatever the cwd: `--full-tree` and `rev:path` both
 * read from the root) at `rev`, or null when `rev` has no such path. Absence
 * is read from `git ls-tree` (exit 0 with no output), so any other git
 * failure throws: an error is UNKNOWN, never "no lock at BASE".
 */
export function gitReadFile(rev, path, spawn = spawnSync) {
  const ls = gitRun(["ls-tree", "--full-tree", "-z", rev, "--", path], {}, spawn);
  if (ls.error || ls.status !== 0) throw new Error(`git ls-tree ${rev} -- ${path} failed: ${gitFailure(ls)}`);
  if (!ls.stdout) return null;
  const show = gitRun(["show", `${rev}:${path}`], {}, spawn);
  if (show.error || show.status !== 0) throw new Error(`git show ${rev}:${path} failed: ${gitFailure(show)}`);
  return show.stdout;
}

/**
 * resolveBase's git operations, every one through gitRun. `spawn` is
 * injectable for tests. A read takes only its command's answers: exit 0, or
 * the status it answers no with (merge-base and merge-base --is-ancestor 1,
 * rev-parse --verify --quiet 1, ls-remote --exit-code 2), which reads as null
 * or false. A git that did not run, was killed (at its timeout, or by any
 * other signal), or ran and exited with any other status is not a negative
 * answer: it throws, so the run ends with no verdict instead of falling back
 * to a weaker BASE. A fetch answers true or false (gitFetch), and resolveBase
 * decides what its false means; git's own words from a fetch go to `log`
 * (relayGitOutput). No git child inherits the job's stdout or stderr: every
 * byte git prints reaches the log through main()'s logLine(), or not at all.
 */
export function makeRealGit(spawn = spawnSync, log = () => {}, gate = NPM_GATE) {
  // Every command: a git that did not run or was killed throws here.
  const run = (args, opts = {}) => {
    const r = gitRun(args, opts, spawn);
    if (r.error || r.signal) throw new Error(`git ${args[0]} failed: ${gitFailure(r)}`);
    return r;
  };
  const git = {
    revParse: (rev) => gitResolveRev(rev, spawn),
    isShallow: () => gitIsShallow(run),
    fetch: (shas, opts) => gitFetch(run, () => git.isShallow(), log, shas, opts, gate),
    remoteTip: (ref) => gitRemoteTip(run, ref),
    mergeBase(a, b) {
      const r = run(["merge-base", a, b]);
      return isNegative(r, 1, "git merge-base") ? null : r.stdout.trim();
    },
    isAncestor: (a, b) => !isNegative(run(["merge-base", "--is-ancestor", a, b]), 1, "git merge-base --is-ancestor"),
  };
  return git;
}

/** Whether the clone is shallow: git's own `true` or `false`, and nothing else is an answer. */
function gitIsShallow(run) {
  const r = run(["rev-parse", "--is-shallow-repository"]);
  if (r.status !== 0) throw new Error(`git rev-parse --is-shallow-repository failed: ${gitFailure(r)}`);
  const out = String(r.stdout ?? "").replace(/\r?\n$/, "");
  if (out !== "true" && out !== "false") throw new Error(`git rev-parse --is-shallow-repository printed ${printable(JSON.stringify(out))}, not true or false`);
  return out === "true";
}

/**
 * makeRealGit's fetch: `shas`, full commit shas only, from origin with no
 * tags. Anything else, a refspec included, throws before git runs, as does an
 * empty list. True when git fetch exits 0, or when there is nothing to fetch;
 * a git that fails while reading which shas are held throws. What git fetch
 * prints goes to `log`, so a false comes with git's reason for it.
 */
function gitFetch(run, isShallow, log, shas, { depth, deepen, refetch = false }, gate) {
  if (!Array.isArray(shas) || !shas.length) throw new Error("git fetch: no commit to fetch");
  const bad = shas.find((s) => typeof s !== "string" || !SHA_RE.test(s));
  if (bad !== undefined) throw new Error(`git fetch: ${printable(bad)} is not a full commit sha; the gate fetches commits by sha only`);
  // A --depth fetch of a commit that is already present RE-TRUNCATES its
  // history (measured: fetching main == HEAD at depth 1 dropped HEAD^), so a
  // sha we already hold is never re-fetched with a depth. A deepen or an
  // unshallow only adds history below what is held (measured: --deepen=50
  // naming a held HEAD kept HEAD^), so it keeps every tip it is given.
  const relative = deepen !== undefined || depth === "unshallow";
  if (!relative && !refetch) {
    // Held is read from `rev-parse --verify --quiet`, which answers 0 (held) or
    // 1 (not held) and fails any other way. Not `cat-file -e`: under the
    // ^{commit} peel it exits 128 for a commit not held, as for a git error
    // (measured, git 2.53.0), and a held commit misread as absent would go to
    // the depth fetch that cuts its history back.
    shas = shas.filter((s) => isNegative(run(["rev-parse", "--verify", "--quiet", `${s}^{commit}`]), 1, `git rev-parse ${s}`));
    if (!shas.length) return true;
  }
  const args = ["fetch", "--no-tags", "--quiet"];
  // History flags only on an already-shallow clone: --depth on a full
  // clone would MAKE it shallow, and a full clone has nothing to deepen.
  if (isShallow()) args.push(depth === "unshallow" ? "--unshallow" : deepen !== undefined ? `--deepen=${deepen}` : `--depth=${depth}`);
  else if (relative) return true;
  const r = run([...args, "origin", ...shas], { stdio: ["ignore", "pipe", "pipe"] });
  relayGitOutput(log, gate, "git fetch", r.stdout, r.stderr);
  return r.status === 0;
}

/**
 * What a git command printed, one log line per line of it, each behind a
 * prefix and through printable(): no line of git's can start a physical line,
 * where `::` would begin a workflow command, and main() prints each through
 * logLine() like every other line.
 */
function relayGitOutput(log, gate, what, ...texts) {
  for (const text of texts) {
    for (const line of String(text ?? "").split(/\r?\n/)) {
      if (line.trim()) log(`${gate.label}: ${what} said: ${printable(line, 400)}`);
    }
  }
}

/**
 * The sha `ref` names on origin, from `git ls-remote --exit-code`: the line
 * whose ref is exactly `ref`, since ls-remote matches its pattern against the
 * tail of every ref (`refs/heads/main` also lists `refs/x/refs/heads/main`).
 * Null when git exits 2 (no such ref) or lists no exact line; throws when git
 * did not run, was killed or exited any other way (128: origin unreachable),
 * or that line's sha is not a full sha.
 */
function gitRemoteTip(run, ref) {
  // stderr is captured, not inherited: a failure quotes it (gitFailure), through the error line.
  const r = run(["ls-remote", "--exit-code", "origin", ref], { stdio: ["ignore", "pipe", "pipe"] });
  if (isNegative(r, 2, "git ls-remote")) return null;
  for (const line of String(r.stdout ?? "").split("\n")) {
    const [sha, name] = line.replace(/\r$/, "").split("\t");
    if (name !== ref) continue;
    if (!SHA_RE.test(sha)) throw new Error(`git ls-remote: origin's ${ref} is ${printable(sha)}, not a full commit sha`);
    return sha;
  }
  return null;
}

/** Wait `ms` without blocking the event loop. */
export function sleepMs(ms) {
  return new Promise((done) => setTimeout(done, ms));
}

/**
 * The whole run's budget, counted from main()'s start. Once it is spent, no
 * git or npm child, retry pause or advisory date read starts, and a child
 * still running is killed; a run cut short that way ends with RunOutOfTime,
 * no verdict (exit 1, red). A date read already in flight keeps its own
 * DATE_TIMEOUT_MS bound. The workflow's timeout-minutes sits above the
 * budget, and the workflow says why.
 */
export const RUN_BUDGET_MS = 20 * 60 * 1000;

/**
 * A deadline `budgetMs` after `clock()` now: left() is the time remaining;
 * spent(what) is the RunOutOfTime that says the budget ran out before `what`;
 * check(what) throws it once no time is left; cap(ms) is the most of `ms`
 * that fits, a whole number of milliseconds and at least 1 (a spawnSync
 * timeout of 0 is no timeout at all).
 */
export function makeDeadline(clock, budgetMs = RUN_BUDGET_MS) {
  const end = clock() + budgetMs;
  const minutes = budgetMs / 60000;
  const budget = Number.isInteger(minutes) ? `${minutes}-minute` : `${budgetMs} ms`;
  const deadline = {
    left: () => end - clock(),
    spent: (what) => new RunOutOfTime(`the gate's ${budget} run budget ran out before ${what}; no verdict`),
    check(what) {
      if (deadline.left() <= 0) throw deadline.spent(what);
    },
    cap: (ms) => Math.max(1, Math.floor(Math.min(ms, deadline.left()))),
  };
  return deadline;
}

/**
 * `prims` with every child, pause and date read held inside `deadline`: none
 * starts once the budget is spent (RunOutOfTime), and each child is killed at
 * the smaller of its own timeout and the time left. A child killed at the
 * time left (a timeout the budget set below its own) throws RunOutOfTime, as
 * does a child that was killed or did not run once the budget is spent;
 * every other child is returned unchanged.
 */
export function budgeted(prims, deadline, gate = NPM_GATE) {
  return {
    ...prims,
    spawn(cmd, args = [], opts = {}) {
      // npm's Windows command is one string (auditCommand): it is named, never printed.
      const what = cmd === "git" ? `git ${args[0]}` : gate.auditName;
      deadline.check(what);
      const own = opts.timeout ?? RUN_BUDGET_MS;
      const timeout = deadline.cap(own);
      const r = prims.spawn(cmd, args, { ...opts, timeout });
      // spawnSync times its child on libuv's monotonic clock, not on clock(),
      // so clock() can still read short of the end when the budget's kill
      // comes: a timeout kill at a cut timeout is the budget's all the same.
      if (timeout < own && r.error?.code === "ETIMEDOUT") throw deadline.spent(`${what} finished`);
      if (r.error || r.signal) deadline.check(`${what} finished`);
      return r;
    },
    sleep(ms) {
      deadline.check("a retry pause");
      return prims.sleep(deadline.cap(ms));
    },
    fetch(url, init) {
      deadline.check("a GitHub advisory read");
      return prims.fetch(url, init);
    },
  };
}

/**
 * The primitives main() and realDeps() build on: `spawn` (every git and npm
 * child), `sleep` (the retry pauses), `env` (the process environment),
 * `write` (stdout), `fetch` (the advisory dates), `readLocal` (the --waivers
 * file) and `clock` (the run budget's, in milliseconds). Each one `deps` does
 * not name takes its production value, and this is the only place those
 * values are written.
 */
export function primitives({
  spawn = spawnSync,
  sleep = sleepMs,
  env = process.env,
  write = (t) => process.stdout.write(t),
  fetch = globalThis.fetch,
  readLocal = (path) => readFileSync(path, "utf8"),
  clock = () => Date.now(),
} = {}) {
  return { spawn, sleep, env, write, fetch, readLocal, clock };
}

export function writeSummary(lines, env, gate = NPM_GATE) {
  if (!env.GITHUB_STEP_SUMMARY) return;
  try {
    appendFileSync(env.GITHUB_STEP_SUMMARY, summaryBlock(lines, gate));
  } catch {
    // The summary is a convenience; the log carries the verdict.
  }
}

/**
 * The flags only a local run may use: each changes what is judged or when.
 * `--head` is one too, unless it names HEAD itself (main() adds it).
 */
const LOCAL_ONLY_FLAGS = ["base", "no-base", "waivers", "now"];

/**
 * main()'s command line, parsed and checked: { values, inActions, now,
 * waiversOverride }, or { usage: "<why>" } when it is refused. A local
 * evidence door that is open says so.
 */
export function cliOptions(argv, env, readLocal, say, gate = NPM_GATE) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        base: { type: "string" },
        head: { type: "string", default: "HEAD" },
        "no-base": { type: "boolean", default: false },
        waivers: { type: "string" },
        now: { type: "string" },
      },
    }));
  } catch (e) {
    return { usage: e.message };
  }
  const inActions = env.GITHUB_ACTIONS === "true";
  const local = LOCAL_ONLY_FLAGS.filter((k) => values[k] !== undefined && values[k] !== false);
  if (values.head !== "HEAD") local.push("head");
  if (inActions && local.length) {
    return { usage: `--${local.join(", --")} is a local evidence door and is refused in GitHub Actions` };
  }
  if (values.base !== undefined && values["no-base"]) return { usage: "--base and --no-base exclude each other" };
  const clock = localClock(values, say, gate);
  if (clock.usage) return clock;
  const waivers = localWaivers(values, readLocal, say, gate);
  if (waivers.usage) return waivers;
  return { values, inActions, now: clock.now, waiversOverride: waivers.waiversOverride };
}

/** The grace and waiver clock: now, or --now (a local evidence door). */
function localClock(values, say, gate) {
  if (values.now === undefined) return { now: new Date() };
  const t = Date.parse(values.now);
  if (Number.isNaN(t)) return { usage: `--now ${values.now} is not a date` };
  const now = new Date(t);
  say(`${gate.label}: the clock is ${now.toISOString()} (--now, a local evidence door)`);
  return { now };
}

/** The waivers override: none, or the --waivers file (a local evidence door). */
function localWaivers(values, readLocal, say, gate) {
  if (values.waivers === undefined) return { waiversOverride: null };
  let text;
  try {
    text = readLocal(values.waivers);
  } catch (e) {
    return { usage: `--waivers ${values.waivers} cannot be read: ${e.message}` };
  }
  say(`${gate.label}: waivers are read from ${values.waivers} (--waivers, a local evidence door), not from ${gate.waiversFile} at ${values.head}`);
  return { waiversOverride: { text, source: values.waivers } };
}

/**
 * This run's BASE: { base, noBaseWhy }, or { usage: "<why>" }. --no-base and
 * --base say it; in Actions resolveBase() decides it; a local run takes the
 * merge-base with the clone's own origin/main, with no fetch.
 */
export function chooseBase({ values, inActions }, env, git, say, gate = NPM_GATE) {
  if (values["no-base"]) return { base: null, noBaseWhy: "--no-base (a local evidence door): only the absolute arm runs." };
  if (values.base !== undefined) return { base: values.base, noBaseWhy: "" };
  if (inActions) {
    const ctx = { eventName: env.GITHUB_EVENT_NAME, ref: env.GITHUB_REF, prBaseSha: env.PR_BASE_SHA, prHeadSha: env.PR_HEAD_SHA, before: env.PUSH_BEFORE };
    const r = resolveBase(ctx, git, say, gate);
    if (r.base === null) return { base: null, noBaseWhy: r.how };
    say(`${gate.label}: BASE=${r.base} (${r.how})`);
    return { base: r.base, noBaseWhy: "" };
  }
  // Local run: no fetch into the caller's clone, only what it already holds.
  // Both sides are resolved first: git merge-base exits 128 for a name that
  // resolves to nothing, and that exit throws (makeRealGit).
  const headSha = git.revParse(values.head);
  if (!headSha) return { usage: `revision ${values.head} does not resolve to a commit` };
  const mainSha = git.revParse(MAIN_REF);
  if (!mainSha) return { usage: "no local origin/main to take a merge-base with; pass --base <rev> or --no-base" };
  const base = git.mergeBase(headSha, mainSha);
  if (!base) return { usage: `${values.head} and the local origin/main have no merge-base in this clone; pass --base <rev> or --no-base` };
  say(`${gate.label}: BASE=${base} (local merge-base of ${values.head} with origin/main, not fetched)`);
  return { base, noBaseWhy: "" };
}

/**
 * Whether the module at `moduleUrl` is the process entry `argv1`. Real paths
 * on both sides: import.meta.url is already resolved through symlinks and
 * junctions, and argv[1] is not, so comparing the raw path would skip main()
 * and exit 0, silently, when the script is run through a linked path.
 * An argv1 that does not resolve (realpath throws) names no file, so it is not
 * this module: false, and importing the module from such a process (`node -e`
 * with arguments, say) does not throw. This module's own path is NOT guarded:
 * it was just loaded, and were it ever not to resolve, false would skip main()
 * and exit 0, the silent pass this function exists to prevent, so it throws.
 */
export function isEntryPath(argv1, moduleUrl, real = realpathSync) {
  if (!argv1) return false;
  let entry;
  try {
    entry = real(resolve(argv1));
  } catch {
    return false;
  }
  return entry === real(fileURLToPath(moduleUrl));
}
