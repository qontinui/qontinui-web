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
 * The arms, the grace, the waiver rules, the verdict's rendering, the BASE
 * resolution and the bounded child-process plumbing live in
 * scripts/ci/audit-gate-core.mjs, which the pip audit gate
 * (scripts/ci/pip-audit-gate.mjs) shares. This file keeps what is npm's: how the
 * audit is run and read, the packages bundled in Monaco, and the control audit.
 *
 * Imports Node built-ins and that core only, so CI runs it with no install step. On Windows
 * (local evidence) npm is npm.cmd, which needs a shell: the audit command is
 * built from constant strings only.
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  AuditUnreadable,
  DATE_RETRY_DELAY_MS,
  DATE_TIMEOUT_MS,
  EXIT,
  GateUsageError,
  NPM_GATE,
  RunOutOfTime,
  absoluteArm,
  affectingPages,
  budgeted,
  canonicalGhsa,
  chooseBase,
  cliOptions,
  coveringWaiver,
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
  makeDateReader,
  makeDeadline,
  makeRealGit,
  names,
  noVerdict,
  noVerdictRemedy,
  none,
  parseWaivers,
  primitives,
  printable,
  readAdvisoryDates,
  repeating,
  severityRank,
  withoutBom,
  writeSummary,
} from "../../scripts/ci/audit-gate-core.mjs";

/** The core's names this gate's callers and tests read from here. */
export {
  ADVISORY_API,
  AFFECTING_API,
  AuditUnreadable,
  DATE_RETRY_DELAY_MS,
  DATE_TIMEOUT_MS,
  DEEPEN_STEPS,
  EXIT,
  GIT_SPAWN_OPTIONS,
  GRACE_CAP_DAYS,
  GRACE_DAYS,
  GateUsageError,
  IGNORED_SEVERITIES,
  RUN_BUDGET_MS,
  RunOutOfTime,
  STATE,
  WAIVER_MAX_DAYS,
  WAIVER_SOON_DAYS,
  absoluteArm,
  advisoryDate,
  budgeted,
  coveringWaiver,
  decide,
  diffArm,
  escapeAnnotation,
  exitForError,
  failureState,
  gitReadFile,
  gitResolveRev,
  gitRun,
  graceEndsAt,
  isEntryPath,
  isJudged,
  logLine,
  makeDateReader,
  makeDeadline,
  makeRealGit,
  noVerdictRemedy,
  parseWaivers,
  primitives,
  printable,
  readAdvisoryDate,
  readAdvisoryDates,
  resolveBase,
  shownSeverity,
  sleepMs,
  summaryBlock,
} from "../../scripts/ci/audit-gate-core.mjs";

/** Repo-relative paths, read from git at the judged revisions. */
export const MANIFEST_FILE = "frontend/package.json";
export const LOCK_FILE = "frontend/package-lock.json";
/** The two files whose identity decides "tree unchanged", and the only two audited. */
export const GATED_FILES = [MANIFEST_FILE, LOCK_FILE];
export const WAIVERS_FILE = NPM_GATE.waiversFile;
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
/** The package whose served bundle carries its own dependencies, and its place in the lock. */
const BUNDLER = "monaco-editor";
const BUNDLER_PATH = `node_modules/${BUNDLER}`;
const BUNDLED_PREFIX = `${BUNDLER}/`;
const GHSA_URL_RE = /^https:\/\/github\.com\/advisories\/(GHSA(?:-[23456789cfghjmpqrvwx]{4}){3})\/?$/i;
/** An npm package name, optionally scoped. */
const NPM_NAME_RE = /^(@[a-z0-9~][a-z0-9._~-]*\/)?[a-z0-9~][a-z0-9._~-]*$/i;
/** An exact version, as a bundle's pin must be. */
const EXACT_VERSION_RE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/;
/** Variables the audit child never inherits (any case): npm configuration, the scope switch, Node's preload options, the token. */
const STRIPPED_ENV_RE = /^(npm_config_.*|node_env|node_options|github_token)$/i;

/** Does this advisory or waiver package name a bundled package (`monaco-editor/<npm name>`)? */
const isBundledName = (name) => name.startsWith(BUNDLED_PREFIX);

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

// ------------------------------------------------------------------ dates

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
      return await affectingPages("npm", [`${name}@${version}`], { fetch, headers, timeoutMs });
    } catch (e) {
      if (e instanceof RunOutOfTime) throw e;
      why = e instanceof AuditUnreadable ? e.message : failedRequest(e, timeoutMs);
    }
  }
  throw new AuditUnreadable(`api.github.com's advisories for ${name}@${version}, bundled in ${BUNDLER}: ${why}`);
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

// ---------------------------------------------------------------- real I/O

const AUDIT_TIMEOUT_MS = 180 * 1000;
export const AUDIT_RETRY_DELAY_MS = 15 * 1000;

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

// ---------------------------------------------------------------- run budget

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

if (isEntryPath(process.argv[1], import.meta.url)) {
  // exitCode, not exit(): stdout is a pipe in CI, and exit() can cut its tail.
  process.exitCode = await main(process.argv.slice(2));
}
