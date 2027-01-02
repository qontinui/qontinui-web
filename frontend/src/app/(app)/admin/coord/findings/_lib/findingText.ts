/**
 * findingText — what a finding says to a person: plain words for its sort, its
 * title without filing marks, its text as a document, the things it is about as
 * links, and the page's search. Pure functions, no JSX.
 *
 * Findings are notes agents write for each other, so most of them carries
 * internal spellings; each is turned into words or into a link here.
 */

import { dossierSlug, type CoordFindingRow } from "./findingStatus";
import { dossierHref } from "../../dossiers/_lib/dossierDeepLink";

/** The subject agents file a note under when it is meant for the operator. */
export const OPERATOR_TOPIC = "operator-notify";

/** coord's `kind` of a progress report. */
const PROGRESS_KIND = "status";

/** coord's five kinds, in words. An unknown one has no word and shows none. */
const KIND_LABEL: Record<string, string> = {
  gotcha: "Pitfall",
  caveat: "Limitation",
  investigation: "Investigation",
  status: "Progress",
  dossier: "Dossier",
};

export function kindLabel(kind: string | null | undefined): string | null {
  return KIND_LABEL[(kind ?? "").trim()] ?? null;
}

export function isProgressReport(row: Pick<CoordFindingRow, "kind">): boolean {
  return row.kind === PROGRESS_KIND;
}

export type FindingsView =
  | "found"
  | "gotcha"
  | "caveat"
  | "investigation"
  | "status"
  | "you"
  | "unread"
  | "all";

interface ViewDef {
  id: FindingsView;
  label: string;
  /** What the strip calls the rows: one, many. */
  one: string;
  many: string;
  kind?: string;
  topic?: string;
  triaged?: boolean;
}

/**
 * The one choice beside the search. "What was found" is the unfiltered read
 * with progress reports left out on screen: coord takes one kind a read, and
 * a sort this page does not know must stay visible.
 */
export const FINDINGS_VIEWS: readonly ViewDef[] = [
  { id: "found", label: "What was found", one: "finding", many: "findings" },
  {
    id: "gotcha",
    label: "Pitfalls",
    one: "pitfall",
    many: "pitfalls",
    kind: "gotcha",
  },
  {
    id: "caveat",
    label: "Limitations",
    one: "limitation",
    many: "limitations",
    kind: "caveat",
  },
  {
    id: "investigation",
    label: "Investigations",
    one: "investigation",
    many: "investigations",
    kind: "investigation",
  },
  {
    id: "status",
    label: "Progress reports",
    one: "progress report",
    many: "progress reports",
    kind: PROGRESS_KIND,
  },
  {
    id: "you",
    label: "Written for you",
    one: "finding written for you",
    many: "findings written for you",
    topic: OPERATOR_TOPIC,
  },
  {
    id: "unread",
    label: "Not yet read by the steward",
    one: "finding the steward has not read",
    many: "findings the steward has not read",
    triaged: false,
  },
  { id: "all", label: "Everything", one: "finding", many: "findings" },
];

export function viewOf(id: string | null | undefined): ViewDef {
  return (
    FINDINGS_VIEWS.find((v) => v.id === id) ?? (FINDINGS_VIEWS[0] as ViewDef)
  );
}

/** The subject, without the `dossier:` filing mark. */
export function displayTopic(row: Pick<CoordFindingRow, "topic">): string {
  return (row.topic ?? "").trim().replace(/^dossier:/, "");
}

/** `DOSSIER-CONTRIB <slug> — ` and its siblings: filing marks, not the title. */
const FILING_MARK =
  /^(?:DOSSIER-[A-Z]+|RETRACTED)\s+\S+?(?:\s*(?:—|–|-)\s+|:\s+)/;

export function displayTitle(row: Pick<CoordFindingRow, "title">): string {
  const title = (row.title ?? "").trim();
  if (title === "") return "(untitled finding)";
  // A retracted finding must still say so.
  if (title.startsWith("RETRACTED")) return title;
  const bare = title.replace(FILING_MARK, "").trim();
  return bare === "" ? title : bare;
}

/**
 * What makes findings one row: their title, and all the row says beside it:
 * for whom it is, of which sort, and from which dossier. One without a title
 * is alone.
 */
export function titleKey(
  row: Pick<
    CoordFindingRow,
    "title" | "finding_id" | "topic" | "kind" | "artifact_refs"
  >
): string {
  if (!(row.title ?? "").trim()) return row.finding_id;
  const topic = (row.topic ?? "").trim();
  return JSON.stringify([
    displayTitle(row).toLowerCase(),
    topic === OPERATOR_TOPIC,
    (row.kind ?? "").trim(),
    dossierSlug(row) ?? (topic.startsWith("dossier:") ? topic.slice(8) : ""),
  ]);
}

/** Findings with one title: one row. */
export interface FindingGroup {
  key: string;
  /** The one the row shows. */
  lead: CoordFindingRow;
  /** Every loaded one with this title, the lead among them. */
  members: readonly CoordFindingRow[];
}

