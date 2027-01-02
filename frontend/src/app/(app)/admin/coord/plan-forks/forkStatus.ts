/**
 * `GET /api/v1/plan-library/divergent`, read for the operator.
 *
 * The route reports three things, and none of them is a job for a person
 * (every row was opened on 2027-01-02; plan
 * `2027-01-02-ux-operator-pages-batch-2` phase 7):
 *
 * - `groups`: one document stored more than once with different text. Nearly
 *   always one copy the runner's scan keeps up to date from the plans folder,
 *   beside copies nothing updates any more.
 * - `kind_forks`: two documents under one file name, usually a prompt and the
 *   report it led to. Grouping by `(kind, slug)` cannot see these.
 * - `contested_tenants`: one stored plan that two projects both saved. They
 *   share a row, so there are no copies to compare.
 *
 * This module says which copy the scan keeps up to date. That is a fact about
 * the scan, not a verdict on the text: no copy is called the right one, and a
 * copy that was saved AFTER the scanned one is raised as worth a look.
 *
 * Anything the route leaves out is unknown, never none.
 */

import {
  INERT,
  UNKNOWN_AMBER,
  type AttentionMap,
  type RowStatus,
  type StatusPalette,
} from "@/components/console";
import { describePlanStatus } from "@/components/admin/coord/planStatus";
import { kindLabel } from "../plan-library/types";
import { planTitle } from "../plans/planList";

// ---------------------------------------------------------------------------
// The wire shape. Mirrors `backend/app/schemas/plan_library.py`.
// ---------------------------------------------------------------------------

export interface DivergentVariant {
  id: string;
  kind: string;
  kind_locked: boolean;
  content_sha256: string;
  source_repo?: string | null;
  source_path?: string | null;
  title: string;
  status: string;
  current_version: number;
  updated_at: string;
  /**
   * Who stored this copy: `runner_scan` / `agent` / `operator`. Absent is
   * unknown; it is never taken to be `runner_scan`.
   */
  captured_by?: string | null;
}

/** Same `(kind, slug)`, different `content_sha256`. */
export interface DivergentGroup {
  kind: string;
  slug: string;
  variant_count: number;
  variants: DivergentVariant[];
}

/** Same `(slug, source_repo)`, different `kind`. */
export interface KindForkGroup {
  slug: string;
  source_repo?: string | null;
  /** A name used twice in BOTH families is served as two groups. */
  family?: "spec" | "plan";
  kinds: string[];
  variant_count: number;
  /** Exactly one copy is `kind_locked`, so the scan knows which to update. */
  resolvable: boolean;
  variants: DivergentVariant[];
}

/** One row two coord tenants both wrote. */
export interface ContestedTenantRow {
  id: string;
  kind: string;
  slug: string;
  source_repo?: string | null;
  /** The last tenant a write named, not an answer to whose the row is. */
  tenant_id?: string | null;
  tenant_source: string;
  updated_at: string;
}

export interface DivergentResponse {
  groups?: DivergentGroup[];
  total?: number;
  kind_forks?: KindForkGroup[];
  kind_fork_total?: number;
  contested_tenants?: ContestedTenantRow[];
  contested_tenant_total?: number;
  /** Rows no write has attributed to a tenant, so none could have contested. */
  tenant_unattributed_count?: number;
}

// ---------------------------------------------------------------------------
// The palette. Registered in `components/console/consoleSurfaces.ts`.
// ---------------------------------------------------------------------------

export type ForkKind =
  | "old_copy"
  | "not_scanned"
  | "newer_elsewhere"
  | "two_folders"
  | "not_known"
  | "same_name"
  | "updates_stopped"
  | "two_projects";

/**
 * No kind is `author`: there is no row a person must act on. `waiting` marks
 * the rows worth a look.
 */
export const FORK_ATTENTION_BY_KIND = {
  old_copy: "none",
  not_scanned: "none",
  newer_elsewhere: "waiting",
  two_folders: "waiting",
  not_known: "waiting",
  same_name: "none",
  updates_stopped: "waiting",
  two_projects: "none",
} satisfies AttentionMap<ForkKind>;

