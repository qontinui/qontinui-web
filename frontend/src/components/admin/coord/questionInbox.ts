/**
 * What the pending read of `/admin/coord/questions` is made of, in the
 * operator's terms.
 *
 * Measured 2027-01-01: of 276 pending operator rows, 188 were reports coord
 * files by itself (184 of them one sentence with other ids), 5 were policy
 * gaps and 83 were questions an agent wrote. In one newest-first list the
 * reports filled the first screen and no question was on it.
 *
 * The split reads coord's OWN marks in the row's `context` and nothing else: a
 * JSON object whose `source` is `coord.alerts`
 * (`alert_operator_questions.rs`), and the `POLICY_GAP ` prefix. A row with
 * neither mark is a question, so a new or unreadable shape is shown to the
 * operator rather than filed away.
 */

import { parseGapContext } from "@/components/admin/coord/policy-gap";
import type {
  AgentQuestionOption,
  AgentQuestionRow,
} from "@/components/admin/coord/questionStatus";

/** The kind that says a finished session left a step nobody watches. */
export const LEFT_BEHIND_KIND = "session_obligation_unresolved";

/** A question's own words, without the tag agents put before a policy gap. */
export function questionText(q: Pick<AgentQuestionRow, "question">): string {
  return q.question.replace(/^\s*policy[_ ]gap:\s*/i, "") || q.question;
}

/** What coord writes in the `context` of a question it files for an alert. */
export interface AutomaticReport {
  /** Coord's alert kind, e.g. `session_obligation_unresolved`. */
  kind: string;
  /** The step coord recommends, as one piece of text. */
  recommendation: string | null;
}

export function readAutomaticReport(
  q: Pick<AgentQuestionRow, "context">
): AutomaticReport | null {
  const raw = q.context?.trimStart();
  if (!raw?.startsWith("{")) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const body = parsed as Record<string, unknown>;
  if (body.source !== "coord.alerts") return null;
  return {
    kind: textOrNull(body.kind) ?? "other",
    recommendation: textOrNull(body.recommendation),
  };
}

function textOrNull(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v : null;
}

/**
 * A policy gap whose record can be read. One that carries the mark over a
 * broken record stays a question: the gap row could show nothing of it.
 */
export function isReadableGap(q: Pick<AgentQuestionRow, "context">): boolean {
  return parseGapContext(q.context) !== null;
}

/**
 * A row's `audience`, which `AgentQuestionRow` does not declare. `null` is
 * "this build does not send it": unknown, never "no audience".
 */
function rowAudience(row: unknown): string | null {
  if (row === null || typeof row !== "object") return null;
  const v = (row as Record<string, unknown>).audience;
  return typeof v === "string" && v ? v : null;
}

/**
 * Whether coord served rows put to someone other than `wanted`, so its filter
 * did not apply. Null when no row carries an audience: that proves nothing.
 */
export function audienceWasIgnored(
  rows: readonly unknown[],
  wanted: string
): boolean | null {
  const seen = rows.map(rowAudience).filter((a) => a !== null);
  return seen.length > 0 ? seen.some((a) => a !== wanted) : null;
}

export interface SplitInbox {
  /** Written by an agent, for the operator to decide. */
  questions: AgentQuestionRow[];
  /** Filed by coord itself for a condition it observed. */
  reports: AgentQuestionRow[];
  /** Policy gaps that block an agent; the Policy gaps tab lists them. */
  gaps: AgentQuestionRow[];
}

/** Every row lands in exactly one part, in the order it was served. */
export function splitInbox(rows: readonly AgentQuestionRow[]): SplitInbox {
  const out: SplitInbox = { questions: [], reports: [], gaps: [] };
  for (const row of rows) {
    if (isReadableGap(row)) out.gaps.push(row);
    else if (readAutomaticReport(row)) out.reports.push(row);
    else out.questions.push(row);
  }
  return out;
}

/** A row without a date goes last in either order: its age is not known. */
export function sortByAge(
  rows: readonly AgentQuestionRow[],
  oldestFirst: boolean
): AgentQuestionRow[] {
  return [...rows].sort((a, b) => {
    const x = a.created_at ?? "";
    const y = b.created_at ?? "";
    if (!x || !y) return x === y ? 0 : x ? -1 : 1;
    return oldestFirst ? x.localeCompare(y) : y.localeCompare(x);
  });
}