/**
 * One group for each title among `rows`, led by the first. Its members come
 * from `loaded`, so the count is the same wherever the row stands.
 */
export function groupByTitle(
  rows: readonly CoordFindingRow[],
  loaded: readonly CoordFindingRow[]
): FindingGroup[] {
  const all = new Map<string, Map<string, CoordFindingRow>>();
  for (const row of [...loaded, ...rows]) {
    const key = titleKey(row);
    const group = all.get(key) ?? new Map<string, CoordFindingRow>();
    if (!group.has(row.finding_id)) group.set(row.finding_id, row);
    all.set(key, group);
  }
  const groups = new Map<string, FindingGroup>();
  for (const lead of rows) {
    const key = titleKey(lead);
    if (groups.has(key)) continue;
    groups.set(key, {
      key,
      lead,
      members: [...(all.get(key)?.values() ?? [lead])],
    });
  }
  return [...groups.values()];
}

/**
 * The text as markdown that reads as it was written. Agents write half
 * markdown: lists and code are meant, but a line break is meant too (markdown
 * would join the lines), and a lone `*`, `_`, `~` or `<` is a path, a name or
 * "about" (markdown would swallow it). Code and addresses are left alone.
 */
export function findingMarkdown(body: string): string {
  return body
    .replace(/\r\n?/g, "\n")
    .split(
      /(```[\s\S]*?(?:```|$)|`[^`\n]+`|https?:\/\/[^\s<>]+|(?:^|\n\n)(?: {4}|\t)(?!\s*(?:[-*+]|\d+[.)]) )[^\n]*(?:\n(?: {4}|\t)[^\n]*)*)/
    )
    .map((part, i) =>
      i % 2 === 1
        ? part
        : part
            .replace(/(^|\n)([ \t]*)\*(?= )/g, "$1$2-")
            .replace(/(^|[^*\\])\*(?!\*)/g, "$1\\*")
            .replace(/(?<!\\)[_~<]/g, "\\$&")
            .replace(/(?<!\n)\n(?!\n)/g, "  \n")
    )
    .join("");
}

export interface AboutLink {
  key: string;
  label: string;
  href: string;
  external: boolean;
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const PR_KEY = /^(?:pr:)?([\w.-]+\/[\w.-]+)#(\d+)(?::.*)?$/;
const GATE_KEY = new RegExp(`^gate:(${UUID})$`, "i");
const SESSION_KEY = new RegExp(`^(?:claude-)?session:(${UUID})$`, "i");
const PLAN_KEY = /^(?:plan:)?(\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9-]*)$/;
const DOCUMENT_KEY = /^prompt_document:([^/\s]+)\/(\S+)$/;
const REPO_KEY = /^(?:repo:)?([\w.-]+\/[\w.-]+)$/;

const words = (slug: string) => slug.replace(/[-_]+/g, " ").trim();

function linkOf(key: string): Omit<AboutLink, "key"> | null {
  let m = PR_KEY.exec(key);
  if (m) {
    const repo = m[1] as string;
    return {
      label: `${repo.split("/").pop()} #${m[2]}`,
      href: `https://github.com/${repo}/pull/${m[2]}`,
      external: true,
    };
  }
  m = GATE_KEY.exec(key);
  if (m) {
    return {
      label: `Gate ${m[1]?.slice(0, 8)}`,
      href: `/admin/coord/gates?gate=${m[1]}`,
      external: false,
    };
  }
  m = SESSION_KEY.exec(key);
  if (m) {
    return {
      label: `Session ${m[1]?.slice(0, 8)}`,
      href: `/sessions/${m[1]}`,
      external: false,
    };
  }
  m = PLAN_KEY.exec(key);
  if (m) {
    const stem = m[1] as string;
    return {
      label: `Plan: ${words(stem.slice(11))}`,
      href: `/admin/coord/plans?q=${encodeURIComponent(stem)}`,
      external: false,
    };
  }
  m = DOCUMENT_KEY.exec(key);
  if (m) {
    const qs = new URLSearchParams({ kind: m[1] ?? "", name: m[2] ?? "" });
    return {
      label: `Document: ${words(m[2] ?? "")}`,
      href: `/admin/coord/prompt-documents?${qs}`,
      external: false,
    };
  }
  return null;
}

/** The things a finding names that have a page, once each, in its own order. */
export function aboutLinks(
  row: Pick<CoordFindingRow, "resource_keys" | "topic" | "artifact_refs">,
  slug: string | null
): AboutLink[] {
  const out = new Map<string, AboutLink>();
  const topic = (row.topic ?? "").trim();
  const dossier =
    slug ??
    (topic.startsWith("dossier:") ? topic.slice("dossier:".length) : "");
  if (dossier !== "") {
    const href = dossierHref(dossier);
    out.set(href, {
      key: href,
      label: `Dossier: ${words(dossier)}`,
      href,
      external: false,
    });
  }
  for (const raw of row.resource_keys ?? []) {
    const link = linkOf(raw.trim());
    if (link && !out.has(link.href)) {
      out.set(link.href, { key: link.href, ...link });
    }
  }
  return [...out.values()];
}