export const FORK_KIND_CLASS: Record<ForkKind, string> = {
  old_copy: INERT,
  not_scanned: INERT,
  newer_elsewhere: UNKNOWN_AMBER,
  two_folders: UNKNOWN_AMBER,
  not_known: UNKNOWN_AMBER,
  same_name: INERT,
  updates_stopped: UNKNOWN_AMBER,
  two_projects: INERT,
};

export const FORK_AUTHOR_GLYPH_KINDS: ReadonlySet<ForkKind> = new Set();

export const FORK_PALETTE: StatusPalette<ForkKind> = {
  badgeClass: FORK_KIND_CLASS,
  authorGlyphKinds: FORK_AUTHOR_GLYPH_KINDS,
};

function status(
  kind: ForkKind,
  label: string,
  reason: string
): RowStatus<ForkKind> {
  return { kind, label, reason, attention: FORK_ATTENTION_BY_KIND[kind] };
}

// ---------------------------------------------------------------------------
// One document, several copies
// ---------------------------------------------------------------------------

/** Two scanned copies both saved this recently: two folders in use. */
export const IN_USE_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * An agent that updates a plan saves the file, which the scan picks up, and
 * often posts the same update itself a minute later. An extra copy counts as
 * newer only when it was saved this much after the folder's.
 */
export const SAME_UPDATE_MS = 60 * 60 * 1000;

const SCANNED = "runner_scan";

function savedAt(variant: DivergentVariant): number {
  return Date.parse(variant.updated_at ?? "");
}

/**
 * Last saved first; a time that cannot be read goes last. `updated_at` moves on
 * any save, a corrected type included, so it is never called a change of text.
 */
export function orderVariants(
  variants: readonly DivergentVariant[]
): DivergentVariant[] {
  const key = (v: DivergentVariant) => {
    const at = savedAt(v);
    return Number.isNaN(at) ? -Infinity : at;
  };
  return [...variants].sort((a, b) => {
    const [x, y] = [key(a), key(b)];
    return x === y ? 0 : y - x;
  });
}

/**
 * The copy the scan keeps up to date: the scanned one that was saved last.
 * `null` when no copy is scanned, or when the route did not say who stored one
 * of them or when it was saved.
 */
export function scannedCopy(
  variants: readonly DivergentVariant[]
): DivergentVariant | null {
  if (!copiesAreKnown(variants)) return null;
  return orderVariants(variants).find((v) => v.captured_by === SCANNED) ?? null;
}

function copiesAreKnown(variants: readonly DivergentVariant[]): boolean {
  return (
    variants.length > 1 &&
    variants.every(
      (v) => typeof v.captured_by === "string" && !Number.isNaN(savedAt(v))
    )
  );
}

export type CopyRole =
  | "scanned"
  | "old"
  | "quiet"
  | "alongside"
  | "newer"
  | "in_use"
  | "plain";

/** What one copy is, beside the others of its group. */
export function copyRole(
  variant: DivergentVariant,
  variants: readonly DivergentVariant[],
  now: number
): CopyRole {
  const live = scannedCopy(variants);
  if (live === null) return "plain";
  if (variant.id === live.id) return "scanned";
  const later = savedAt(variant) - savedAt(live);
  if (later > SAME_UPDATE_MS) return "newer";
  if (later > 0) return "alongside";
  if (variant.captured_by !== SCANNED) return "old";
  // A scanned folder nobody changed looks the same as one no longer scanned.
  return now - savedAt(variant) < IN_USE_MS ? "in_use" : "quiet";
}

export const COPY_ROLE_LABEL: Record<CopyRole, string | null> = {
  scanned: "From the plans folder",
  old: "Extra copy",
  quiet: "From another folder",
  alongside: "Extra copy",
  newer: "Extra copy, saved later",
  in_use: "From a second folder",
  plain: null,
};

/** What is known about the copies beside the folder's, none of them newer. */
function describeExtras(roles: readonly CopyRole[]): string {
  if (roles.includes("alongside")) {
    return "An extra copy was saved within an hour after it. The texts differ; it may be the same update saved twice.";
  }
  const quiet = roles.filter((r) => r === "quiet").length;
  const old = roles.filter((r) => r === "old").length;
  const unchanged = "not changed in the last 14 days";
  if (quiet === 0) {
    return `Nothing updates the other${old > 1 ? "s" : ""} automatically.`;
  }
  if (old === 0) {
    return quiet > 1
      ? `The others have ${unchanged}.`
      : `The other has ${unchanged}.`;
  }
  return `A copy from another folder has ${unchanged}. Nothing updates the rest automatically.`;
}

