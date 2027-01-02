/**
 * What a gate waits for, in words.
 *
 * `conditionOf` gives one line per gate. It reads on its own ("#4760 lands in
 * qontinui-coord") and after "when" and "until". Two gates with the same key
 * wait for the same thing, and the page shows it once.
 *
 * Coord's own names of the kinds are on the Gates page only.
 */

import type { AskedQuestion, GateRow, ServedPlanWait } from "./types";
import { phaseWords } from "./phaseLabels";
import { statusKindOf } from "./statusWords";
import {
  askedWords,
  counted,
  dayAndTimeWords,
  durationWords,
  listWords,
  msOf,
  repoName,
  withoutMarks,
} from "./words";

export type WaitKind =
  | "date"
  | "pull_request"
  | "plan"
  | "repository"
  | "change"
  | "question"
  | "approval"
  | "tests"
  | "release"
  | "session"
  | "database"
  | "measurement"
  | "other";

/** The word in the first column of a line. */
export const WAIT_LABEL: Record<WaitKind, string> = {
  date: "Date",
  pull_request: "Pull request",
  plan: "Plan",
  repository: "Repository",
  change: "Change",
  question: "Question",
  approval: "Approval",
  tests: "Tests",
  release: "Release",
  session: "Session",
  database: "Database",
  measurement: "Measurement",
  other: "Other",
};

const NO_WORDS = "A condition is met that this page cannot put into words";

/** What a gate of each kind waits for, when nothing but its kind is known. */
const KINDS: ReadonlyMap<string, readonly [WaitKind, string]> = new Map([
  ["time_elapsed", ["date", "A date comes"]],
  ["pr_merged", ["pull_request", "A pull request lands"]],
  ["pr_conflicting", ["pull_request", "A pull request no longer fits"]],
  ["repo_intake", ["repository", "A repository has room for new work"]],
  ["content_matches", ["change", "A change arrives"]],
  ["file_exists", ["change", "A new file arrives"]],
  ["ref_exists", ["change", "A branch or a version arrives"]],
  ["branch_reapable", ["change", "An old branch can be deleted"]],
  ["unit_status", ["plan", "Another plan gets further"]],
  ["unit_ready", ["plan", "Another plan is ready"]],
  ["plan_ready", ["plan", "Another plan is ready"]],
  ["question_answered", ["question", "A question gets its answer"]],
  ["operator_approval", ["approval", "Somebody approves something"]],
  ["pr_ci_green", ["tests", "The tests of a pull request pass"]],
  ["ci_green", ["tests", "The tests of a version pass"]],
  ["pr_head_first_verdict", ["tests", "The first test result is there"]],
  ["pr_ci_red", ["tests", "The tests of a pull request fail"]],
  ["commit_live", ["change", "A change reaches the main branch"]],
  ["deploy_healthy", ["release", "A new version runs"]],
  ["runner_served_sha", ["release", "A new version runs on a computer"]],
  ["release_in_sync", ["release", "The published version is the newest one"]],
  ["claim_terminal", ["session", "Another session finishes its work"]],
  ["schema_object_exists", ["database", "The database has a new part"]],
  ["migration_at_head", ["database", "The database has its newest form"]],
  ["sql_count", ["database", "A count in the database reaches its mark"]],
  ["metric_threshold", ["measurement", "A measured value reaches its mark"]],
  ["gate_cleared", ["other", "Another wait ends"]],
  ["alert_open", ["other", "An alert is raised"]],
  ["allocation_available", ["other", "A computer has room for work"]],
  ["infra_drift_clear", ["other", "The servers are as described"]],
]);

/** The word and the line for a gate of which only the kind is known. */
export function kindWords(kind: string): { label: string; line: string } {
  const [word, line] = KINDS.get(kind) ?? (["other", NO_WORDS] as const);
  return { label: WAIT_LABEL[word], line };
}

