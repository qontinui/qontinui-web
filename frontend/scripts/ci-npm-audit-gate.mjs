/**
 * ci-npm-audit-gate.mjs — the `npm audit gate` job of
 * .github/workflows/frontend-npm-audit.yml. It fails on HIGH and CRITICAL npm
 * advisories against frontend/package-lock.json, in every dependency scope
 * (prod, dev, optional, peer), through two arms:
 *
 *   (a) DIFF arm — an advisory (package, GHSA) at HEAD that is absent at BASE
 *       fails, with the state `new at HEAD`: this change introduced it.
 *       Skipped, with no audit of BASE, when frontend/package.json and
 *       frontend/package-lock.json are byte-identical at BASE and HEAD, and
 *       skipped when the run has no BASE (a `schedule` run judges the tree as
 *       it stands; the output says so). Waivers do NOT cover this arm: a
 *       change whose HEAD audit lists a (package, GHSA) pair BASE's does not
 *       is stopped at that change. The key is the pair, so a new copy or a
 *       new path of a package BASE already lists under that GHSA is judged
 *       by the absolute arm alone.
 *       When BASE's audit cannot run, this arm is UNKNOWN (the audit, below).
 *   (b) ABSOLUTE arm, always run — any advisory at HEAD that no valid waiver
 *       covers fails once its grace has ended (a waiver covers an advisory
 *       only in the dependency scope it was judged in: Waivers, below):
 *         grace end = min(max(created, updated) + 7d, created + 14d)
 *       with both dates read from GitHub's global advisory API (npm's report
 *       carries none): created = the later of the advisory's `published_at`
 *       and its `github_reviewed_at`, updated = its `updated_at`. The review
 *       counts because GitHub maps an advisory to its package at review
 *       ("GitHub-reviewed advisories are mapped to packages", docs.github.com
 *       "About the GitHub Advisory Database") and npm audit matches by
 *       package: from `published_at` alone, an advisory reviewed weeks later
 *       would have its grace end before any run could see it, as for
 *       GHSA-68fv-2mgg-jv7q (source-map-js) and GHSA-mrhx-c7xc-m3w5 (zod),
 *       reviewed 17 and 22 days after they were published. An `updated`
 *       extends the grace only while the advisory is less than 14 days past
 *       `created`, so repeated edits cannot keep postponing it. The cost of
 *       that cap, accepted: an affected range widened onto a version the lock
 *       already holds gets less than 7 days of grace when the widening comes
 *       more than 7 days after `created`, and none after 14; the response is
 *       the fix or a waiver PR. An advisory still inside its grace prints as a
 *       warning: the grace keeps an advisory published overnight from failing
 *       an unchanged tree, while a deadline still lands on existing debt,
 *       which a diff-only gate would never fail on (no audit gated the
 *       frontend lock before this one; frontend/scripts/security-floor.test.mjs
 *       holds only next, sharp and next's postcss to version floors).
 *       An advisory that a valid waiver names but does not cover (the waiver
 *       was judged in dev scope, and at HEAD the advisory's scope is not
 *       exactly dev) fails at once, inside its grace or not, with the state
 *       `waiver invalid`, and its line says why.
 *       A failing advisory's state is `waiver invalid` when a waiver names it
 *       but is invalid or does not cover its scope, else `waiver expired` when
 *       an expired waiver names it, else `past grace, no waiver`.
 *
 * Every failure line names the package, the GHSA, the severity, the
 * advisory's date (or `date unreadable`) and exactly one of those four states.
 *
 * Advisory identity. npm's `auditReportVersion` 2 report lists vulnerable
 * packages; each one's `via` holds advisory OBJECTS (the advisories against
 * that package) and package-name STRINGS (another vulnerable package it
 * depends on, whose own entry carries that advisory). The gate keys on
 * (package, GHSA) from the objects only; the strings are skipped, because
 * counting them would list one advisory under every package above it. The
 * GHSA comes from the object's `url` (https://github.com/advisories/GHSA-...),
 * the severity is the object's own `severity` (an entry's top-level severity
 * is the worst over its whole `via` chain), and one GHSA listed for several
 * vulnerable ranges of a package is one advisory with every range kept. A
 * high, critical or unrecognised-severity object whose url carries no GHSA
 * is NOT dropped: the audit is refused as `could not audit` and the object is
 * named, because an advisory with no GHSA can be neither dated nor waived, and
 * passing it would be silence. (moderate/low/info ones are not judged and are
 * counted under their url.) The threshold is high and critical; an
 * unrecognised or missing severity is judged too, because it needs a human.
 *
 * Bundled packages. The Monaco web serves (scripts/copy-monaco.mjs) has its
 * own dependencies compiled in, so npm audit, which judges the copies a lock
 * installs, never sees the ones the browser runs. The gate reads them from the
 * judged revision's lock: every package `node_modules/monaco-editor` declares
 * in `dependencies` (monaco-editor pins each one exactly, and the lock keeps
 * that pin under an `overrides` entry). Each is keyed `monaco-editor/<npm
 * name>`, in scope `prod`, and its advisories join npm's in both arms, from
 *   GET https://api.github.com/advisories?ecosystem=npm&affects=<name>@<version>
 * read to its last page, tried twice, a withdrawn advisory left out, GitHub's
 * `medium` read as npm's `moderate`. The type is the endpoint's default,
 * `reviewed`, which leaves malware out. A lock that holds monaco-editor with
 * no exact pin, or a read that fails or is cut short, is `could not audit`. BASE
 * and HEAD share one answer per package version, so an advisory published
 * between two reads is not taken for one the change introduces. The key is
 * distinct, so a waiver for the lock's `dompurify` does not cover the bundled
 * one. An empty list is taken as no advisories unless a waiver names the
 * package: nothing else tells a short answer from a clean one. scripts/copy-monaco.mjs fails the build when the DOMPurify in the
 * bundle is not the one the lock pins.
 *
 * Dates. `GET https://api.github.com/advisories/<GHSA>` with the workflow's
 * own GITHUB_TOKEN, each GHSA read once per run (deduplicated) and tried
 * twice. They are read only where a date decides a verdict or fills a
 * failure line: a judged advisory no valid waiver covers, and every advisory
 * the diff arm finds new. A valid waiver covers an advisory whatever its age,
 * so its date would change no verdict, and GITHUB_TOKEN's REST budget (1,000
 * requests an hour per repository) is shared with every other workflow.
 * A date that cannot be read counts as OLD (plan D3): that advisory prints
 * `date unreadable`, and a separate warning line says how many dates could
 * not be read and why, so an API outage is never read as an extra advisory.
 *
 * Waivers: frontend/npm-audit-waivers.json is a JSON array of
 *   {"ghsa": "GHSA-xxxx-xxxx-xxxx",
 *    "package": "<npm name>" | "monaco-editor/<npm name>",
 *    "scope": "dev" | "prod",
 *    "reason": "<one line: the exposure and what fixes it>",
 *    "expires": "YYYY-MM-DD", "plan": "<YYYY-MM-DD-slug plan stem>",
 *    "phase": <positive integer>}
 * `plan` and `phase` name the carrier that fixes the advisory, so a waiver is
 * an owner record, not only a deferral; each covered advisory prints its owner.
 * `scope` is the dependency scope the waiver's judgment was made in, and a
 * waiver covers an advisory only when that scope covers the advisory's scope
 * at HEAD (scopeOf, from the lock's flags): `prod` covers every scope, and
 * `dev` covers only an advisory whose scope is exactly `dev`. No other scope
 * is provably dev-only (prod, optional, peer, dev/optional, a `+` mix, or
 * `?`), so a dev waiver does not cover it: a change that gives a dev-judged
 * advisory a path in any other scope fails it (above). Each waived advisory
 * prints the waiver's judged scope beside its own.
 * A waiver is valid through its `expires` date (UTC). It is INVALID — and
 * fires the absolute arm on its own — when a field is missing or malformed
 * (a `scope` other than "dev" or "prod" among them), when its `expires` is
 * more than 30 days after today, or when its `reason` is not one line of
 * text without backticks (it is printed into the log and the step summary).
 * An EXPIRED waiver covers nothing, so the advisory it covered fails on its
 * own with `waiver expired`; the expired entry itself is only a warning (it
 * still anchors the audit's answer, below), so an unchanged tree whose audit
 * reports a waived pair never goes red for bookkeeping alone.
 * A valid waiver that names no advisory at HEAD is a warning (delete it), and
 * so is a valid waiver within 7 days of its expiry. What does go red is an
 * answer in doubt, in a run no arm failed: when NO waiver, valid or expired,
 * names a pair the audit reported, or, whatever the waivers say, when the
 * control audit does not report its pinned pair. Such a run has no verdict
 * instead (the audit, below).
 * An absent waivers file at HEAD is an empty list, and the output says so.
 *
 * The audit. A temp dir (under $RUNNER_TEMP when set) holds ONLY the judged
 * revision's package.json and package-lock.json, and
 *   npm audit --package-lock-only --json --offline=false --prefix=.
 *     --include=dev --include=optional --include=peer
 *     --registry=https://registry.npmjs.org/
 * runs there: every scope, nothing installed, no lifecycle script run. The
 * child process gets no inherited `npm_config_*` variable (any case), no
 * NODE_ENV, no NODE_OPTIONS (it can preload code into npm) and no
 * GITHUB_TOKEN, and its user and global rc files point at two
 * DISTINCT empty temp files (npm refuses to load one file as both: measured,
 * "double-loading config"). The `--include` flags and the NODE_ENV strip are
 * one guard: under NODE_ENV=production npm defaults `omit` to dev (its config
 * definitions), so the audit drops the dev scope, while the report's
 * dependency count is computed from the whole tree's inventory and does not
 * move, so the count check below cannot see it.
 * Two inputs reach npm that the gate cannot empty. The command line is npm's
 * top config layer, so a key it names is settled whatever they say:
 *   - npm's builtin config file, `<npm install dir>/npmrc`, which belongs to
 *     the machine (a self-hosted runner, a developer's box). `--offline=false`:
 *     with `offline` set there, npm asks no registry and prints a well-formed
 *     report with no vulnerabilities and the lock's whole dependency count,
 *     which the count check accepts (measured, npm 11.21.2).
 *   - the directories above the temp dir. npm walks up from its cwd to a
 *     workspace root whose `workspaces` lists the cwd, and adopts that root,
 *     its lock and its .npmrc (measured: ENOLOCK under a root with no lock
 *     whose glob matched the gate's `npm-audit-gate-XXXXXX/tree`). `--prefix=.`
 *     pins the project root to the temp dir. Not `--workspaces=false`, which
 *     stops the walk too but then audits only the packages a dependency edge
 *     reaches (measured: an extraneous lodash 4.17.20 went unreported, the
 *     count unchanged).
 * A key the command line does not name still applies from the builtin file.
 * `audit=false` there is harmless: npm's audit command sets `audit` on itself
 * (lib/commands/audit.js, npm 10.9 and 11.21). `workspaces=false` narrows the
 * audit as that flag would; with no workspaces declared, as here, it drops
 * only entries no dependency edge reaches, which npm prunes before an install,
 * and on this lock it changes nothing: each of the 1166 entries of the lock
 * at 17f3e346d is reachable from its root by a dependency edge, so it drops
 * none. An answer emptied some other way is what the control audit and the
 * waivers' check, below, catch.
 * The rest of the environment reaches npm as the runner set it, and the gate
 * keeps it, because a runner behind a proxy needs it to reach the registry:
 * HTTP_PROXY, HTTPS_PROXY and NO_PROXY (npm's @npmcli/agent routes requests
 * through them) and NODE_EXTRA_CA_CERTS (which certificates Node trusts). An
 * answer changed on that path meets the same count, waivers' and control checks.
 * npm audit exits 1 when any vulnerability is at or above `audit-level`
 * (default `low`), so its exit code is NOT the verdict; the parsed report is.
 * An audit that cannot run (registry unreachable, lock unreadable, report
 * unparseable, count check failed) is UNKNOWN, never clean: the gate prints
 * `could not audit: <reason>`, naming the side (the HEAD, BASE or CONTROL
 * audit) and a remedy that fits the cause, lists no advisory, and exits 1.
 * A cause in the registry or the network may pass on a re-run: that audit
 * is tried twice, and the remedy is a re-run. A cause a re-run meets again
 * (the lock, an override that changes the spec of a dependency package.json
 * names, a report npm shaped wrongly, an advisory with no GHSA, the count
 * check, an npm that is missing) is tried once: at HEAD the remedy is to
 * fix it, and at BASE, where the diff arm cannot then be judged, a person
 * judges what the change introduces. BASE's is audited after HEAD's,
 * so when it cannot run, HEAD's was read and only the diff arm, which
 * compares the two, is UNKNOWN: a run the absolute arm fails keeps that
 * verdict (exit 4), lists what it fails on and shows the diff arm UNKNOWN,
 * and any other run ends as above, saying that HEAD's audit was read.
 * So is a run no arm failed (a pass, or a run whose diff arm is UNKNOWN,
 * which then names both causes) while the audit at HEAD reports none of the
 * (package, GHSA) pairs the waivers name, valid or expired: each waiver
 * names a pair an audit reported when it was written, and an answer that
 * came back empty prints a well-formed report the count check accepts.
 * Either a fix resolved every waived advisory, and its waivers go with it, a
 * waiver names its pair wrongly, or the answer is short and the job is
 * re-run; the output names all three. A run an arm failed keeps its verdict:
 * it lists what the audit did report, and a short answer cannot add an
 * advisory. The check stands on any waiver, valid or expired, so it does not
 * lapse on the day the waivers expire; with none, it has nothing to check.
 * npm's answer and the bundled packages' come from two services, so each is
 * checked against the waivers that name its own pairs.
 * The control audit does not need a waiver. On a run no arm failed, after
 * HEAD's audit and BASE's, the gate audits a pinned tree of its own
 * (CONTROL_FILES: lodash 4.17.20 alone) the same way, and the report must
 * carry the advisory known against it (CONTROL_PAIR). When it does not, or the
 * control cannot be audited, the audit source is in doubt and the run has no
 * verdict (exit 1): a source that answers every tree with a whole count and no
 * advisory would otherwise pass as clean. The control says nothing about
 * HEAD's own tree, so the waivers' check stays: it catches a source that
 * answers the control and not HEAD. Nor does it say anything about GitHub's
 * answer for the bundled packages, which npm does not give. The control's
 * report is read for that one pair only, and never joins HEAD's advisories. A
 * run an arm failed skips it, for the reason above.
 * The count check: the report's `metadata.dependencies.total` must be at
 * least the number of packages the lock's `packages` map lists (its root and
 * any `link` entry left out); measured equal, 1166 and 1166, at 17f3e346d.
 *
 * What the pnpm original guards that npm needs no analog for:
 *   - `pnpm.configDependencies`: pnpm would install those and run a
 *     pnpm-plugin's pnpmfile `updateConfig` hook inside the audit; npm has
 *     no such step, and `--package-lock-only` installs nothing and runs no
 *     script.
 *   - `pnpm.auditConfig` drift: npm has no in-manifest audit-ignore list (npm
 *     audit has no ignore mechanism at all), so the waivers file is the only
 *     exemption door and there is nothing in package.json to watch.
 *   - .npmrc drift warnings: the repo's .npmrc (none today) never reaches the
 *     audit. The temp dir holds no .npmrc, and the user and global rc files
 *     are empty, so there is no repo-side audit configuration to watch.
 *   - `--ignore-workspace`: `--prefix=.` makes the temp dir npm's project
 *     root, whatever the directories above it declare (the audit, above). The
 *     count check is the second line here, as in the original.
 *
 * Ported from qontinui-runner scripts/ci-pnpm-audit-gate.mjs at origin/main
 * b5aa206462d0. The plan cites the PR head bd4bbc899 (#3498), which is
 * unmerged; its design landed as e378be3ce plus 13 hardening commits, and
 * this port keeps all of them that apply to npm (BASE resolution, the
 * twice-tried audit, the count check, the log/annotation/summary
 * sanitization, waiver validation, the exit codes, injected I/O, and a test
 * that holds the workflow step running the gate to exactly that command).
 *
 * Plan: 2026-12-07-qontinui-web-has-89-open-npm-advisories-that-no-plan-fixes (Phase 2).
 *
 * Usage (from frontend/; git paths are repo-relative, so any cwd works):
 *   node scripts/ci-npm-audit-gate.mjs
 *        In GitHub Actions, BASE is resolved from GITHUB_EVENT_NAME,
 *        GITHUB_REF, PR_BASE_SHA, PR_HEAD_SHA and PUSH_BEFORE (resolveBase
 *        says how), fetching what it needs, every fetch by commit sha:
 *        HEAD's parents, the commit BASE is taken from unless the clone
 *        holds it (the push's `before`, the PR base, or main's tip, which
 *        `git ls-remote` reads), then the shallow history deepened by 50 and
 *        by 1000 commits, and the whole history only when those do not reach
 *        the comparison point; a `schedule` run has no BASE, and an event
 *        the workflow does not run on (any but pull_request, a push to main
 *        and schedule) is refused. A git command that fails there (it did
 *        not run, was killed, or exited with a status that is not one of its
 *        command's answers) ends
 *        the run with no verdict (exit 1) instead of falling back to a weaker
 *        BASE; the one fetch whose failure is an answer is the push's
 *        `before` (branchBase says why). Outside Actions it is
 *        `git merge-base <head> origin/main` from the local clone (no fetch),
 *        else exit 2 (no origin/main in the clone, no merge-base with it, or
 *        a --head that names no commit).
 *        Once RUN_BUDGET_MS has passed since the run started, no git or npm
 *        child, retry pause or date read starts, and a child still running
 *        is killed: a run cut short that way has no verdict (exit 1, below).
 * Local evidence doors (refused when GITHUB_ACTIONS=true, exit 2: each
 * changes what is judged or when):
 *   --base <rev>       judge against this BASE instead of the resolved one
 *   --head <rev>       judge this revision instead of HEAD (`--head HEAD` is
 *                      allowed anywhere)
 *   --no-base          run the absolute arm only (no BASE, no diff arm)
 *   --waivers <path>   judge with this waivers file instead of
 *                      frontend/npm-audit-waivers.json at <head>
 *   --now <ISO time>   the clock for grace and waiver expiry, instead of now
 *
 * Exit codes:
 *   0  pass: neither arm fired
 *   1  no verdict, which FAILS the gate: the audit could not be performed
 *      (at BASE, only when the absolute arm does not fire: a run it fails
 *      exits 4), or a run no arm failed reported none of the pairs one
 *      source's waivers name, valid or expired, or had a control audit that
 *      could not run or did not report its known advisory (`could not audit`,
 *      UNKNOWN), the waivers file is not a JSON array,
 *      the run budget ran out (RUN_BUDGET_MS), or an unexpected error such as
 *      a failed git read or BASE fetch
 *   2  bad usage, an unresolvable revision, an event sha that is not 40
 *      lowercase hex characters, an event or ref the workflow does not run
 *      on, or BASE could not be determined (UNKNOWN — never a pass)
 *   3  the DIFF arm fired (only)
 *   4  the ABSOLUTE arm fired (only) — an unwaived advisory past its grace,
 *      an invalid waiver, or an advisory that a valid waiver names but does
 *      not cover (its scope at HEAD is outside the waiver's)
 *   5  BOTH arms fired
 *
 * Imports Node built-ins only, so CI runs it with no install step. On Windows
 * (local evidence) npm is npm.cmd, which needs a shell: the audit command is
 * built from constant strings only.
 */