/** The earliest `created_at`, or null when no row carries one. */
export function oldestAskedAt(
  rows: readonly AgentQuestionRow[]
): string | null {
  return sortByAge(rows, true)[0]?.created_at ?? null;
}

// ---------------------------------------------------------------------------
// What a question is about
// ---------------------------------------------------------------------------

export interface QuestionSubject {
  /** `qontinui-web#2732`, or a plan's name without its date. */
  label: string;
  /** The same thing in full. */
  title: string;
  href: string;
  external: boolean;
}

/** The pull request or work unit the asker named, if it named one. */
export function questionSubject(
  q: Pick<AgentQuestionRow, "asked_about">
): QuestionSubject | null {
  const about = q.asked_about;
  if (!about || typeof about !== "object") return null;
  const { pr, work_unit_slug: slug } = about as Record<string, unknown>;
  if (pr && typeof pr === "object") {
    const { repo, number } = pr as Record<string, unknown>;
    if (
      typeof repo === "string" &&
      /^[\w.-]+\/[\w.-]+$/.test(repo) &&
      typeof number === "number"
    ) {
      return {
        label: `${repo.split("/")[1]}#${number}`,
        title: `${repo}#${number}`,
        href: `https://github.com/${repo}/pull/${number}`,
        external: true,
      };
    }
  }
  const name = textOrNull(slug);
  if (!name) return null;
  return {
    label: name.replace(/^\d{4}-\d{2}-\d{2}-/, "").replace(/-/g, " "),
    title: name,
    href: `/admin/coord/work-units/${encodeURIComponent(name)}`,
    external: false,
  };
}

/** The offered answers with what each one means, in the order served. */
export function questionChoices(
  q: Pick<AgentQuestionRow, "options">
): { label: string; description: string | null }[] {
  if (!Array.isArray(q.options)) return [];
  return (q.options as (AgentQuestionOption | string)[]).flatMap((o) => {
    if (typeof o === "string")
      return o ? [{ label: o, description: null }] : [];
    const label = o?.label ?? o?.value;
    return label ? [{ label, description: textOrNull(o.description) }] : [];
  });
}

// ---------------------------------------------------------------------------
// Automatic reports
// ---------------------------------------------------------------------------

interface KindText {
  title: string;
  ask: string;
}

/**
 * Coord's operator alert kinds (`alert_queue.rs`), in words. A kind that is
 * not listed shows its own name, so a new one is never hidden.
 */
const KIND_TEXT: Record<string, KindText> = {
  [LEFT_BEHIND_KIND]: {
    title: "Work that finished sessions left behind",
    ask: "The session that was to do this has ended, and nothing watches it now. Say whether the work is still wanted.",
  },
  runner_served_build_stale: {
    title: "Runners on an old build",
    ask: "Rebuild and restart the runner on each machine. Agents may not do this.",
  },
  runner_coord_credentials_missing: {
    title: "Runners that are signed out",
    ask: "Sign in on each machine.",
  },
  branch_protection_required_contexts: {
    title: "GitHub settings that block every pull request",
    ask: "Remove the required checks in the repository's settings.",
  },
  auth_group_mapping_tenant_missing: {
    title: "Sign-in groups that name a project that does not exist",
    ask: "Correct the group, or create the project.",
  },
  auth_client_aud_active_negation: {
    title: "Sign-in clients that do not match what coord expects",
    ask: "Correct the clients at the identity provider.",
  },
  config_missing_secret_grant: {
    title: "Secrets that production may not read",
    ask: "Grant the access before the next deploy.",
  },
  config_armed_but_inert: {
    title: "Settings that are on and do nothing",
    ask: "Supply what each one waits for, or turn it off.",
  },
  red_main_fixer_exhausted: {
    title: "Main branches that stayed broken",
    ask: "Automatic repair has stopped. Revert the change, or start one more repair.",
  },
};

export function reportKindText(kind: string): KindText {
  return (
    KIND_TEXT[kind] ?? {
      title: kind.replace(/_/g, " "),
      ask: "Open one to see what coord recommends.",
    }
  );
}

export interface ReportGroup extends KindText {
  kind: string;
  rows: AgentQuestionRow[];
}