export interface Condition {
  /** Equal for two gates that wait for the same thing. */
  key: string;
  kind: WaitKind;
  /** What must happen, without a full stop. A date that is counted from
   *  another wait reads "3 days after #4760 lands in qontinui-coord". */
  line: string;
  /** Tells two things apart whose lines read the same. */
  apart: string | null;
  /** When it ends by itself; only for a wait that is nothing but a date. */
  dueAt: number | null;
  /** The pull requests it waits for. */
  pullRequests: { repo: string; number: number }[];
  /** The name of the plan it waits for, when coord served it. */
  plan: string | null;
  /** Whole sentences for the opened line. */
  explain: string[];
  /** Why it can never end; null when it still can. */
  impossible: string | null;
}

/** What the words for one gate need beside the gate itself. */
export interface ConditionContext {
  /** The name of the plan the gate belongs to. */
  slug: string;
  /** The phases the gate is for, as its label names them. */
  phases: readonly string[];
  /** The other plan it waits for, when coord served its title. */
  otherPlan: ServedPlanWait | null;
  /** The question it waits for, when that was read. */
  question: AskedQuestion | null;
}

/** What `clear` is for a kind whose parts are missing or not text. */
const NOT_SAID = "something coord does not name";

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function condition(
  kind: WaitKind,
  key: string,
  line: string,
  more: Partial<Condition> = {}
): Condition {
  return {
    key: `${kind}:${key}`,
    kind,
    line,
    apart: null,
    dueAt: null,
    pullRequests: [],
    plan: null,
    explain: [],
    impossible: null,
    ...more,
  };
}

/** "for phase 15", "for phases 10, 11 and 12", or nothing. */
function forPhases(phases: readonly string[]): string {
  const words = phaseWords(phases);
  return words ? ` for ${words}` : "";
}

/** The last part of a path, which is what a person recognises. */
function fileName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1) || path;
}

/** The pull requests that took over from a closed one. */
const SUCCESSOR =
  /declared successor ([\w.-]+\/[\w.-]+)#(\d+) (\(open\)|landed)/g;

function pullRequestCondition(g: GateRow): Condition {
  const repo = text(g.predicate.repo);
  const number = g.predicate.pr_number;
  if (!repo || typeof number !== "number")
    return condition("pull_request", g.gate_id, "A pull request lands");
  const reason = g.verdict_reason ?? "";
  // Coord goes on waiting for the one that replaced a closed pull request and
  // says so only in this text.
  const closed = CLOSED.test(reason);
  const named = closed
    ? [...reason.matchAll(SUCCESSOR)]
        .map((m) => ({
          repo: m[1] ?? repo,
          number: Number(m[2]),
          landed: m[3] === "landed",
        }))
        // The text can name one twice.
        .filter(
          (p, i, all) =>
            all.findIndex((o) => o.repo === p.repo && o.number === p.number) ===
            i
        )
    : [];
  const stillOpen = named.filter((p) => !p.landed);
  const successors = stillOpen.length > 0 ? stillOpen : named;
  const landed = successors.length > 0 && stillOpen.length === 0;
  const waitsFor = (
    successors.length > 0 ? successors : [{ repo, number }]
  ).map((p) => ({ repo: p.repo, number: p.number }));
  const repos = new Set(waitsFor.map((p) => p.repo.toLowerCase()));
  const nameOf = (p: { repo: string; number: number }) =>
    repos.size === 1 ? `#${p.number}` : `#${p.number} in ${repoName(p.repo)}`;
  const names = listWords([...new Set(waitsFor.map(nameOf))]);
  const where =
    repos.size === 1 ? ` in ${repoName(waitsFor[0]?.repo ?? repo)}` : "";
  return condition(
    "pull_request",
    waitsFor.map((p) => `${p.repo}#${p.number}`.toLowerCase()).join("+"),
    landed
      ? `Coord notices that ${names} landed${where}`
      : `${names} ${waitsFor.length === 1 ? "lands" : "land"}${where}`,
    {
      pullRequests: waitsFor,
      explain:
        successors.length > 0
          ? [
              `${successors.length === 1 ? "It" : "They"} replaced #${number}, which was closed without landing.`,
            ]
          : closed
            ? [
                `#${number} was closed without landing. Coord looks for the one that replaces it.`,
              ]
            : [],
    }
  );
}