import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

/** Repo-relative paths, read from git at the judged revisions. */
export const MANIFEST_FILE = "frontend/package.json";
export const LOCK_FILE = "frontend/package-lock.json";
/** The two files whose identity decides "tree unchanged", and the only two audited. */
export const GATED_FILES = [MANIFEST_FILE, LOCK_FILE];
export const WAIVERS_FILE = "frontend/npm-audit-waivers.json";
export const AUDIT_REGISTRY = "https://registry.npmjs.org/";
/**
 * The audit's arguments: constant strings only, because on Windows they pass
 * through a shell. `--offline=false` and `--prefix=.` outrank npm's builtin
 * config and its walk up to a workspace root (the header's audit paragraph).
 */
export const AUDIT_ARGS = Object.freeze([
  "audit",
  "--package-lock-only",
  "--json",
  "--offline=false",
  "--prefix=.",
  "--include=dev",
  "--include=optional",
  "--include=peer",
  `--registry=${AUDIT_REGISTRY}`,
]);
/**
 * The control audit's known answer: npm must report this advisory against the
 * tree CONTROL_FILES pins, or the audit source is in doubt (controlDoubt).
 * GHSA-35jh-r3h4-6jhm (high, lodash < 4.17.21) was published in 2021. If it is
 * ever withdrawn or its range moves, every run no arm fails ends with no
 * verdict until this pair names another (package, version, GHSA).
 */