/** One group per kind, the small ones first so a flood cannot bury them. */
export function groupReports(
  reports: readonly AgentQuestionRow[]
): ReportGroup[] {
  const byKind = new Map<string, AgentQuestionRow[]>();
  for (const row of reports) {
    const kind = readAutomaticReport(row)?.kind ?? "other";
    const rows = byKind.get(kind);
    if (rows) rows.push(row);
    else byKind.set(kind, [row]);
  }
  return [...byKind.entries()]
    .map(([kind, rows]) => ({ kind, rows, ...reportKindText(kind) }))
    .sort(
      (a, b) => a.rows.length - b.rows.length || a.title.localeCompare(b.title)
    );
}

export interface ReportLine {
  /** What the report is about, without the ids. */
  label: string;
  /** Why it stands, when coord's sentence says so. */
  why: string | null;
  /** The gate the left-behind work hangs on. */
  gateId: string | null;
}

/** `finished session S still owes gate G (ANCHOR): its watcher died (WHY) and N …` */
const LEFT_BEHIND =
  /^finished session \S+ still owes gate (\S+) \(([\s\S]+)\): its watcher died \(([\s\S]+)\) and \d+ regrade/;
const STALE_BUILD =
  /^Runner on (\S+) is serving a stale build: \S+ is (\d+) commit/;

/** Coord's words for how the watcher ended (`session_obligation_sweep.rs`). */
const WATCHER_END: readonly [RegExp, string][] = [
  [/work_abandoned/, "given up"],
  [/work_unreported/, "ended without a report"],
  [/spawn_failed/, "could not start"],
  [/^never_dispatched/, "never started"],
  [/^published_deferred/, "no runner took it"],
];

/**
 * `unit:<uuid>:<step>` or `claim:<kind>:<key>` without the parts that only
 * name the storage.
 */
function anchorLabel(anchor: string): string {
  return anchor
    .replace(/^unit:[0-9a-f-]{36}:/i, "")
    .replace(/^claim:[a-z_]+:/i, "");
}

/** A sentence this does not recognise is shown as coord wrote it. */
export function reportLine(q: Pick<AgentQuestionRow, "question">): ReportLine {
  const left = LEFT_BEHIND.exec(q.question);
  if (left?.[1] && left[2] && left[3]) {
    const reason = left[3];
    return {
      label: anchorLabel(left[2]),
      why: WATCHER_END.find(([re]) => re.test(reason))?.[1] ?? null,
      gateId: left[1],
    };
  }
  const stale = STALE_BUILD.exec(q.question);
  if (stale) {
    return {
      label: `${stale[1]}: ${stale[2]} commits behind main`,
      why: null,
      gateId: null,
    };
  }
  return { label: q.question, why: null, gateId: null };
}

// ---------------------------------------------------------------------------
// The one sentence at the top of the page
// ---------------------------------------------------------------------------

export interface InboxCounts {
  questions: number;
  gaps: number;
  /** Reports of a condition only the operator can clear. */
  ownHand: number;
  /** Rows exist that were not read, so every count is a minimum. */
  questionsPartial: boolean;
  gapsPartial: boolean;
}

function counted(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * What waits, or null when none of the rows read is waiting for a decision —
 * the caller then decides whether that is an all-clear or an unknown.
 */
export function inboxHeadline(
  c: InboxCounts,
  audience: "operator" | "agent" | null
): string | null {
  const parts: string[] = [];
  if (c.questions > 0) {
    parts.push(
      (c.questionsPartial ? "at least " : "") +
        counted(c.questions, "question", "questions")
    );
  }
  if (c.gaps > 0) {
    parts.push(
      (c.gapsPartial ? "at least " : "") +
        counted(c.gaps, "policy gap", "policy gaps")
    );
  }
  if (parts.length === 0) {
    if (c.ownHand === 0) return null;
    return `${c.questionsPartial ? "At least " : ""}${counted(
      c.ownHand,
      "report",
      "reports"
    )} only you can clear`;
  }
  const text = parts.join(" and ");
  const verb = c.questions + c.gaps === 1 ? "waits" : "wait";
  const whom = audience === "operator" ? "your decision" : "an answer";
  return `${text[0]?.toUpperCase()}${text.slice(1)} ${verb} for ${whom}`;
}