/** Coord's ways to say that a pull request closed without landing. */
const CLOSED = /closed unmerged|closed without (?:merging|landing)/;

const BACKLOG =
  /^repo_backlog ([\d.]+)d \((\d+) open \/ ([\d.]+) per day, max ([\d.]+)\)/;

function repositoryCondition(g: GateRow): Condition {
  const repo = text(g.predicate.repo) ?? NOT_SAID;
  const backlog = BACKLOG.exec(g.verdict_reason ?? "");
  return condition(
    "repository",
    repo.toLowerCase(),
    `${repoName(repo)} has room for new work`,
    {
      explain: backlog
        ? [
            `${counted(Number(backlog[2]), "pull request is", "pull requests are")} open there. At ${backlog[3]} a day that is ${backlog[1]} days of work.`,
            `New work may start at ${backlog[4]} days or less.`,
          ]
        : ["New work starts there when enough open pull requests have landed."],
    }
  );
}

/** The year 9999 stands for "counted from another gate, which still waits". */
const FAR_AHEAD = Date.UTC(9000, 0, 1);

function dateCondition(g: GateRow): Condition {
  const since = msOf(text(g.predicate.since));
  const seconds = g.predicate.duration_secs;
  const ms = typeof seconds === "number" ? seconds * 1000 : null;
  if (since === null || ms === null)
    return condition(
      "other",
      g.gate_id,
      "A date comes that coord does not name"
    );
  if (since >= FAR_AHEAD) {
    return condition(
      "date",
      `${text(g.predicate.since_gate) ?? g.gate_id}+${ms}`,
      `${ms === 0 ? "Directly" : durationWords(ms)} after another wait ends`,
      { explain: ["The time is counted from the end of another wait."] }
    );
  }
  const dueAt = since + ms;
  return condition("date", String(dueAt), dayAndTimeWords(dueAt), { dueAt });
}

function changeCondition(g: GateRow, phases: readonly string[]): Condition {
  const repo = text(g.predicate.repo) ?? NOT_SAID;
  const path = text(g.predicate.path) ?? "";
  const isNew = g.predicate.kind === "file_exists";
  return condition(
    "change",
    `${repo}:${path}:${text(g.predicate.pattern) ?? ""}`.toLowerCase(),
    `${isNew ? "A new file" : "A change"}${forPhases(phases)} arrives in ${repoName(repo)}`,
    {
      apart: fileName(path) || null,
      explain: path
        ? [
            isNew
              ? `The file ${path} must be there.`
              : `The file ${path} must have a certain text in it.`,
          ]
        : [],
    }
  );
}

const TAG = /^refs\/tags\/(.+)$/;