export function describeContentFork(
  group: DivergentGroup,
  now: number
): RowStatus<ForkKind> {
  const { variants } = group;
  if (!copiesAreKnown(variants)) {
    return status(
      "not_known",
      "Source of a copy not known",
      "The library did not say which copy comes from the plans folder, so the copies need comparing."
    );
  }
  const roles = variants.map((v) => copyRole(v, variants, now));
  if (!roles.includes("scanned")) {
    return status(
      "not_scanned",
      `Saved ${variants.length} times`,
      "No copy comes from a scanned folder, so nothing updates them automatically."
    );
  }
  if (roles.includes("newer")) {
    return status(
      "newer_elsewhere",
      "Extra copy may be newer",
      "An extra copy was saved more than an hour after the one from the plans folder, so the newest text may not be in the folder. The copies need comparing."
    );
  }
  if (roles.includes("in_use")) {
    return status(
      "two_folders",
      "Updated from two folders",
      "Two folders both saved this document in the last 14 days. The copies need comparing."
    );
  }
  const live = scannedCopy(variants);
  const extra = variants.filter((v) => v.id !== live?.id);
  const many = extra.length > 1;
  const says = otherStatus(variants);
  return status(
    "old_copy",
    says !== null
      ? `Extra copy says ${says}`
      : many
        ? `${extra.length} extra copies`
        : "1 extra copy",
    `One copy follows the plans folder. ${describeExtras(roles)}`
  );
}

/**
 * The status an extra copy still gives when it is not the folder copy's: what
 * makes one plan show up twice, differently, in the plan list. `null` when
 * they agree, or when there is no folder copy to compare with.
 */
export function otherStatus(
  variants: readonly DivergentVariant[]
): string | null {
  const live = scannedCopy(variants);
  if (live === null) return null;
  const said = statusWords(live.status);
  const other = orderVariants(variants).find(
    (v) =>
      v.id !== live.id &&
      (v.status ?? "").trim() !== "" &&
      statusWords(v.status) !== said
  );
  return other ? statusWords(other.status) : null;
}

/** When an extra copy was last saved. */
export function extraCopySavedAt(
  variants: readonly DivergentVariant[]
): string | null {
  const live = scannedCopy(variants);
  const extra = orderVariants(variants).find((v) => v.id !== live?.id);
  return extra?.updated_at ?? null;
}