export const CONTROL_PAIR = Object.freeze({ package: "lodash", version: "4.17.20", ghsa: "GHSA-35jh-r3h4-6jhm" });
/**
 * The control tree, CONTROL_PAIR's package alone. It is text here, never a
 * committed package-lock.json, so GitHub's dependency graph never reads a
 * vulnerable lock in this repo.
 */
export const CONTROL_FILES = Object.freeze({
  "package.json": JSON.stringify({
    name: "npm-audit-gate-control",
    version: "1.0.0",
    private: true,
    dependencies: { [CONTROL_PAIR.package]: CONTROL_PAIR.version },
  }),
  "package-lock.json": JSON.stringify({
    name: "npm-audit-gate-control",
    version: "1.0.0",
    lockfileVersion: 3,
    requires: true,
    packages: {
      "": { name: "npm-audit-gate-control", version: "1.0.0", dependencies: { [CONTROL_PAIR.package]: CONTROL_PAIR.version } },
      [`node_modules/${CONTROL_PAIR.package}`]: { version: CONTROL_PAIR.version },
    },
  }),
});
export const ADVISORY_API = "https://api.github.com/advisories/";
/** The list endpoint: the advisories that affect one package version. */
export const AFFECTING_API = "https://api.github.com/advisories?";
/** The package whose served bundle carries its own dependencies, and its place in the lock. */
const BUNDLER = "monaco-editor";
const BUNDLER_PATH = `node_modules/${BUNDLER}`;
const BUNDLED_PREFIX = `${BUNDLER}/`;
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
/** The ref of the one push frontend-npm-audit.yml runs on; resolveBase refuses a push to any other. */
const MAIN_PUSH_REF = "refs/heads/main";
// Case-insensitive, as the matchers that compare a waiver with an advisory are.
const GHSA_RE = /^GHSA(-[23456789cfghjmpqrvwx]{4}){3}$/i;
const GHSA_URL_RE = /^https:\/\/github\.com\/advisories\/(GHSA(?:-[23456789cfghjmpqrvwx]{4}){3})\/?$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** An npm package name, optionally scoped. */
const NPM_NAME_RE = /^(@[a-z0-9~][a-z0-9._~-]*\/)?[a-z0-9~][a-z0-9._~-]*$/i;
/** An exact version, as a bundle's pin must be. */
const EXACT_VERSION_RE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/;
/** A plan stem: a real date, then lowercase words joined by single hyphens. */
const PLAN_STEM_RE = /^(\d{4}-\d{2}-\d{2})-[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** A control character or a backtick: never printed raw (workflow commands, the summary's code fence). */
const UNPRINTABLE_RE = /[\u0000-\u001f\u007f`]/g;
const HAS_UNPRINTABLE_RE = /[\u0000-\u001f\u007f`]/;
/** Variables the audit child never inherits (any case): npm configuration, the scope switch, Node's preload options, the token. */
const STRIPPED_ENV_RE = /^(npm_config_.*|node_env|node_options|github_token)$/i;

/** Does this advisory or waiver package name a bundled package (`monaco-editor/<npm name>`)? */
const isBundledName = (name) => name.startsWith(BUNDLED_PREFIX);
/** A waiver's `package`: an npm name, or exactly `monaco-editor/<npm name>`. */
const isWaiverPackage = (name) => NPM_NAME_RE.test(isBundledName(name) ? name.slice(BUNDLED_PREFIX.length) : name);

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * A value as it may be printed (a waiver field, a package name, an npm error):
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
export function summaryBlock(lines) {
  const body = lines.map(logLine).join("\n");
  // reduce, not Math.max(...runs): a spread of ~100k runs overflows the call stack.
  const longest = (body.match(/`+/g) ?? []).reduce((m, run) => Math.max(m, run.length), 0);
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `### npm audit gate\n\n${fence}\n${body}\n${fence}\n`;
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

/** Text without a leading UTF-8 BOM, which npm strips before parsing and JSON.parse rejects. */
function withoutBom(text) {
  return typeof text === "string" && text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * The audit could not be performed, or its output is not a report: UNKNOWN, exit 1.
 * `repeats`: a re-run meets the same refusal, because its cause is in the files
 * judged, in the advisory data or in the npm the job runs, not in the registry
 * or the network. Such a refusal is tried once, and its remedy is not a re-run.
 */
export class AuditUnreadable extends Error {
  constructor(message, { repeats = false } = {}) {
    super(message);
    this.repeats = repeats;
  }
}
/** An AuditUnreadable a re-run meets again. */
const repeating = (message) => new AuditUnreadable(message, { repeats: true });
/**
 * npm error codes whose cause is in the files judged, so a re-run meets them
 * again. EOVERRIDE: an override in package.json changes the spec of one of
 * package.json's own dependencies (a `$name` reference excepted). npm reads
 * package.json for the project root even with --package-lock-only, and checks
 * those overrides as it loads the tree from the lock (arborist's loadVirtual
 * and assertRootOverrides, in npm 10.9.9 and 11.21.2). Measured on 11.21.2:
 * exit 1, with the error object on stdout.
 */
const REPEATING_NPM_CODES = new Set(["EOVERRIDE"]);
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
export function noVerdictRemedy(code) {
  if (code === EXIT.usage) {
    return "no verdict, and nothing was judged: the revisions or the event above cannot be judged as given, and a re-run of the same event meets the same refusal. A pull request whose head shares no commit with its base is rebased on main.";
  }
  return `no verdict, and nothing was judged: the run stopped before a verdict, whatever it had read. Re-run the job; if it stops here again, the lines above name the git or npm step that failed or ran slow (origin unreachable, or a runner too slow to finish in time).`;
}

/** Is this severity one the gate judges (high, critical, or unrecognised)? */
export const isJudged = (severity) => !IGNORED_SEVERITIES.has(severity);

/** Unrecognised severities rank FIRST (most severe): they need a human. */
function severityRank(s) {
  const r = SEVERITY_ORDER.indexOf(s);
  return r < 0 ? -1 : r;
}

/** A GHSA id in one spelling (upper-case prefix, lower-case body), so keys from two reports compare. */
function canonicalGhsa(id) {
  return `GHSA${id.slice(4).toLowerCase()}`;
}

/**
 * Parse `npm audit --json` (auditReportVersion 2) into Map<key, advisory>,
 * keyed on (package, GHSA). Throws AuditUnreadable on anything that is not
 * such a report — npm's error object, truncated JSON, an empty string, an
 * other report version — because reading such output as "no advisories" is
 * exactly the false-clean this gate exists to refuse. The map carries the
 * report's dependency count as `dependencyCount`.
 */
export function parseAudit(text) {
  const { vulnerabilities, dependencyCount } = readAuditReport(text);
  const out = new Map();
  for (const [entryName, v] of Object.entries(vulnerabilities)) addAuditEntry(out, entryName, v);
  out.dependencyCount = dependencyCount;
  return out;
}

/** parseAudit's first half: the report's `vulnerabilities` and its dependency count, or AuditUnreadable. */
function readAuditReport(text) {
  let report;
  try {
    report = JSON.parse(text);
  } catch (e) {
    throw new AuditUnreadable(`the report is not JSON (${printable(e.message, 200)})`);
  }
  // Text that is not JSON may be an answer cut off, so it is tried again. A JSON
  // report of the wrong shape is how the npm the job runs shapes it: a re-run repeats it.
  if (!isObject(report)) throw repeating("the report is not a JSON object");
  if (report.error !== undefined) {
    // npm's error shape: {"error": {"code", "summary", "detail"}}, with the cause
    // in a top-level `message` when the registry could not be reached.
    const err = report.error;
    const parts = isObject(err) ? [err.code, err.summary, report.message] : [err, report.message];
    const detail = parts.filter((p) => typeof p === "string" && p.trim()).join(": ") || "no detail";
    // An error npm finds in the files judged repeats on a re-run; any other may be the registry's.
    const repeats = isObject(err) && REPEATING_NPM_CODES.has(err.code);
    throw new AuditUnreadable(`npm reported an error: ${printable(detail, 400)}`, { repeats });
  }
  if (report.auditReportVersion !== 2) {
    throw repeating(`the report's auditReportVersion is ${printable(JSON.stringify(report.auditReportVersion) ?? "absent")}, not 2`);
  }
  const { vulnerabilities, metadata } = report;
  if (!isObject(vulnerabilities)) throw repeating("the report has no `vulnerabilities` object");
  if (!isObject(metadata)) throw repeating("the report has no `metadata` object");
  const deps = metadata.dependencies;
  const dependencyCount = typeof deps === "number" ? deps : isObject(deps) && typeof deps.total === "number" ? deps.total : null;
  if (dependencyCount === null) throw repeating("the report's metadata carries no dependency count");
  return { vulnerabilities, dependencyCount };
}

/** One `vulnerabilities` entry: each advisory OBJECT in its `via` list, added to `out`. */
function addAuditEntry(out, entryName, v) {
  if (!isObject(v) || !Array.isArray(v.via)) {
    throw repeating(`the report's entry for ${printable(entryName, 214)} has no \`via\` list`);
  }
  const nodes = Array.isArray(v.nodes) ? v.nodes.filter((n) => typeof n === "string") : [];
  for (const via of v.via) {
    // A string names another vulnerable package this one depends on; that
    // package's own entry carries the advisory object.
    if (typeof via === "string") continue;
    if (!isObject(via)) {
      throw repeating(`the report's entry for ${printable(entryName, 214)} has a \`via\` item that is neither a package name nor an advisory`);
    }
    addAdvisory(out, via, entryName, nodes);
  }
}

/** The id an advisory object is keyed and waived by: its GHSA; an unjudged one without a GHSA is counted under its url. */
function advisoryIdOf(via, pkg, severity) {
  const ghsa = typeof via.url === "string" ? GHSA_URL_RE.exec(via.url) : null;
  if (ghsa) return canonicalGhsa(ghsa[1]);
  if (isJudged(severity)) {
    // The advisory data, which a re-run reads again.
    throw repeating(
      `a ${printable(severity)} advisory for ${printable(pkg, 214)} (npm source ${printable(via.source ?? "?")}, url ${printable(via.url ?? "none", 200)}) ` +
        "carries no GHSA id, so it can be neither dated nor waived",
    );
  }
  // Not judged: counted under whatever identifies it, never dropped.
  return `npm-advisory ${printable(via.url ?? via.source ?? "?", 200)}`;
}

/** One advisory object, added to `out` under (package, advisory id), or folded into the one already there. */
function addAdvisory(out, via, entryName, nodes) {
  const pkg = typeof via.name === "string" && via.name ? via.name : entryName;
  // Kept verbatim (lowercased); an unrecognised or missing severity is judged.
  const severity = typeof via.severity === "string" && via.severity ? via.severity.toLowerCase() : "unknown";
  const advisoryId = advisoryIdOf(via, pkg, severity);
  const key = `${pkg}\u0000${advisoryId}`;
  const range = typeof via.range === "string" && via.range ? via.range : "?";
  const prev = out.get(key);
  if (prev) {
    // npm lists one via object per vulnerable range of the same advisory:
    // one advisory, every range kept, the most severe severity kept.
    if (!prev.ranges.includes(range)) prev.ranges.push(range);
    prev.vulnerable = prev.ranges.join(" || ");
    if (severityRank(severity) < severityRank(prev.severity)) prev.severity = severity;
    for (const n of nodes) if (!prev.nodes.includes(n)) prev.nodes.push(n);
    return;
  }
  out.set(key, {
    key,
    module: pkg,
    advisoryId,
    severity,
    title: typeof via.title === "string" ? via.title : "",
    vulnerable: range,
    ranges: [range],
    nodes: [...nodes],
    scope: "?",
    dateState: "not read",
    created: null,
    updated: null,
  });
}

/**
 * The `packages` map of a package-lock.json (lockfileVersion 2 or 3). Throws
 * AuditUnreadable ("lock unreadable") when the text is not such a lock.
 */
export function parseLock(text) {
  let lock;
  try {
    lock = JSON.parse(withoutBom(text));
  } catch (e) {
    throw repeating(`${LOCK_FILE} is unreadable: not JSON (${printable(e.message, 200)})`);
  }
  if (!isObject(lock) || !isObject(lock.packages)) {
    const version = isObject(lock) ? printable(JSON.stringify(lock.lockfileVersion) ?? "absent") : "?";
    throw repeating(`${LOCK_FILE} is unreadable: it has no \`packages\` map (lockfileVersion ${version}; versions 2 and 3 carry one)`);
  }
  return lock.packages;
}

/** How many packages a lock's `packages` map lists: its root ("") and `link` entries left out. */
export function lockPackageCount(packages) {
  return Object.entries(packages).filter(([path, p]) => path !== "" && !(isObject(p) && p.link === true)).length;
}

/**
 * The dependency scope of an advisory's installed copies, from the lock's
 * flags: `prod` when any copy is a production dependency, else the scopes
 * found (dev, optional, dev/optional, peer). `?` when no copy is in the lock.
 * An approximation: `nodes` is npm's per-package list, the union of the
 * copies every advisory against that package reaches, so an advisory that
 * reaches only some of them takes the scope of all. It can only widen a
 * scope, never narrow one: a `dev` waiver may then fail as invalid, but no
 * `dev` waiver covers a production copy.
 */
export function scopeOf(nodes, packages) {
  const labels = new Set();
  for (const n of nodes) {
    const p = packages?.[n];
    if (!isObject(p)) continue;
    labels.add(p.dev ? "dev" : p.devOptional ? "dev/optional" : p.optional ? "optional" : p.peer ? "peer" : "prod");
  }
  if (labels.has("prod")) return "prod";
  return labels.size ? [...labels].sort().join("+") : "?";
}

// ---------------------------------------------------------------- bundled

/**
 * The packages compiled into the Monaco this lock serves: [{ name, version,
 * bundler }], empty when the lock holds no monaco-editor. Throws
 * AuditUnreadable when it holds one without an exact pin for each.
 */
export function bundledPairs(packages) {
  const entry = packages[BUNDLER_PATH];
  if (entry === undefined) return [];
  const pins = isObject(entry) && isObject(entry.dependencies) ? Object.entries(entry.dependencies) : [];
  if (!pins.length) {
    throw repeating(`${LOCK_FILE} holds ${BUNDLER} but lists no \`dependencies\` for it, so the packages bundled in it cannot be read`);
  }
  return pins.map(([name, version]) => {
    if (!NPM_NAME_RE.test(name) || typeof version !== "string" || !EXACT_VERSION_RE.test(version)) {
      throw repeating(`${LOCK_FILE} does not pin ${printable(name, 214)}, bundled in ${BUNDLER}, to an exact version (it reads ${printable(version)})`);
    }
    return { name, version, bundler: `${BUNDLER} ${printable(entry.version ?? "?")}` };
  });
}

/** One bundled package's advisories, as GitHub lists them, added to `out` in the shape npm's take. */
function addBundled(out, pair, advisories) {
  const bundledName = `${BUNDLED_PREFIX}${pair.name}`;
  for (const adv of advisories) {
    const severity = String(adv.severity ?? "unknown").toLowerCase();
    const ranges = (Array.isArray(adv.vulnerabilities) ? adv.vulnerabilities : [])
      .filter((v) => v?.package?.name === pair.name && typeof v.vulnerable_version_range === "string")
      .map((v) => v.vulnerable_version_range);
    const via = {
      name: bundledName,
      // GitHub's word for npm's `moderate`.
      severity: severity === "medium" ? "moderate" : severity,
      url: `https://github.com/advisories/${adv.ghsa_id}`,
      title: adv.summary,
      range: ranges.join(" || "),
    };
    addAdvisory(out, via, bundledName, [`${pair.name} ${pair.version}, bundled in ${pair.bundler}`]);
  }
  for (const a of out.values()) {
    if (a.module === bundledName) a.scope = "prod";
  }
}

/** The line that names every bundled package judged at HEAD, those with no advisory included. */
function bundledNote(pairs, advisories) {
  if (!pairs.length) return "";
  const shown = pairs.map(({ name, version }) => {
    const own = [...advisories.values()].filter((a) => a.module === `${BUNDLED_PREFIX}${name}`);
    return `${BUNDLED_PREFIX}${name} ${version} (${own.length} advisories, ${own.filter((a) => isJudged(a.severity)).length} high/critical)`;
  });
  return `bundled in ${pairs[0].bundler}: ${shown.join(", ")}.`;
}

function bySeverity(a, b) {
  return severityRank(a.severity) - severityRank(b.severity) || a.module.localeCompare(b.module) || a.advisoryId.localeCompare(b.advisoryId);
}

// ---------------------------------------------------------------- waivers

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
export function parseWaivers(text, now, source = WAIVERS_FILE) {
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
    const label = `${at} (${printable(w.ghsa ?? "?")} ${printable(w.package ?? "?", 214)})`;
    const ghsaOk = typeof w.ghsa === "string" && GHSA_RE.test(w.ghsa);
    const packageOk = typeof w.package === "string" && isWaiverPackage(w.package);
    const bad = (why) => {
      problems.push(`${label}: ${why}`);
      // An invalid waiver that still names an advisory marks that advisory `waiver invalid`.
      if (ghsaOk && packageOk) invalid.push({ ghsa: w.ghsa, package: w.package });
    };
    if (!ghsaOk) return bad("`ghsa` must be a GHSA id (GHSA-xxxx-xxxx-xxxx)");
    if (!packageOk) return bad("`package` must be the npm package name the advisory is against, or monaco-editor/<npm name> for one bundled in Monaco");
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
    const entry = { ghsa: w.ghsa, package: w.package, scope: w.scope, reason: w.reason, expires: w.expires, plan: w.plan, phase: w.phase };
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
const names = (w, a) => w.ghsa.toLowerCase() === a.advisoryId.toLowerCase() && w.package === a.module;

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

// ---------------------------------------------------------------- the arms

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
 * Pure: the waivers' check on a run no arm failed. Each waiver, valid or
 * expired, names a (package, GHSA) pair an audit reported when it was
 * written, so when the file holds one and HEAD's audit reports none of their
 * pairs, in any scope and any severity, a fix resolved every waived advisory,
 * a waiver names its pair wrongly, or the audit's answer is short: an answer
 * that came back empty is a well-formed report the count check accepts. An
 * expired waiver anchors the check as a valid one does, so the check does
 * not lapse on the day every waiver has expired. Returns the no-verdict
 * message, naming the three remedies, or null when a waived pair is present
 * or the file holds no valid or expired waiver (only the control audit,
 * controlDoubt, then checks the answer). runGate asks it of every run no arm
 * failed: a pass, and a run whose diff arm is UNKNOWN because BASE's audit
 * could not run (runGate then keeps that cause beside this one). A run an arm failed
 * lists what the audit did report, and a short answer cannot add an advisory.
 */
function waivedPairsAbsent(head, waivers, source) {
  // npm's report is one answer and each bundled package's list is another: a
  // pair present in one says nothing about whether another came back short.
  const answers = new Set([...waivers.valid, ...waivers.expired].map((w) => answerOf(w.package)));
  for (const answer of [...answers].sort()) {
    const absent = answerAbsent(head, waivers, source, answer);
    if (absent) return absent;
  }
  return null;
}

/** The answer a package's advisories come in: its own key when it is bundled, else `npm`. */
function answerOf(name) {
  return isBundledName(name) ? name : "npm";
}

/** waivedPairsAbsent for one answer that at least one waiver names. */
function answerAbsent(head, waivers, source, answer) {
  const valid = waivers.valid.filter((w) => answerOf(w.package) === answer);
  const expired = waivers.expired.filter((w) => answerOf(w.package) === answer);
  const anchors = [...valid, ...expired];
  const reported = [...head.values()].filter((a) => answerOf(a.module) === answer);
  if (anchors.some((w) => reported.some((a) => names(w, a)))) return null;
  return (
    `could not audit: the audit at HEAD reported ${reported.length} advisories${isBundledName(answer) ? ` for ${answer}` : ""} and none of the (package, GHSA) pairs ` +
    `the ${anchors.length} waiver(s) in ${source} name (${valid.length} valid, ${expired.length} expired), ` +
    "so HEAD's answer cannot be told from one that came back short (the count check cannot see one). If this change " +
    "fixed every waived advisory, delete those waivers; if a waiver names its pair wrongly, correct it; otherwise re-run the job"
  );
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
const none = (rows) => (rows.length ? rows : ["  (none)"]);

/**
 * Pure verdict over the two arms. `diff` is null when the arm was skipped,
 * or when it is UNKNOWN: `diffUnknownWhy`, BASE's could-not-audit message,
 * then says why. An arm that fires
 * decides the run whatever the other is; with nothing fired, an UNKNOWN arm
 * leaves the run with no verdict, and no advisory is listed.
 */
export function decide({ diff, absolute, head, now, diffSkippedWhy, diffUnknownWhy = "", unreadableDates = [], waiversNote = "", bundled = "" }) {
  if (diffUnknownWhy && !absolute.fired) {
    return noVerdict(
      "unknown",
      diffUnknownWhy,
      "HEAD's audit was read and the absolute arm fired on nothing, but the diff arm, which compares HEAD's advisories with BASE's, " +
        "could not be judged, so no advisory is listed",
    );
  }
  const judged = [...head.values()].filter((a) => isJudged(a.severity)).length;
  const lines = [
    `npm-audit-gate: HEAD has ${head.size} advisories ((package, GHSA) pairs, every scope): ${judged} high/critical judged, ` +
      `${head.size - judged} moderate/low/info not judged.`,
  ];
  if (bundled) lines.push(`npm-audit-gate: ${bundled}`);
  if (waiversNote) lines.push(`npm-audit-gate: ${waiversNote}`);
  const annotations = [];
  const datesWarning = unreadableDatesWarning(unreadableDates);
  if (datesWarning) {
    lines.push(datesWarning.line);
    annotations.push(datesWarning.annotation);
  }
  const diffReport = diffArmReport(diff, diffSkippedWhy, diffUnknownWhy, now);
  lines.push(...diffReport.lines, ...absoluteArmLines(absolute, now));
  annotations.push(...diffReport.annotations, ...absoluteArmAnnotations(absolute, now));
  return renderVerdict({ diff, absolute, diffUnknownWhy, lines, annotations });
}

/** The warning, as a line and an annotation, for the advisory dates that could not be read; null when there are none. */
function unreadableDatesWarning(unreadableDates) {
  if (!unreadableDates.length) return null;
  const shown = unreadableDates.slice(0, 5).map(({ advisory: a, why }) => `${printable(a.advisoryId)}: ${printable(why, 200)}`);
  const more = unreadableDates.length > 5 ? `; +${unreadableDates.length - 5} more` : "";
  const msg =
    `could not read the date of ${unreadableDates.length} advisory(ies) from api.github.com (${shown.join("; ")}${more}). ` +
    'Each counts as past its grace and is marked "date unreadable"; this is a date read failure, not an extra advisory.';
  return { line: `npm-audit-gate: WARNING — ${msg}`, annotation: `::warning title=npm audit gate::${msg}` };
}

/** The DIFF arm's lines and annotations: what the change introduces and fixes, or why the arm was skipped or is UNKNOWN. */
function diffArmReport(diff, diffSkippedWhy, diffUnknownWhy, now) {
  const lines = ["", "(a) DIFF arm — high/critical advisories this change introduces (waivers do not cover this arm):"];
  const annotations = [];
  if (diffUnknownWhy) {
    const msg = `${diffUnknownWhy}; this arm was not judged`;
    lines.push(`  UNKNOWN: ${msg}.`);
    annotations.push(`::warning title=npm audit gate (diff arm)::${msg}`);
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
      `::error title=npm audit gate (diff arm)::${annotated(a)} ${shownSeverity(a.severity)} (${dateNote(a, now)}): ${STATE.newAtHead}; vulnerable ${printable(a.vulnerable, 2000)}`,
    );
  }
  return { lines, annotations };
}

/** The ABSOLUTE arm's lines: what fails, the waiver problems, the expired waivers, what is waived and what is in grace. */
function absoluteArmLines(absolute, now) {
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
    `  waived: ${absolute.waived.length} (a waived advisory's date is not read: a valid waiver covers it whatever its age)`,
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
function absoluteArmAnnotations(absolute, now) {
  const annotations = [];
  for (const { advisory: a, state, reason } of absolute.failing) {
    const why = reason ? ` (not covered: ${reason})` : "";
    annotations.push(
      `::error title=npm audit gate (absolute arm)::${annotated(a)} ${shownSeverity(a.severity)} (${dateNote(a, now)}): ${state}${why}; vulnerable ${printable(a.vulnerable, 2000)}`,
    );
  }
  for (const p of absolute.problems) annotations.push(`::error title=npm audit gate (absolute arm)::waiver invalid: ${p}`);
  for (const a of absolute.inGrace) {
    const left = Math.max(0, Math.ceil((graceEndsAt(a) - now.getTime()) / DAY_MS));
    annotations.push(
      `::warning title=npm audit gate::${shownSeverity(a.severity)} ${printable(a.advisoryId, 200)} in ${printable(a.module, 214)} fails this gate in ${left} day(s) unless fixed or waived (${dateNote(a, now)})`,
    );
  }
  for (const w of absolute.unusedWaivers) {
    annotations.push(`::warning title=npm audit gate::waiver ${w.ghsa} (${w.package}, owner ${owner(w)}) covers no advisory at HEAD; delete it from ${WAIVERS_FILE}`);
  }
  for (const w of absolute.expiredWaivers) {
    const still = absolute.failing.some(({ advisory: a }) => names(w, a));
    annotations.push(
      `::warning title=npm audit gate::waiver ${w.ghsa} (${w.package}, owner ${owner(w)}) EXPIRED on ${w.expires} and covers nothing; ` +
        (still ? "the advisory it covered fails this run. Land the fix, or renew the waiver with a new expiry" : `delete it from ${WAIVERS_FILE}`),
    );
  }
  for (const { waiver: w } of absolute.waived) {
    const left = daysLeft(w, now);
    if (left <= WAIVER_SOON_DAYS) {
      annotations.push(`::warning title=npm audit gate::waiver ${w.ghsa} (${w.package}) expires ${w.expires}, in ${left} day(s); owner ${owner(w)}: land the fix or renew it`);
    }
  }
  return annotations;
}

/** The verdict over the arms that fired, with its closing lines, and the exit code: the renderer decide() ends in. */
function renderVerdict({ diff, absolute, diffUnknownWhy, lines, annotations }) {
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
    "Fix: move the package to a patched version (a direct bump, a scoped npm update, or an overrides entry for a transitive), or drop it. " +
      `Until that fix lands, a waiver in ${WAIVERS_FILE} may own the advisory for at most ${WAIVER_MAX_DAYS} days: ` +
      "it names the plan and phase that fix it, and the scope it was judged in. A waiver does not cover the diff arm.",
  );
  if (diffUnknownWhy) {
    lines.push("The diff arm was not judged (UNKNOWN, above): with these fixed, the run has no verdict until the BASE audit can be read.");
  }
  return { exitCode, verdict: fired.join("+"), fired, lines, annotations, diff, absolute };
}

// ------------------------------------------------------------------ dates

/** Each date read is bounded; a GHSA is tried twice, with a pause between. */
export const DATE_TIMEOUT_MS = 20 * 1000;
export const DATE_RETRY_DELAY_MS = 3 * 1000;
const DATE_CONCURRENCY = 6;

function timeoutSignal(ms) {
  return typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(ms) : undefined;
}

/**
 * Read one advisory's dates from GitHub's global advisory API, tried twice.
 * Returns { created, published, reviewed, updated } or { unreadable: "<why>" }:
 * published = published_at, reviewed = github_reviewed_at (null when absent
 * or unreadable), updated = updated_at, and created = the later of published
 * and reviewed, the date the grace runs from (the header says why). A
 * github_reviewed_at that cannot be read is ignored, which can only shorten
 * the grace. A RunOutOfTime (the run budget spent before a request or a
 * pause) is thrown on; every other failure of a request is an { unreadable }
 * answer. Never prints a header: the token is in `headers`.
 */
export async function readAdvisoryDate(ghsa, { fetch, headers, pause = () => {}, timeoutMs = DATE_TIMEOUT_MS }) {
  let why = "not tried";
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (attempt > 1) await pause();
    try {
      const res = await fetch(`${ADVISORY_API}${ghsa}`, { headers, signal: timeoutSignal(timeoutMs) });
      if (!res.ok) {
        why = httpFailure(res);
        // Drain the body so the connection is released; its text is not printed.
        await res.text?.().catch(() => "");
        continue;
      }
      const body = await res.json();
      if (!isObject(body) || typeof body.ghsa_id !== "string" || body.ghsa_id.toLowerCase() !== ghsa.toLowerCase()) {
        why = "the answer is not this advisory";
        continue;
      }
      if (Number.isNaN(parseTime(body.published_at))) {
        why = "the answer has no readable published_at";
        continue;
      }
      const reviewed = parseTime(body.github_reviewed_at);
      return {
        created: !Number.isNaN(reviewed) && reviewed > parseTime(body.published_at) ? body.github_reviewed_at : body.published_at,
        published: body.published_at,
        reviewed: Number.isNaN(reviewed) ? null : body.github_reviewed_at,
        updated: typeof body.updated_at === "string" ? body.updated_at : null,
      };
    } catch (e) {
      if (e instanceof RunOutOfTime) throw e;
      why = failedRequest(e, timeoutMs);
    }
  }
  return { unreadable: why };
}

/** More pages than this is not an answer the gate reads as whole. */
const MAX_AFFECTING_PAGES = 20;

/**
 * Every advisory GitHub lists against `name`@`version`, withdrawn ones left
 * out, following the list's `next` links to the last page. Tried twice, from
 * the first page. Throws AuditUnreadable when it cannot be read whole, and a
 * RunOutOfTime is thrown on.
 */
export async function readAffecting({ name, version }, { fetch, headers, pause = () => {}, timeoutMs = DATE_TIMEOUT_MS }) {
  let why;
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (attempt > 1) await pause();
    try {
      return await affectingPages(name, version, { fetch, headers, timeoutMs });
    } catch (e) {
      if (e instanceof RunOutOfTime) throw e;
      why = e instanceof AuditUnreadable ? e.message : failedRequest(e, timeoutMs);
    }
  }
  throw new AuditUnreadable(`api.github.com's advisories for ${name}@${version}, bundled in ${BUNDLER}: ${why}`);
}

/** One attempt of readAffecting. */
async function affectingPages(name, version, { fetch, headers, timeoutMs }) {
  const found = [];
  let url = `${AFFECTING_API}${new URLSearchParams({ ecosystem: "npm", affects: `${name}@${version}`, per_page: "100" })}`;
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
function httpFailure(res) {
  return `HTTP ${res.status}${res.headers?.get?.("x-ratelimit-remaining") === "0" ? " (rate limit exhausted)" : ""}`;
}

/** A request that threw, as a reason prints it. */
function failedRequest(e, timeoutMs) {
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
function githubHeaders(env) {
  const headers = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "npm-audit-gate" };
  if (env.GITHUB_TOKEN) headers.Authorization = `Bearer ${env.GITHUB_TOKEN}`;
  return headers;
}

/** The real date reader. */
export function makeDateReader({ fetch, env, pause }) {
  return (ghsa) => readAdvisoryDate(ghsa, { fetch, headers: githubHeaders(env), pause });
}

/** The real reader of a bundled package's advisories. */
export function makeAffectingReader({ fetch, env, pause }) {
  return (pair) => readAffecting(pair, { fetch, headers: githubHeaders(env), pause });
}

// ------------------------------------------------------------------- gate

/** The audited files, by the names npm reads them under. */
const AUDITED_FILES = ["package.json", "package-lock.json"];

/**
 * Run one side's audit, tried twice unless its refusal repeats (AuditUnreadable's
 * `repeats`); returns a Map or throws AuditUnreadable.
 * `files` = { "package.json": text, "package-lock.json": text }.
 */
export async function auditWithRetry(files, audit, log, label, pause = () => {}) {
  // Which side failed, in the reason: an outage at BASE is not a fault of HEAD's lock.
  const side = ` (the ${label.toUpperCase()} audit)`;
  let packages;
  try {
    // A lock that does not parse is unreadable on every attempt: refused at once.
    packages = parseLock(files["package-lock.json"]);
  } catch (e) {
    if (e instanceof AuditUnreadable) throw new AuditUnreadable(`${e.message}${side}`, { repeats: e.repeats });
    throw e;
  }
  const listed = lockPackageCount(packages);
  // The control's lock is text in this script: naming LOCK_FILE for it would send the reader to a file nobody audited.
  const lockName = label === "control" ? "the control tree's lock" : LOCK_FILE;
  let lastErr;
  for (let attempt = 1; attempt <= 2; attempt++) {
    // A registry 429 or 503 is usually brief: wait before the second attempt rather than retrying into it.
    if (attempt > 1) await pause();
    try {
      return await auditOnce(files, audit, packages, listed, lockName);
    } catch (e) {
      if (!(e instanceof AuditUnreadable)) throw e;
      lastErr = e;
      log(`npm-audit-gate: ${label} audit attempt ${attempt} unreadable: ${e.message}`);
      if (e.repeats) break;
    }
  }
  throw new AuditUnreadable(`${lastErr.message}${side}`, { repeats: lastErr.repeats });
}

/**
 * One attempt of auditWithRetry: npm's report over `files`, its dependency
 * count checked against the `listed` packages of the lock's `packages` map,
 * with each advisory's scope read from that map; or AuditUnreadable, which
 * calls that lock `lockName`.
 */
async function auditOnce(files, audit, packages, listed, lockName) {
  const res = await audit(files);
  if (res.error) {
    // npm missing (ENOENT) or not executable (EACCES) stays so on a re-run; a child killed at its timeout may not.
    const missing = res.error.code === "ENOENT" || res.error.code === "EACCES";
    throw new AuditUnreadable(`npm did not run: ${printable(res.error.message ?? res.error, 300)}`, { repeats: missing });
  }
  let parsed;
  try {
    parsed = parseAudit(res.stdout ?? "");
  } catch (e) {
    // A refusal that leaves no JSON on stdout is quoted from npm's stderr. One
    // file loaded as both the user and the global config is one: npm 11.21.2
    // and 10.9.9 exit 1 with stdout empty and "double-loading config" on
    // stderr. An unknown option is not: both print the report, and only
    // 11.21.2 warns, on stderr (measured).
    const stderr = String(res.stderr ?? "").trim();
    if (e instanceof AuditUnreadable && stderr) {
      throw new AuditUnreadable(`${e.message}; npm stderr: ${printable(stderr, 400)}`, { repeats: e.repeats });
    }
    throw e;
  }
  // npm counts every package the lock lists. Fewer means it audited some
  // other tree, or only part of this one. npm takes the count from the tree
  // it loads from the lock, not from the registry, so a re-run counts the same.
  if (!(parsed.dependencyCount >= listed)) {
    throw repeating(
      `the report counts ${parsed.dependencyCount} dependencies but ${lockName} lists ${listed} packages, ` +
        "so npm audited some other tree or only part of this one",
    );
  }
  for (const a of parsed.values()) a.scope = scopeOf(a.nodes, packages);
  return parsed;
}

/** A run with no verdict: `message` says why, and `judged` what was judged and why no advisory is listed. */
function noVerdict(verdict, message, judged = "the tree was not judged, and no advisory is listed because none was read") {
  return {
    exitCode: EXIT.noVerdict,
    verdict,
    fired: [],
    lines: [`npm-audit-gate: FAIL (no verdict) — ${message}. This is not a clean result: ${judged}.`],
    annotations: [`::error title=npm audit gate::${message}`],
  };
}

/** Why a run the waivers' check or the control audit ends lists nothing, though its arms ran. */
const WITHHELD = "the pass is withheld because the audit's answer is in doubt, so no advisory is listed";

/** Which arms ran in a run no arm failed: the absolute arm always; the diff arm ran, was skipped, or is UNKNOWN. */
function armsThatRan(diff, diffUnknownWhy) {
  if (diffUnknownWhy) return "the absolute arm ran and fired on nothing, and the diff arm could not be judged";
  if (diff === null) return "the absolute arm ran and fired on nothing, and the diff arm was skipped";
  return "both arms ran and fired on nothing";
}

/**
 * The message for an AuditUnreadable `e` on `side` ("head", "base" or
 * "control"), with the remedy that fits it: a re-run, or, for a refusal a
 * re-run meets again, fixing its cause (HEAD), judging by hand what the change
 * introduces (BASE), or fixing its cause or repinning the control (CONTROL).
 */
function couldNotAudit(e, side) {
  const repeats = {
    head: "fix what it names first",
    base: "the diff arm cannot be judged against this BASE: a person judges what this change introduces",
    control: "fix what it names, or repin CONTROL_FILES/CONTROL_PAIR in the script if the control itself is at fault",
  };
  const remedy = e.repeats
    ? `a re-run meets the same refusal, so ${repeats[side]}`
    : "re-run the job, and if the npm registry is down, wait for it";
  return `could not audit: ${e.message} (UNKNOWN; ${remedy})`;
}

/**
 * The control audit of a run no arm failed: npm audits CONTROL_FILES as it
 * audited HEAD, and must report CONTROL_PAIR. Logs that it did and returns
 * null, or returns { verdict, message }, the no-verdict answer. Its report is
 * read here for that pair and goes nowhere else.
 */
async function controlDoubt(audit, log, pause) {
  const tree = `${CONTROL_PAIR.package} ${CONTROL_PAIR.version}`;
  const pair = `${CONTROL_PAIR.package} ${CONTROL_PAIR.ghsa}`;
  let reported;
  try {
    reported = await auditWithRetry(CONTROL_FILES, audit, log, "control", pause);
  } catch (e) {
    if (!(e instanceof AuditUnreadable)) throw e;
    return { verdict: "unknown", message: `${couldNotAudit(e, "control")}; the control tree (${tree}) must report ${pair}` };
  }
  if ([...reported.values()].some((a) => names(CONTROL_PAIR, a))) {
    log(`npm-audit-gate: control audit (${tree}) reported ${pair}: the audit source answers`);
    return null;
  }
  return {
    verdict: "control-pair-absent",
    message:
      `could not audit: the control audit (${tree}) reported ${reported.size} advisories and not ${pair}, which is known against it, ` +
      "so an audit that reports nothing cannot be told from a clean tree. Re-run the job; if it ends here again, check whether that " +
      "advisory was withdrawn or its range moved, and repin CONTROL_FILES/CONTROL_PAIR in the script",
  };
}

/**
 * The gate, with its I/O injected:
 *   resolveRev(rev)     -> commit sha | null   (null = unresolvable: exit 2)
 *   readFile(rev, path) -> string | null       (null = absent at that rev)
 *   audit(files)        -> { stdout, stderr?, error? }  files = { name: content }
 *   readDate(ghsa)      -> Promise<{created, published?, updated} | {unreadable}>
 *   readBundled(pair)   -> Promise<advisory[]>  GitHub's list for one bundled
 *                          { name, version }; throws AuditUnreadable
 *   now                 -> Date                (the grace and waiver clock)
 *   log(line), pause()  -> the audit retry's wait
 * `base` null runs the absolute arm only, saying `noBaseWhy`. `waiversOverride`
 * ({text, source}) replaces the waivers file at HEAD (a local evidence door).
 * Returns { exitCode, verdict, fired, lines, annotations, diff?, absolute? }.
 * Throws GateUsageError, and RunOutOfTime when the run budget is spent.
 */
export async function runGate({
  base,
  head,
  noBaseWhy = "",
  resolveRev,
  readFile,
  audit,
  readDate,
  readBundled,
  now = new Date(),
  log = () => {},
  pause = () => {},
  waiversOverride = null,
}) {
  const inputs = readGateInputs({ base, head, noBaseWhy, resolveRev, readFile, now, log, waiversOverride });
  if (inputs.result) return inputs.result;
  const { headFiles, baseFiles, waivers, waiversSource, waiversNote } = inputs;
  try {
    const { headAdvisories, bundled, diff, diffSkippedWhy, diffUnknownWhy } = await runAudits({ base, head, noBaseWhy, headFiles, baseFiles, audit, readBundled, log, pause });
    const unreadableDates = await readDates(headAdvisories, diff, waivers, readDate);
    const absolute = absoluteArm(headAdvisories, waivers, now);
    const result = decide({ diff, absolute, head: headAdvisories, now, diffSkippedWhy, diffUnknownWhy, unreadableDates, waiversNote, bundled });
    // Only a run no arm failed has its answer checked: a run an arm failed lists what the audit did report.
    if (result.fired.length) return result;
    const control = await controlDoubt(audit, log, pause);
    const absent = waivedPairsAbsent(headAdvisories, waivers, waiversSource);
    if (!control && !absent) return result;
    // Every cause is kept, a diff arm that is UNKNOWN (BASE's audit could not run) among them.
    const causes = [control?.message, absent, diffUnknownWhy].filter(Boolean).join("; separately, ");
    return noVerdict(control?.verdict ?? "waived-pairs-absent", causes, `${armsThatRan(diff, diffUnknownWhy)}; ${WITHHELD}`);
  } catch (e) {
    // Only HEAD's audit ends the run here: one at BASE leaves HEAD's read (runAudits), and the control's is answered in controlDoubt.
    if (!(e instanceof AuditUnreadable)) throw e;
    return noVerdict("unknown", couldNotAudit(e, "head"));
  }
}

/**
 * runGate's files and waivers: the gated files at HEAD and BASE, read by sha,
 * and the waivers at HEAD (or the override). Returns those, or { result }, a
 * no-verdict answer, when the waivers or a file HEAD needs cannot be read.
 */
function readGateInputs({ base, head, noBaseWhy, resolveRev, readFile, now, log, waiversOverride }) {
  const resolveOrThrow = (rev) => {
    const sha = resolveRev(rev);
    if (!sha) throw new GateUsageError(`revision ${rev} does not resolve to a commit`);
    return sha;
  };
  const headSha = resolveOrThrow(head);
  const baseSha = base === null ? null : resolveOrThrow(base);
  // The commits judged, by sha: a verdict names the tree it read, and every
  // file below is read by these shas, so a ref that moves during the run (a
  // local `--head main` in a shared checkout) cannot mix two commits.
  if (base === null) {
    log(`npm-audit-gate: auditing HEAD ${headSha} (${head}); no BASE: ${noBaseWhy}`);
  } else {
    log(`npm-audit-gate: auditing HEAD ${headSha} (${head}) against BASE ${baseSha} (${base})`);
  }
  const read = (sha) => Object.fromEntries(GATED_FILES.map((n) => [n, readFile(sha, n)]));
  const headFiles = read(headSha);
  const baseFiles = baseSha === null ? null : read(baseSha);

  const waiversSource = waiversOverride ? waiversOverride.source : WAIVERS_FILE;
  let waivers;
  try {
    waivers = parseWaivers(waiversOverride ? waiversOverride.text : readFile(headSha, WAIVERS_FILE), now, waiversSource);
  } catch (e) {
    // The budget running out is not a waivers fault: it ends the run as itself.
    if (e instanceof RunOutOfTime) throw e;
    return { result: noVerdict("waivers-unreadable", e.message) };
  }
  const waiversNote = waivers.absent
    ? `no ${WAIVERS_FILE} at ${head}: the waiver list is empty.`
    : `waivers from ${waiversSource}: ${waivers.valid.length} valid, ${waivers.expired.length} expired, ${waivers.problems.length} invalid.`;

  for (const n of GATED_FILES) {
    if (headFiles[n] === null) return { result: noVerdict("no-lockfile", `could not audit: ${n} is absent at ${head}`) };
  }
  return { headFiles, baseFiles, waivers, waiversSource, waiversNote };
}

/**
 * One side's advisories, npm's and the bundled packages': { advisories, pairs }.
 * `readOnce` answers a package version once per run, so BASE and HEAD judge the
 * same list. Throws AuditUnreadable, naming the side, as auditWithRetry does.
 */
async function auditSide(files, audit, readOnce, log, label, pause) {
  const advisories = await auditWithRetry(files, audit, log, label, pause);
  try {
    const pairs = bundledPairs(parseLock(files["package-lock.json"]));
    for (const pair of pairs) addBundled(advisories, pair, await readOnce(pair));
    return { advisories, pairs };
  } catch (e) {
    if (!(e instanceof AuditUnreadable)) throw e;
    throw new AuditUnreadable(`${e.message} (the ${label.toUpperCase()} audit)`, { repeats: e.repeats });
  }
}

/**
 * runGate's audits: HEAD's always, then BASE's only when the gated files
 * differ and BASE has both. Returns { headAdvisories, bundled (bundledNote's
 * line), diff, diffSkippedWhy, diffUnknownWhy }, diff null when the arm is skipped, or UNKNOWN because
 * BASE's audit could not run (diffUnknownWhy, its could-not-audit message,
 * says why; HEAD's was read, so
 * the absolute arm can still be judged). Throws AuditUnreadable for HEAD's.
 */
async function runAudits({ base, head, noBaseWhy, headFiles, baseFiles, audit, readBundled, log, pause }) {
  const toAudit = (files) => ({ "package.json": files[MANIFEST_FILE], "package-lock.json": files[LOCK_FILE] });
  const answers = new Map();
  const readOnce = async (pair) => {
    const id = `${pair.name}@${pair.version}`;
    if (!answers.has(id)) answers.set(id, await readBundled(pair));
    return answers.get(id);
  };
  const { advisories: headAdvisories, pairs } = await auditSide(toAudit(headFiles), audit, readOnce, log, "head", pause);
  const judged = { headAdvisories, bundled: bundledNote(pairs, headAdvisories) };
  if (base === null) return { ...judged, diff: null, diffSkippedWhy: noBaseWhy };
  if (GATED_FILES.every((n) => baseFiles[n] === headFiles[n])) {
    const diffSkippedWhy = `${GATED_FILES.join(" and ")} are byte-identical at ${base} and ${head} (BASE not audited).`;
    return { ...judged, diff: null, diffSkippedWhy };
  }
  let baseAdvisories;
  if (GATED_FILES.some((n) => baseFiles[n] === null)) {
    log(`npm-audit-gate: ${GATED_FILES.join(" or ")} is absent at ${base}; every HEAD advisory counts as introduced.`);
    baseAdvisories = new Map();
  } else {
    try {
      ({ advisories: baseAdvisories } = await auditSide(toAudit(baseFiles), audit, readOnce, log, "base", pause));
    } catch (e) {
      if (!(e instanceof AuditUnreadable)) throw e;
      return { ...judged, diff: null, diffSkippedWhy: "", diffUnknownWhy: couldNotAudit(e, "base") };
    }
  }
  return { ...judged, diff: diffArm(baseAdvisories, headAdvisories), diffSkippedWhy: "" };
}

/**
 * runGate's date reads: dates only where they decide a verdict or fill a
 * failure line. Sets each such advisory's dates and dateState, and returns
 * the ones whose date could not be read, each with why.
 */
async function readDates(headAdvisories, diff, waivers, readDate) {
  const introduced = new Set((diff?.introduced ?? []).map((a) => a.key));
  const needDates = [...headAdvisories.values()].filter((a) => isJudged(a.severity) && (introduced.has(a.key) || !coveringWaiver(waivers, a)));
  const dates = await readAdvisoryDates(
    needDates.map((a) => a.advisoryId),
    readDate,
  );
  const unreadableDates = [];
  for (const a of needDates) {
    const d = dates.get(a.advisoryId);
    if (d && !d.unreadable) {
      a.created = d.created;
      a.published = d.published ?? null;
      a.updated = d.updated;
      a.dateState = "read";
    } else {
      a.dateState = "unreadable";
      unreadableDates.push({ advisory: a, why: d?.unreadable ?? "no answer" });
    }
  }
  return unreadableDates;
}

// ---------------------------------------------------------------- BASE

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
 * frontend-npm-audit.yml runs on (pull_request, a push to main, schedule),
 * with each sha that is present 40 lowercase hex characters. Returns
 * { base, how }, with base null for a `schedule` run (no change to compare);
 * throws GateUsageError for any other event or ref, for a malformed sha, or
 * when no BASE can be determined.
 */
export function resolveBase(ctx, git, log = () => {}) {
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
      "this gate runs on pull_request, a push to main and schedule (frontend-npm-audit.yml); " +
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
  const deep = makeDeepener(git, head, log);
  if (ctx.eventName === "pull_request") return prBase(ctx, git, deep, log);
  return branchBase(ctx, git, head, deep, log);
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
function makeDeepener(git, head, log) {
  let step = 0;
  const deepenOnce = (tips) => {
    if (step > DEEPEN_STEPS.length || !git.isShallow()) return false;
    const shas = [head, ...tips];
    if (step < DEEPEN_STEPS.length) {
      const n = DEEPEN_STEPS[step++];
      log(`npm-audit-gate: the shallow history does not reach the comparison point; deepening it by ${n} commits.`);
      if (!git.fetch(shas, { deepen: n })) throw new Error(`git fetch --deepen=${n} failed`);
    } else {
      step++;
      log(`npm-audit-gate: deepening by ${DEEPEN_STEPS.join(" and ")} commits did not reach the comparison point; unshallowing.`);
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
function prBase(ctx, git, deep, log) {
  if (ctx.prHeadSha) {
    const second = git.revParse("HEAD^2");
    const first = second === ctx.prHeadSha ? git.revParse("HEAD^1") : null;
    if (first) {
      const payload = ctx.prBaseSha && ctx.prBaseSha !== first ? `; the event's base sha is ${ctx.prBaseSha}` : "";
      return { base: first, how: `HEAD^1 ${first}, the first parent of the merge commit whose second parent is the PR head${payload}` };
    }
    const why = second === ctx.prHeadSha ? "HEAD^1 does not resolve" : `HEAD^2 is ${second ?? "absent"}, not the PR head ${ctx.prHeadSha}`;
    log(`npm-audit-gate: BASE is not HEAD^1: ${why}; using the merge-base with the PR base.`);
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
function branchBase(ctx, git, head, deep, log) {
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
      log(`npm-audit-gate: push 'before' ${before} is not an ancestor of HEAD (force push?); using merge-base with main.`);
    } else {
      log(`npm-audit-gate: push 'before' ${before} could not be fetched, twice; using merge-base with main.`);
    }
  }
  const main = mainMergeBase(git, deep);
  if (main.base && main.base !== head) return { base: main.base, how: main.how };
  return headParentBase(git, deep, log);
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
function headParentBase(git, deep, log) {
  const parent = deep.deepened(() => git.revParse("HEAD^"), []);
  if (!parent) throw new GateUsageError("UNKNOWN BASE: no usable before, no merge-base with main, no HEAD^");
  log(
    "::warning title=npm audit gate::BASE fell back to HEAD^ (no usable push 'before' and no merge-base with main below HEAD). " +
      "Only the LAST commit's dependency changes are compared by the diff arm.",
  );
  return { base: parent, how: "HEAD^ (LAST RESORT)" };
}

// ---------------------------------------------------------------- real I/O

/**
 * Bounds on the gate's child processes, so a hang ends the gate's own run
 * with no verdict (exit 1, never a pass): each git call is killed at
 * GIT_TIMEOUT_MS, and each audit attempt at AUDIT_TIMEOUT_MS. A git call
 * killed at its bound throws, whichever git operation it was; a timed-out
 * audit is unreadable and retried once, after AUDIT_RETRY_DELAY_MS. Those
 * bounds alone do not keep the run inside the job's timeout-minutes, and a
 * job killed there concludes `cancelled`, which coord's main baseline does
 * not count as red. So the gate ends itself first, red: once RUN_BUDGET_MS is
 * spent budgeted() starts nothing more, and it kills each child at the
 * smaller of its bound and the time left.
 */
const GIT_TIMEOUT_MS = 3 * 60 * 1000;
const AUDIT_TIMEOUT_MS = 180 * 1000;
export const AUDIT_RETRY_DELAY_MS = 15 * 1000;

export const GIT_SPAWN_OPTIONS = Object.freeze({ encoding: "utf8", maxBuffer: 256 * 1024 * 1024, timeout: GIT_TIMEOUT_MS, killSignal: "SIGKILL" });

/**
 * The npm command for this platform. On Windows npm is npm.cmd, which only a
 * shell runs, and Node deprecates passing an argument list with `shell: true`
 * (DEP0190): the command is one string built from AUDIT_ARGS, which are
 * constants. Everywhere else npm runs with no shell.
 */
export function auditCommand(platform = process.platform) {
  return platform === "win32"
    ? { command: `npm ${AUDIT_ARGS.join(" ")}`, args: [], shell: true }
    : { command: "npm", args: [...AUDIT_ARGS], shell: false };
}

/** The `npm audit` child's spawn options (cwd `dir`, environment `env`). */
export function auditSpawnOptions(dir, env, platform = process.platform) {
  return {
    cwd: dir,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    shell: auditCommand(platform).shell,
    env,
    // A stalled registry connection surfaces as res.error, which auditWithRetry treats as unreadable.
    timeout: AUDIT_TIMEOUT_MS,
    killSignal: "SIGKILL",
  };
}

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
export function makeRealGit(spawn = spawnSync, log = () => {}) {
  // Every command: a git that did not run or was killed throws here.
  const run = (args, opts = {}) => {
    const r = gitRun(args, opts, spawn);
    if (r.error || r.signal) throw new Error(`git ${args[0]} failed: ${gitFailure(r)}`);
    return r;
  };
  const git = {
    revParse: (rev) => gitResolveRev(rev, spawn),
    isShallow: () => gitIsShallow(run),
    fetch: (shas, opts) => gitFetch(run, () => git.isShallow(), log, shas, opts),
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
function gitFetch(run, isShallow, log, shas, { depth, deepen, refetch = false }) {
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
  relayGitOutput(log, "git fetch", r.stdout, r.stderr);
  return r.status === 0;
}

/**
 * What a git command printed, one log line per line of it, each behind a
 * prefix and through printable(): no line of git's can start a physical line,
 * where `::` would begin a workflow command, and main() prints each through
 * logLine() like every other line.
 */
function relayGitOutput(log, what, ...texts) {
  for (const text of texts) {
    for (const line of String(text ?? "").split(/\r?\n/)) {
      if (line.trim()) log(`npm-audit-gate: ${what} said: ${printable(line, 400)}`);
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

/**
 * The audit child's environment: the parent's, minus every npm_config_*
 * variable (any case), NODE_ENV, NODE_OPTIONS and GITHUB_TOKEN, with the user and global
 * rc files pointed at two distinct empty files under `scratch` (one file for
 * both makes npm refuse to start: "double-loading config").
 */
export function auditEnv(parentEnv, scratch) {
  const env = Object.fromEntries(Object.entries(parentEnv).filter(([k]) => !STRIPPED_ENV_RE.test(k)));
  env.npm_config_userconfig = join(scratch, "empty-user-npmrc");
  env.npm_config_globalconfig = join(scratch, "empty-global-npmrc");
  env.npm_config_update_notifier = "false";
  return env;
}

/** Audit `files` (name -> content) with npm in a fresh temp dir. `spawn`, `env` and `platform` are injectable for tests. */
export function npmAudit(files, spawn = spawnSync, env = process.env, platform = process.platform) {
  const root = mkdtempSync(join(env.RUNNER_TEMP || tmpdir(), "npm-audit-gate-"));
  try {
    const dir = join(root, "tree");
    mkdirSync(dir);
    writeFileSync(join(root, "empty-user-npmrc"), "");
    writeFileSync(join(root, "empty-global-npmrc"), "");
    // Only the two audited files reach the tree: no .npmrc, no node_modules.
    for (const name of AUDITED_FILES) writeFileSync(join(dir, name), files[name]);
    const { command, args } = auditCommand(platform);
    const res = spawn(command, args, auditSpawnOptions(dir, auditEnv(env, root), platform));
    return { stdout: res.stdout, stderr: res.stderr, error: res.error };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** Wait `ms` without blocking the event loop. */
export function sleepMs(ms) {
  return new Promise((done) => setTimeout(done, ms));
}

// ---------------------------------------------------------------- run budget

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
export function budgeted(prims, deadline) {
  return {
    ...prims,
    spawn(cmd, args = [], opts = {}) {
      // npm's Windows command is one string (auditCommand): it is named, never printed.
      const what = cmd === "git" ? `git ${args[0]}` : "npm audit";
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

/** runGate's real dependencies (everything but base and head), over primitives(deps). */
export function realDeps(log, deps = {}) {
  const { sleep, spawn, env, fetch } = primitives(deps);
  return {
    resolveRev: (rev) => gitResolveRev(rev, spawn),
    readFile: (rev, path) => gitReadFile(rev, path, spawn),
    audit: (files) => npmAudit(files, spawn, env),
    readDate: makeDateReader({ fetch, env, pause: () => sleep(DATE_RETRY_DELAY_MS) }),
    readBundled: makeAffectingReader({ fetch, env, pause: () => sleep(DATE_RETRY_DELAY_MS) }),
    log,
    pause: () => sleep(AUDIT_RETRY_DELAY_MS),
  };
}

function writeSummary(lines, env) {
  if (!env.GITHUB_STEP_SUMMARY) return;
  try {
    appendFileSync(env.GITHUB_STEP_SUMMARY, summaryBlock(lines));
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
 * The CLI. It builds its git and runGate dependencies itself, from
 * primitives(deps): a test replaces any of them through `deps`. It starts the
 * run budget before any I/O, and every git and npm child, retry pause and
 * date read after that runs over budgeted().
 */
export async function main(argv, deps = {}) {
  const unbudgeted = primitives(deps);
  const deadline = makeDeadline(unbudgeted.clock);
  const prims = budgeted(unbudgeted, deadline);
  const { env, write } = prims;
  // Every line goes out through logLine(): the boundary that keeps a value
  // inside a line (a JSON parse error quoting the waivers file, an npm error)
  // from forming a workflow-command line of its own.
  const say = (l) => write(`${logLine(l)}\n`);
  const usage = (msg) => {
    say(escapeAnnotation(`::error title=npm audit gate::${msg}`));
    return EXIT.usage;
  };
  const cli = cliOptions(argv, env, prims.readLocal, say);
  if (cli.usage) return usage(cli.usage);

  let result;
  try {
    const chosen = chooseBase(cli, env, makeRealGit(prims.spawn, say), say);
    if (chosen.usage) return usage(chosen.usage);
    const { base, noBaseWhy } = chosen;
    result = await runGate({ base, head: cli.values.head, noBaseWhy, now: cli.now, waiversOverride: cli.waiversOverride, ...realDeps(say, prims) });
  } catch (e) {
    const code = exitForError(e);
    say(escapeAnnotation(`::error title=npm audit gate::${e.message}`));
    say(`npm-audit-gate: ${noVerdictRemedy(code)}`);
    writeSummary([`npm-audit-gate: no verdict (exit ${code}): ${e.message}`, `npm-audit-gate: ${noVerdictRemedy(code)}`], env);
    return code;
  }
  for (const l of result.lines) say(l);
  for (const a of result.annotations) say(escapeAnnotation(a));
  writeSummary(result.lines, env);
  return result.exitCode;
}

/**
 * main()'s command line, parsed and checked: { values, inActions, now,
 * waiversOverride }, or { usage: "<why>" } when it is refused. A local
 * evidence door that is open says so.
 */
function cliOptions(argv, env, readLocal, say) {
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
  const clock = localClock(values, say);
  if (clock.usage) return clock;
  const waivers = localWaivers(values, readLocal, say);
  if (waivers.usage) return waivers;
  return { values, inActions, now: clock.now, waiversOverride: waivers.waiversOverride };
}

/** The grace and waiver clock: now, or --now (a local evidence door). */
function localClock(values, say) {
  if (values.now === undefined) return { now: new Date() };
  const t = Date.parse(values.now);
  if (Number.isNaN(t)) return { usage: `--now ${values.now} is not a date` };
  const now = new Date(t);
  say(`npm-audit-gate: the clock is ${now.toISOString()} (--now, a local evidence door)`);
  return { now };
}

/** The waivers override: none, or the --waivers file (a local evidence door). */
function localWaivers(values, readLocal, say) {
  if (values.waivers === undefined) return { waiversOverride: null };
  let text;
  try {
    text = readLocal(values.waivers);
  } catch (e) {
    return { usage: `--waivers ${values.waivers} cannot be read: ${e.message}` };
  }
  say(`npm-audit-gate: waivers are read from ${values.waivers} (--waivers, a local evidence door), not from ${WAIVERS_FILE} at ${values.head}`);
  return { waiversOverride: { text, source: values.waivers } };
}

/**
 * This run's BASE: { base, noBaseWhy }, or { usage: "<why>" }. --no-base and
 * --base say it; in Actions resolveBase() decides it; a local run takes the
 * merge-base with the clone's own origin/main, with no fetch.
 */
function chooseBase({ values, inActions }, env, git, say) {
  if (values["no-base"]) return { base: null, noBaseWhy: "--no-base (a local evidence door): only the absolute arm runs." };
  if (values.base !== undefined) return { base: values.base, noBaseWhy: "" };
  if (inActions) {
    const ctx = { eventName: env.GITHUB_EVENT_NAME, ref: env.GITHUB_REF, prBaseSha: env.PR_BASE_SHA, prHeadSha: env.PR_HEAD_SHA, before: env.PUSH_BEFORE };
    const r = resolveBase(ctx, git, say);
    if (r.base === null) return { base: null, noBaseWhy: r.how };
    say(`npm-audit-gate: BASE=${r.base} (${r.how})`);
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
  say(`npm-audit-gate: BASE=${base} (local merge-base of ${values.head} with origin/main, not fetched)`);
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

if (isEntryPath(process.argv[1], import.meta.url)) {
  // exitCode, not exit(): stdout is a pipe in CI, and exit() can cut its tail.
  process.exitCode = await main(process.argv.slice(2));
}
