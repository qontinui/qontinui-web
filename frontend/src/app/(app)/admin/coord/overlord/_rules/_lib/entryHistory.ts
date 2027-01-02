/**
 * When an entry was last changed, by whom, and how it read before. Coord keeps
 * whole versions of a document and not the changes of one entry, and one version
 * is a large text. So the change is searched for with as few of them as possible.
 */

import type { ProjectPin } from "@/services/http-client";
import type { PromptDocumentVersionMeta } from "../../../prompt-documents/types";
import { listVersions, readVersion } from "./documentRead";
import { changeKind } from "./ruleCompare";
import type { ChangeKind } from "./ruleCompare";
import { BY_AGENT, BY_OPERATOR } from "./ruleModel";
import type { Entry, OverlordDocument } from "./ruleModel";

/** One change of one entry. */
export interface EntryEdit {
  what: ChangeKind;
  /** How it read before; null when this change added it. */
  before: Entry | null;
  /** How it read from then on; null when this change removed it. */
  after: Entry | null;
  /** The version of the document that brought the change. */
  version: number;
  /** ISO 8601. */
  changedAt: string;
  /** "the operator", "an agent" or a name; null when nobody wrote it down. */
  by: string | null;
  /** The reason; null when nobody wrote it down. */
  note: string | null;
  /**
   * You made this change, and every one after it, on a page: so no program was
   * changed together with the text.
   */
  onlyOnPage: boolean;
}

/** Who made a change, when and why; null for what nobody wrote down. */
export interface Credit {
  /** ISO 8601 where a version tells the time, `YYYY-MM-DD` where a line names the day. */
  on: string | null;
  by: string | null;
  note: string | null;
}

/**
 * The credit for a change: who and why from the line that it left in the entry, or
 * else from the version that brought it. `version` is null when several could have.
 */
export function creditOf(
  before: Entry | null,
  after: Entry | null,
  version: PromptDocumentVersionMeta | null
): Credit {
  const line = after?.changed ?? null;
  const signed =
    line !== null &&
    JSON.stringify(line) !== JSON.stringify(before?.changed ?? null);
  return {
    on: version?.created_at ?? (signed ? line.date : null),
    by: signed ? line.by : version && authorOf(version),
    note: signed ? line.text : version && noteOf(version),
  };
}

/** Did the operator write it on a page? An agent can write in their name, too. */
export function writtenOnPage(version: PromptDocumentVersionMeta): boolean {
  return version.edited_by?.startsWith("operator:") ?? false;
}

/** Who wrote a version: "the operator", "an agent", or null when it is not said. */
function authorOf(version: PromptDocumentVersionMeta): string | null {
  if (writtenOnPage(version)) return BY_OPERATOR;
  const by = version.edited_by ?? "";
  return /^(agent|session|device):/.test(by) ? BY_AGENT : null;
}

/** Why a version was written; null when coord only counted its entries. */
function noteOf(version: PromptDocumentVersionMeta): string | null {
  const note = version.description ?? "";
  return note === "" || note.startsWith("recompiled from ") ? null : note;
}

/** All of an entry that a change can touch, except a request for one. */
export function textKey(entry: Entry | null): string {
  if (entry === null) return "";
  return JSON.stringify([
    entry.title,
    entry.when,
    entry.then,
    entry.except,
    entry.why,
    entry.words,
    entry.builtIn,
    entry.heldBy,
    entry.reach,
    entry.question,
    entry.kind,
    entry.rules,
    entry.state,
    entry.changed,
  ]);
}

/**
 * The newest change among `versions` (newest first; the first one holds the entry
 * as it reads now), or null when it reads the same in all of them. Goes back in
 * growing strides until the entry reads differently, then halves the gap. So it
 * can pass over a change that was undone again and left no line in the entry.
 */
export async function lastChange(
  versions: readonly PromptDocumentVersionMeta[],
  read: (version: number) => Promise<Entry | null>
): Promise<EntryEdit | null> {
  const last = versions.length - 1;
  const at = async (index: number) => {
    const version = versions[index];
    return version ? read(version.version_number) : null;
  };
  const after = await at(0);
  const readsTheSame = async (index: number) =>
    textKey(await at(index)) === textKey(after);

  let same = 0;
  let different: number | null = null;
  for (let stride = 1; different === null; stride *= 2) {
    if (same >= last) return null;
    const index = Math.min(same + stride, last);
    if (await readsTheSame(index)) same = index;
    else different = index;
  }
  while (different - same > 1) {
    const middle = Math.floor((same + different) / 2);
    if (await readsTheSame(middle)) same = middle;
    else different = middle;
  }

  const version = versions[same];
  if (version === undefined) return null;
  const before = await at(different);
  const { by, note } = creditOf(before, after, version);
  return {
    what: changeKind(before, after) ?? "changed",
    before,
    after,
    version: version.version_number,
    changedAt: version.created_at,
    by,
    note,
    onlyOnPage: writtenOnPage(version),
  };
}

/** The `steps`-th newest change of an entry, 1 being the last one. */
export async function findEdit(
  name: OverlordDocument,
  id: string,
  steps: number,
  pin: ProjectPin
): Promise<EntryEdit | null> {
  const read = async (version: number) => {
    const { entries } = await readVersion(name, version, pin);
    return entries.find((e) => e.id === id) ?? null;
  };
  let versions = await listVersions(name, pin);
  let edit: EntryEdit | null = null;
  let onlyOnPage = true;
  for (let step = 1; step <= steps; step += 1) {
    edit = await lastChange(versions, read);
    if (edit === null) return null;
    const { version } = edit;
    versions = versions.filter((v) => v.version_number < version);
    onlyOnPage &&= edit.onlyOnPage;
  }
  return edit && { ...edit, onlyOnPage };
}