/** The repositories a finding names, `owner/name`, once each. */
export function reposOf(
  rows: readonly Pick<CoordFindingRow, "resource_keys">[]
): string[] {
  const out = new Set<string>();
  for (const row of rows) {
    for (const raw of row.resource_keys ?? []) {
      const key = raw.trim();
      const repo = PR_KEY.exec(key)?.[1] ?? REPO_KEY.exec(key)?.[1];
      // `scripts/land.sh` has a repository's shape; a file ending gives it away.
      if (repo && !/\.[a-z]{1,5}$/i.test(repo)) out.add(repo);
    }
  }
  return [...out];
}

const plain = (s: string) => s.toLowerCase().replace(/[-_\s]+/g, " ");

/** Every word of `q` is somewhere in the finding. */
export function matchesSearch(row: CoordFindingRow, q: string): boolean {
  const text = plain(
    [row.title, row.topic, row.body, ...(row.resource_keys ?? [])]
      .filter(Boolean)
      .join("\n")
  );
  return plain(q)
    .split(" ")
    .every((word) => text.includes(word));
}

/**
 * The names coord may have filed `q` under. coord matches a subject OR any of
 * the keys, whole and exactly, so one read finds every live finding about a
 * subject, repository, pull request or plan, however old.
 */
export function exactNames(
  q: string,
  known: { repos: readonly string[]; topics: readonly string[] }
): { topic: string; resourceKeys: string } | null {
  const text = q.trim();
  // coord splits its key list on commas.
  if (text.length < 2 || text.includes(",")) return null;
  const pull = /github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/.exec(text);
  const name = pull ? `${pull[1]}#${pull[2]}` : text;
  const keys = new Set([
    name,
    `repo:${name}`,
    `plan:${name}`,
    `dossier:${name}`,
    `pr:${name}`,
  ]);
  // `qontinui-web`, `qontinui-web#12` and `#12` leave out part of the name.
  const short = /^([\w.-]*)(#\d+)?$/.exec(name);
  if (short) {
    for (const repo of known.repos) {
      if (short[1] !== "" && repo.split("/").pop() !== short[1]) continue;
      keys.add(`${repo}${short[2] ?? ""}`);
      keys.add(`${short[2] ? "pr" : "repo"}:${repo}${short[2] ?? ""}`);
    }
  }
  // A subject on screen is asked for as it was filed, `dossier:` and capitals
  // included; one typed from memory in the spelling agents use.
  const filed = known.topics.find((topic) => displayTopic({ topic }) === text);
  return {
    topic: filed ?? text.toLowerCase().replace(/\s+/g, "-"),
    // coord takes at most 100.
    resourceKeys: [...keys].slice(0, 100).join(","),
  };
}

/** Milliseconds of `created_at`, or `null`. */
export function createdMs(
  row: Pick<CoordFindingRow, "created_at">
): number | null {
  const ms = Date.parse(row.created_at ?? "");
  return Number.isNaN(ms) ? null : ms;
}

/** The oldest readable age among the rows, in ms since epoch, or `null`. */
export function oldestMs(
  rows: readonly Pick<CoordFindingRow, "created_at">[]
): number | null {
  let oldest: number | null = null;
  for (const row of rows) {
    const ms = createdMs(row);
    if (ms !== null && (oldest === null || ms < oldest)) oldest = ms;
  }
  return oldest;
}

/** "40 minutes", "5 hours", "3 days". */
export function spanWords(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  const [n, unit] =
    minutes < 100
      ? [minutes, "minute"]
      : minutes < 48 * 60
        ? [Math.round(minutes / 60), "hour"]
        : [Math.round(minutes / 1440), "day"];
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
}

/** A pause this long between two openings of the page makes it a new visit. */
export const VISIT_GAP_MS = 30 * 60_000;

/**
 * When this browser last looked, before this visit, and what to store now. A
 * reload inside one visit keeps the earlier answer, so "new" does not vanish
 * because the page was refreshed.
 */
export function nextVisit(
  stored: string | null,
  now: number
): { previous: number | null; store: string } {
  let previous: number | null = null;
  let current: number | null = null;
  try {
    const v: unknown = JSON.parse(stored ?? "null");
    if (v && typeof v === "object") {
      const { previous: p, current: c } = v as Record<string, unknown>;
      if (typeof p === "number" && p <= now) previous = p;
      if (typeof c === "number" && c <= now) current = c;
    }
  } catch {
    // Not ours or damaged: as if this browser had never looked.
  }
  if (current !== null && now - current > VISIT_GAP_MS) previous = current;
  return { previous, store: JSON.stringify({ previous, current: now }) };
}