/** A stored status as words: `in_progress`, "`draft`", "SHIPPED …; fourth …". */
export function statusWords(raw: string | null | undefined): string {
  const text = (raw ?? "").replace(/`/g, "").trim();
  const known = describePlanStatus(text.replace(/[\s-]+/g, "_"));
  if (text === "" || known.recognised) return known.label;
  const words = text.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

// ---------------------------------------------------------------------------
// Two documents, one name
// ---------------------------------------------------------------------------

/** One name used twice in both families is two groups, so `family` is in it. */
export function kindForkKey(group: KindForkGroup): string {
  return `${group.slug}:${group.source_repo ?? "no-repo"}:${group.family ?? "no-family"}`;
}

/** "prompt and report": the types, in words. */
export function kindWords(group: KindForkGroup): string {
  return group.kinds.map((k) => kindLabel(k).toLowerCase()).join(" and ");
}

/** The library no longer knows which of the two its file is. */
function updatesStuck(group: KindForkGroup): boolean {
  return (
    !group.resolvable && group.variants.some((v) => v.captured_by === SCANNED)
  );
}

/**
 * `resolvable` is the route's own answer and is never worked out again here.
 * Only when NO copy has a fixed type can anybody change anything: fixing one
 * tells the scan which document to update.
 */
export function describeKindFork(group: KindForkGroup): RowStatus<ForkKind> {
  const { variants } = group;
  const sourceMissing = variants.some((v) => typeof v.captured_by !== "string");
  const sameText =
    variants.length > 1 &&
    new Set(variants.map((v) => v.content_sha256)).size === 1;
  const what = sameText
    ? `The same text is stored under two types: ${kindWords(group)}.`
    : `Separate documents share this file name: ${kindWords(group)}. All are kept.`;
  if (updatesStuck(group)) {
    const stopped = `${what} If the file changes, the library does not pick it up, because it cannot tell which one to update.`;
    if (!variants.some((v) => v.kind_locked)) {
      return status("updates_stopped", "Updates have stopped", stopped);
    }
    return status("same_name", "Same name", stopped);
  }
  if (sourceMissing && !group.resolvable) {
    return status(
      "not_known",
      "Source of a copy not known",
      `${what} The library did not say where each came from, so it is not known whether their updates have stopped.`
    );
  }
  return status("same_name", sameText ? "Same text twice" : "Same name", what);
}

// ---------------------------------------------------------------------------
// One plan, two projects
// ---------------------------------------------------------------------------

/**
 * One record, overwritten by each project in turn. The library only reads the
 * folder a document came from, so the file itself is safe; with no folder
 * recorded there may be no other copy of an overwritten text, and the row is
 * worth a look.
 */
export function describeTenantContest(
  row: ContestedTenantRow,
  project: string | null
): RowStatus<ForkKind> {
  const filed =
    project === null
      ? "The project it is filed under now could not be named."
      : `It is filed under ${project} now.`;
  return row.source_repo
    ? status(
        "two_projects",
        "Saved by two projects",
        `Two projects saved this document. The library keeps one record, so each save replaces the text and the project of the last. The file in its folder, ${row.source_repo}, is not touched. ${filed}`
      )
    : status(
        "two_projects",
        "Saved by two projects, no folder",
        `Two projects saved this document. The library keeps one record and no folder is recorded for it, so one project's text may have replaced the other's. ${filed}`
      );
}

// ---------------------------------------------------------------------------
// The whole read
// ---------------------------------------------------------------------------

export type ForkRow =
  | { type: "copies"; key: string; group: DivergentGroup }
  | { type: "name"; key: string; group: KindForkGroup };

export interface ForkList {
  /** Rows worth a look, from either list. */
  look: ForkRow[];
  copies: ForkRow[];
  names: ForkRow[];
  projects: ContestedTenantRow[];
  /** More than `projects.length` when the route capped its list. */
  projectsTotal: number | null;
  /** Documents with no project recorded: sharing cannot be seen for them. */
  noProject: number | null;
  /** A list the route did not send, or sent short of its own count. */
  unread: { copies: boolean; names: boolean; projects: boolean };
}

/** A copy that still gives another status first, then the last saved. */
const byWeight = (a: ForkRow, b: ForkRow) => {
  const differs = (r: ForkRow) =>
    r.type === "copies" && otherStatus(r.group.variants) !== null ? 1 : 0;
  const at = (r: ForkRow) =>
    Date.parse(extraCopySavedAt(r.group.variants) ?? "") || 0;
  return differs(b) - differs(a) || at(b) - at(a);
};

export function rowStatus(row: ForkRow, now: number): RowStatus<ForkKind> {
  return row.type === "copies"
    ? describeContentFork(row.group, now)
    : describeKindFork(row.group);
}

export function rowTitle(row: ForkRow): string {
  const { slug, variants } = row.group;
  const named = scannedCopy(variants) ?? orderVariants(variants)[0];
  return planTitle(named?.title, slug);
}

export function deriveForkList(res: DivergentResponse, now: number): ForkList {
  const groups = res.groups ?? [];
  const forks = res.kind_forks ?? [];
  const projects = res.contested_tenants ?? [];
  const copies = groups.map(
    (group): ForkRow => ({
      type: "copies",
      key: `${group.kind}:${group.slug}`,
      group,
    })
  );
  const names = forks.map(
    (group): ForkRow => ({ type: "name", key: kindForkKey(group), group })
  );
  const worthALook = (row: ForkRow) => rowStatus(row, now).attention !== "none";
  const calm = (row: ForkRow) => !worthALook(row);
  return {
    look: [...copies, ...names].filter(worthALook).sort(byWeight),
    copies: copies.filter(calm).sort(byWeight),
    names: names.filter(calm).sort(byWeight),
    projects,
    projectsTotal: res.contested_tenant_total ?? null,
    noProject: res.tenant_unattributed_count ?? null,
    unread: {
      copies: !Array.isArray(res.groups) || res.total !== groups.length,
      names:
        !Array.isArray(res.kind_forks) || res.kind_fork_total !== forks.length,
      projects:
        !Array.isArray(res.contested_tenants) ||
        res.contested_tenant_total !== projects.length,
    },
  };
}

/** `q` found in the title or the file name; `-` and spaces count as the same. */
export function matchesSearch(
  q: string,
  ...texts: (string | null | undefined)[]
): boolean {
  const plain = (s: string) =>
    s
      .toLowerCase()
      .replace(/\.md$/, "")
      .replace(/[\s_-]+/g, " ")
      .trim();
  const wanted = plain(q);
  return wanted === "" || texts.some((t) => plain(t ?? "").includes(wanted));
}

/** Documents two projects saved with no folder recorded: there are no copies
 *  to compare, and a text that was replaced cannot be seen here. */
function overwrittenNote(list: ForkList): string | null {
  const n = list.projects.filter((row) => !row.source_repo).length;
  return n === 0
    ? null
    : `${n} saved by two projects with no folder recorded: one text may have replaced the other`;
}

/** Names whose file the library stopped reading, with every type fixed. */
function stuckNote(list: ForkList): string | null {
  const n = list.names.filter(
    (row) => row.type === "name" && updatesStuck(row.group)
  ).length;
  return n === 0
    ? null
    : `${n} no longer updated from ${n === 1 ? "its file" : "their files"}`;
}

/** What cannot be seen about sharing, or `null` when everything can. */
export function noProjectNote(noProject: number | null): string | null {
  if (noProject === 0) return null;
  return noProject === null
    ? "how many have no project recorded is not known"
    : `sharing between projects not known for ${noProject.toLocaleString("en-US")}`;
}

export interface ForkHeadline {
  level: "green" | "amber" | "neutral";
  headline: string;
  detail?: string;
}

export function describeForks(
  list: ForkList | null,
  readFailed: boolean
): ForkHeadline {
  if (list === null) {
    return readFailed
      ? {
          level: "amber",
          headline: "The copies could not be read",
          detail: "Whether any plan has more than one copy is not known.",
        }
      : { level: "neutral", headline: "Reading the copies…" };
  }
  const stale = readFailed
    ? "The last refresh failed. This may be out of date."
    : undefined;
  const stopped = list.look.filter(
    (row) =>
      row.type === "name" &&
      describeKindFork(row.group).kind === "updates_stopped"
  ).length;
  const look = list.look.length;
  const compare = look - stopped;
  const partial =
    list.unread.copies || list.unread.names || list.unread.projects;
  if (look > 0) {
    return {
      level: "amber",
      headline: [
        compare === 0
          ? null
          : `${partial ? "At least " : ""}${
              compare === 1
                ? "1 document needs its copies compared"
                : `${compare} documents need their copies compared`
            }`,
        stopped === 0
          ? null
          : `${stopped} no longer updated until you confirm a type`,
      ]
        .filter((part) => part !== null)
        .join(" · "),
      detail: [
        stale ??
          (compare === 0
            ? "Open the row to confirm it."
            : "An agent can compare them. Whether one has started is not known here."),
        partial ? "Part of the list was not read." : null,
      ]
        .filter((part) => part !== null)
        .join(" "),
    };
  }
  if (partial) {
    return {
      level: "amber",
      headline: "Part of the list was not read",
      detail: stale ?? "No duplicate copy in the part that was read needs you.",
    };
  }
  if (readFailed) {
    return {
      level: "amber",
      headline: "No duplicate copy needed you at the last good read",
      detail: "The refresh since then failed.",
    };
  }
  const listed =
    list.copies.length + list.names.length + (list.projectsTotal ?? 0);
  const stuck = stuckNote(list);
  const notes = [overwrittenNote(list), stuck, noProjectNote(list.noProject)];
  return {
    // Green vouches for everything; the library never recorded some of it.
    level:
      stuck !== null
        ? "amber"
        : notes.every((note) => note === null)
          ? "green"
          : "neutral",
    headline: "No duplicate copy needs you",
    detail: [
      listed === 0
        ? "No document is stored with different texts"
        : `${listed.toLocaleString("en-US")} listed`,
      ...notes,
    ]
      .filter((part) => part !== null)
      .join(" · "),
  };
}