function refCondition(g: GateRow): Condition {
  const repo = text(g.predicate.repo) ?? NOT_SAID;
  const ref = text(g.predicate.ref_name) ?? "";
  const tag = TAG.exec(ref)?.[1];
  return condition(
    tag ? "release" : "change",
    `${repo}:${ref}`.toLowerCase(),
    tag
      ? `Version ${tag} of ${repoName(repo)} is published`
      : `A branch arrives in ${repoName(repo)}`,
    { apart: tag ? null : ref.replace(/^refs\/heads\//, "") }
  );
}

/** What another plan must reach, as the end of "“X” …". */
const REACHES: Readonly<Record<string, string>> = {
  shipped: "ships",
  vetted: "is checked and ready to build",
  vetted_unattested: "is checked and ready to build",
  ready: "is ready to start",
  in_progress: "is started",
  superseded: "is replaced",
  obsolete: "is given up",
};

export const reachesWords = (status: string): string =>
  REACHES[status] ?? `reaches the status “${status}”`;

/** Why a plan with this status can no longer ship; null when it still can. */
function whyItIsOver(status: string): string | null {
  switch (statusKindOf(status)) {
    case "replaced":
      return "another plan replaced it";
    case "given_up":
      return "it was given up";
    default:
      return null;
  }
}

export function planWaitCondition(
  other: ServedPlanWait | null,
  key: string,
  wantedWord: string | null
): Condition {
  const wanted = (other?.wanted ?? wantedWord ?? "shipped").toLowerCase();
  const reaches = reachesWords(wanted);
  // Two gates may want different things of one plan: those are two waits.
  const wait = (plan: string) => `${plan}:${wanted}`;
  if (!other) return condition("plan", wait(key), `Another plan ${reaches}`);
  const title =
    withoutMarks((other.title ?? "").replace(/^\s*plan\s*[:—–]\s*/i, "")) ||
    other.slug;
  const status = other.status?.toLowerCase() ?? "";
  const over = whyItIsOver(status);
  return condition(
    "plan",
    wait(other.slug ?? key),
    `${title ? `“${title}”` : "Another plan"} ${reaches}`,
    {
      plan: other.status === null ? null : other.slug,
      explain: [
        ...(other.class === "stalled"
          ? [
              "That plan has stopped as well, so nothing moves it at the moment.",
            ]
          : []),
        ...(other.slug === null
          ? ["That plan is gone, or it belongs to another project."]
          : other.status === null
            ? ["Coord knows no plan of this name."]
            : []),
      ],
      impossible: wanted === status ? null : over,
    }
  );
}

function questionCondition(g: GateRow, asked: ConditionContext): Condition {
  const id = text(g.predicate.question_id) ?? g.gate_id;
  const { question } = asked;
  if (!question) return condition("question", id, "A question gets its answer");
  const words = `“${askedWords(question.text, 160)}”`;
  return condition(
    "question",
    id,
    !question.open
      ? `Coord notices that the question ${words} was ${question.withdrawn ? "called off" : "answered"}`
      : question.forOperator
        ? `You answer ${words}`
        : `An agent answers ${words}`,
    { explain: [question.text] }
  );
}

function approvalCondition(g: GateRow): Condition {
  const prompt = text(g.predicate.prompt);
  const who =
    g.clearance_audience === "operator" ? "You approve" : "An agent approves";
  if (!prompt)
    return condition(
      "approval",
      g.gate_id,
      `${who} something that has no text`
    );
  // Two gates with the same text are two things to approve.
  return condition(
    "approval",
    g.gate_id,
    `${who} “${askedWords(prompt, 160)}”`,
    { explain: [prompt] }
  );
}

/** Coord looks whether the commit is on the main branch, not whether it runs. */
function commitCondition(g: GateRow): Condition {
  const repo = text(g.predicate.repo) ?? NOT_SAID;
  const sha = text(g.predicate.commit_sha) ?? "";
  const ref = (text(g.predicate.on_ref) ?? "").replace(/^refs\/heads\//, "");
  return condition(
    "change",
    `commit:${repo}:${sha}:${ref}`.toLowerCase(),
    `A change reaches ${ref ? `the branch ${ref}` : "the main branch"} of ${repoName(repo)}`,
    { apart: sha ? sha.slice(0, 7) : null }
  );
}

function releaseCondition(g: GateRow): Condition {
  const sha =
    text(g.predicate.expected_rev) ?? text(g.predicate.expected_sha) ?? "";
  const device = text(g.predicate.device_id);
  const what =
    text(g.predicate.service) ?? repoName(text(g.predicate.repo) ?? NOT_SAID);
  return condition(
    "release",
    `${what}:${sha}:${device ?? ""}`.toLowerCase(),
    device
      ? `The new version of ${what} runs on the computer that needs it`
      : `The new version of ${what} runs`,
    { apart: sha ? sha.slice(0, 7) : null }
  );
}

function testsCondition(g: GateRow): Condition {
  const repo = text(g.predicate.repo) ?? NOT_SAID;
  const number = g.predicate.pr_number;
  const sha = text(g.predicate.head_sha) ?? "";
  const first = g.predicate.kind === "pr_head_first_verdict";
  const red = /CI is RED/.test(g.verdict_reason ?? "");
  const version = sha ? `version ${sha.slice(0, 7)}` : "a version";
  const of = typeof number === "number" ? `#${number}` : version;
  return condition(
    "tests",
    `${repo}:${number ?? sha}:${first}`.toLowerCase(),
    first
      ? `The first test result of ${of} in ${repoName(repo)} is there`
      : `The tests of ${of} in ${repoName(repo)} pass`,
    {
      explain: red
        ? ["They fail at the moment. It waits for a new version of the work."]
        : [],
    }
  );
}

function sessionCondition(g: GateRow, slug: string): Condition {
  const key = text(g.predicate.resource_key) ?? g.gate_id;
  if (key.startsWith("plan:") && key.slice(5).split(":")[0] === slug)
    return condition(
      "session",
      key,
      "The session that works on this plan stops"
    );
  return condition("session", key, "Another session finishes its work");
}

const COUNT_MARK: Readonly<Record<string, string>> = {
  gte: "reaches",
  gt: "goes above",
  lte: "falls to",
  lt: "falls below",
  eq: "is",
};

function databaseCondition(g: GateRow): Condition {
  const { kind, n } = g.predicate;
  const op = text(g.predicate.op) ?? "gte";
  if (kind === "migration_at_head")
    return condition(
      "database",
      `head:${text(g.predicate.schema) ?? ""}`,
      "The database has its newest form"
    );
  if (kind === "sql_count")
    return condition(
      "database",
      `count:${text(g.predicate.query_id) ?? g.gate_id}:${String(g.predicate.op)}:${String(g.predicate.n)}`,
      typeof n === "number"
        ? `A count in the database ${COUNT_MARK[op] ?? "reaches the mark of"} ${n}`
        : "A count in the database reaches its mark"
    );
  const object = text(g.predicate.object) ?? NOT_SAID;
  const column = text(g.predicate.column);
  return condition(
    "database",
    `object:${text(g.predicate.schema) ?? ""}.${object}.${column ?? ""}`,
    column
      ? `The database has the column ${column} in ${object}`
      : `The database has ${object}`
  );
}

function measurementCondition(g: GateRow): Condition {
  const metric = text(g.predicate.metric) ?? g.gate_id;
  const labels = JSON.stringify(g.predicate.labels ?? {});
  return condition(
    "measurement",
    `${metric}:${labels}:${String(g.predicate.op)}:${String(g.predicate.value)}`,
    "A measured value reaches its mark",
    {
      explain: /^metric_family_undeclared/.test(g.verdict_reason ?? "")
        ? ["Nothing reports this value at the moment."]
        : [],
    }
  );
}

/** What one gate waits for. `gate_cleared` is not here: it waits for another
 *  gate, and `waits.ts` follows it there. */
export function conditionOf(g: GateRow, context: ConditionContext): Condition {
  switch (g.predicate.kind) {
    case "time_elapsed":
      return dateCondition(g);
    case "pr_merged":
      return pullRequestCondition(g);
    case "repo_intake":
      return repositoryCondition(g);
    case "content_matches":
    case "file_exists":
      return changeCondition(g, context.phases);
    case "ref_exists":
      return refCondition(g);
    case "unit_status":
    case "unit_ready":
      return planWaitCondition(
        context.otherPlan,
        text(g.predicate.work_unit_id) ?? g.gate_id,
        text(g.predicate.status) ?? text(g.predicate.ready_status)
      );
    case "question_answered":
      return questionCondition(g, context);
    case "operator_approval":
      return approvalCondition(g);
    case "pr_ci_green":
    case "ci_green":
    case "pr_head_first_verdict":
      return testsCondition(g);
    case "commit_live":
      return commitCondition(g);
    case "deploy_healthy":
    case "runner_served_sha":
      return releaseCondition(g);
    case "claim_terminal":
      return sessionCondition(g, context.slug);
    case "schema_object_exists":
    case "migration_at_head":
    case "sql_count":
      return databaseCondition(g);
    case "metric_threshold":
      return measurementCondition(g);
    case "allocation_available":
      return condition(
        "other",
        `place:${text(g.predicate.repo) ?? ""}`,
        `A computer has room for work on ${repoName(text(g.predicate.repo) ?? NOT_SAID)}`
      );
    case "infra_drift_clear":
      return condition(
        "other",
        "infrastructure",
        "The servers are as their description says"
      );
    case "release_in_sync":
      return condition(
        "release",
        `published:${text(g.predicate.repo) ?? ""}`,
        "The published version is the newest one"
      );
    case "plan_ready":
      return condition("other", `old:${g.gate_id}`, "Another plan is ready", {
        impossible: "coord no longer checks this kind of wait",
      });
    default:
      return condition("other", g.gate_id, NO_WORDS, {
        explain: [
          `Coord calls it “${String(g.predicate.kind).replace(/_/g, " ")}”.`,
        ],
      });
  }
}

// ---------------------------------------------------------------------------
// The last check
// ---------------------------------------------------------------------------

/** How coord's text begins when a check could not run. It says nothing about
 *  the work. Coord serves no field for it. */
const COULD_NOT_RUN =
  /^(?:cannot evaluate:|claim liveness unknown\b|\/metrics assemble exceeded|probe could not be trusted\b|repo_intake UNKNOWN\b|deployed rev unknown\b|indeterminate \()|declared-successor probe could not be trusted|land of declared successor \S+ could not be read/;
/** How it begins when coord stopped trying and closed the gate. */
const GAVE_UP = /^unevaluable for \d+ consecutive evaluations/;

export function couldNotBeChecked(g: Pick<GateRow, "verdict_reason">): boolean {
  return COULD_NOT_RUN.test(g.verdict_reason ?? "");
}

export function checkWasGivenUp(g: Pick<GateRow, "verdict_reason">): boolean {
  return GAVE_UP.test(g.verdict_reason ?? "");
}

/** Why a gate that failed can never end, in words. */
export function whyItFailed(g: GateRow): string {
  const reason = g.verdict_reason ?? "";
  if (checkWasGivenUp(g)) return "coord stopped checking it";
  if (g.verdict.trim().toLowerCase() === "misconfigured")
    return "coord cannot check it";
  if (CLOSED.test(reason)) return "it was closed without landing";
  if (/^CI check failed/.test(reason)) return "they failed";
  if (/^expired unmet/.test(reason)) return "that did not happen in time";
  if (/target gate .* (?:is failed|was withdrawn)|referenced gate/.test(reason))
    return "that wait can no longer end";
  if (/^not_met attested/.test(reason))
    return "somebody recorded that it can no longer happen";
  return g.predicate.kind === "operator_approval"
    ? "it was refused"
    : "that did not happen";
}

/** Why the last check could not run, where coord's text lets it be said. */
export function whyNotChecked(g: Pick<GateRow, "verdict_reason">): string {
  const reason = g.verdict_reason ?? "";
  const why = /rate-limit|secondary rate limit/i.test(reason)
    ? "GitHub did not allow more requests"
    : /timed out|timeout|pool acquire|waiting for a slot/i.test(reason)
      ? "coord was too busy"
      : "the check failed";
  return `Last time this could not be checked: ${why}. This says nothing about the work.`;
}
