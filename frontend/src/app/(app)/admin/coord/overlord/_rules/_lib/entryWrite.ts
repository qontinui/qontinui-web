/**
 * One write to one entry of the overlord's documents. No React.
 *
 * The document is read again first, and nothing is sent when the entry is not what
 * the person saw. Coord takes a change without asking on which version it was made,
 * so another one can still land in between: then there is one version more than
 * expected, and the message says so. When the answer to a write is lost, the
 * document says whether it was saved; if it does not, the result is `unknown`,
 * never "not saved".
 */

import { httpStatusOf } from "@/components/admin/coord/httpStatus";
import { isWriteFailureUnknown } from "@/components/admin/coord/writeOutcome";
import {
  createPromptDocumentClause,
  updatePromptDocumentClause,
} from "@/lib/api/operations/coordPromptDocuments";
import type { ProjectPin } from "@/services/http-client";
import type {
  Clause,
  ClauseCreate,
  ClauseUpdate,
} from "../../../prompt-documents/types";
import { NO_CONNECTION, readFailure } from "../../_shared/readFailure";
import type { ServedDocument } from "./documentRead";
import { sameRow } from "./ruleCompare";
import { COMMENTS_DOCUMENT, newId } from "./ruleModel";
import type { Entry, OverlordDocument } from "./ruleModel";

/** `message` is one or two plain sentences, ready to be shown. */
export type WriteResult =
  | {
      ok: true;
      /** As coord kept it; null when it was saved and could not be read back. */
      entry: Entry | null;
      message: string;
    }
  | {
      ok: false;
      /**
       * `refused`: nothing was saved. `changed_meanwhile`: nothing was saved,
       * because `now` is not what the page showed (null: it is gone).
       * `unknown`: it may have been saved, and repeating it saves nothing twice.
       */
      why: "refused" | "changed_meanwhile" | "unknown";
      message: string;
      now: Entry | null;
    };
export type Failure = Extract<WriteResult, { ok: false }>;

/** What the page gives its writes. */
export interface WritingPage {
  name: OverlordDocument;
  /** The entries the person looks at. */
  shown: () => readonly Entry[];
  /** Reads the document again and shows it. Throws when it cannot be read. */
  reread: (pin: ProjectPin) => Promise<ServedDocument | null>;
  /** Asked once, when a write starts; null sends nothing. */
  pinForSend: () => ProjectPin | null;
  /** `YYYY-MM-DD`. */
  today: () => string;
}

/** What a write says about itself. */
interface Says {
  done: string;
  /** When nothing had to be sent; `done` where it is left out. */
  already?: string;
  /** What somebody else changed: "this" where it is left out. */
  what?: string;
}

export const SAVED = "Saved. The next run reads it.";
const UNREADABLE =
  "Nothing was saved: the text could not be read once more before saving. Try again.";
const UNKNOWN =
  "It may have been saved. You can press the button once more: nothing is written twice.";
const ONE_BLOCK =
  "Nothing was saved: this is stored as one block of text and cannot be changed here.";
const ANOTHER =
  "Somebody else saved a change at the same moment: check that it still reads as you want it.";

export function refused(message: string, now: Entry | null): Failure {
  return { ok: false, why: "refused", message, now };
}

/** `now` is not the `was` that the person saw. */
export function changedMeanwhile(
  was: Entry | null,
  now: Entry | null,
  what = "this"
): Failure {
  const did =
    now === null
      ? "removed"
      : now.state === "deleted" && was?.state !== "deleted"
        ? "deleted"
        : "changed";
  const message = `Nothing was saved: somebody ${did} ${what} after you opened the page.`;
  return { ok: false, why: "changed_meanwhile", message, now };
}

/** Why a request did nothing, when it is sure that it did not. */
function refusalOf(err: unknown, otherwise?: string): string {
  const { error } = readFailure(err);
  if (error === NO_CONNECTION) return `${NO_CONNECTION} Nothing was saved.`;
  if (otherwise) return otherwise;
  return httpStatusOf(err) === 403
    ? "Nothing was saved: only an administrator of this project can change this."
    : `Nothing was saved: ${error}`;
}

/** The days on which something was written down: a repeated write may have others. */
function withoutDays(field: string, value: unknown): unknown {
  if (field === "bounds") {
    const line = /^(The operator,|Changed|Asked) \d{4}-\d{2}-\d{2}/gm;
    return (value as string).replace(line, "$1");
  }
  return field === "links"
    ? (value as string[]).map((l) => l.replace(/^operator [\d-]+$/, "operator"))
    : value;
}

/** Does the row read as `sent` would leave it? */
function holds(row: Clause, sent: ClauseUpdate): boolean {
  return Object.entries(sent).every(([field, value]) => {
    const has = row[field as keyof ClauseUpdate];
    return (
      JSON.stringify(withoutDays(field, has)) ===
      JSON.stringify(withoutDays(field, value))
    );
  });
}

export function entryWrites({ name, reread }: WritingPage) {
  /** Sends one change to entry `id`, then reads how coord kept it. */
  async function send(
    pin: ProjectPin,
    before: ServedDocument,
    id: string,
    sent: ClauseUpdate,
    request: () => Promise<unknown>,
    done: string
  ): Promise<WriteResult> {
    const entryIn = (document: ServedDocument | null) =>
      document?.entries.find((e) => e.id === id) ?? null;
    let answered = true;
    try {
      await request();
    } catch (err) {
      if (!isWriteFailureUnknown(err)) {
        return refused(refusalOf(err), entryIn(before));
      }
      answered = false;
    }
    const after = await reread(pin).catch(() => null);
    const now = entryIn(after);
    if (!answered && !(now && holds(now.clause, sent))) {
      return { ok: false, why: "unknown", message: UNKNOWN, now };
    }
    const another = after !== null && after.version > before.version + 1;
    const message = another ? `${done} ${ANOTHER}` : done;
    return { ok: true, entry: now, message };
  }

  /** The document as it stands now, or why nothing can be written into it. */
  async function readAgain(
    pin: ProjectPin,
    entry: Entry | null
  ): Promise<{ ok: true; document: ServedDocument | null } | Failure> {
    if (entry && !entry.editable) return refused(ONE_BLOCK, entry);
    try {
      return { ok: true, document: await reread(pin) };
    } catch (err) {
      return refused(refusalOf(err, UNREADABLE), entry);
    }
  }

  /** Changes `entry` in the `document` that was just read. */
  async function rewriteIn(
    pin: ProjectPin,
    document: ServedDocument | null,
    entry: Entry,
    update: (now: Entry) => ClauseUpdate,
    { done, already = done, what }: Says
  ): Promise<WriteResult> {
    const now = document?.entries.find((e) => e.id === entry.id) ?? null;
    if (document === null || now === null) {
      return changedMeanwhile(entry, null, what);
    }
    if (!now.editable) return refused(ONE_BLOCK, now);
    const asSeen = sameRow(now.clause, entry.clause);
    const sent = update(now);
    // Also when somebody else wrote the same, or when your own answer was lost.
    if (holds(now.clause, sent)) {
      return { ok: true, entry: now, message: asSeen ? already : done };
    }
    if (!asSeen) return changedMeanwhile(entry, now, what);
    return send(
      pin,
      document,
      now.id,
      sent,
      () => updatePromptDocumentClause("policy", name, now.id, sent, pin),
      done
    );
  }

  async function rewrite(
    pin: ProjectPin,
    entry: Entry,
    update: (now: Entry) => ClauseUpdate,
    says: Says
  ): Promise<WriteResult> {
    const read = await readAgain(pin, entry);
    return read.ok ? rewriteIn(pin, read.document, entry, update, says) : read;
  }

  async function create(
    pin: ProjectPin,
    clause: ClauseCreate,
    instead?: (entries: readonly Entry[]) => Entry | null
  ): Promise<WriteResult> {
    const read = await readAgain(pin, null);
    if (!read.ok) return read;
    const { document } = read;
    const what = name === COMMENTS_DOCUMENT ? "comments" : "rules";
    if (document === null) {
      return refused(
        `Nothing was saved: this project has no ${what} for the overlord yet.`,
        null
      );
    }
    if (document.textOnly) {
      return refused(
        `Nothing was saved: the ${what} of this project are stored as one text, and a new entry would erase it.`,
        null
      );
    }
    const { clause_id: wanted, ...fields } = clause;
    const same = document.entries.find((e) => holds(e.clause, fields));
    if (same) return { ok: true, entry: same, message: SAVED };
    const other = instead?.(document.entries);
    if (other) {
      const message = `Nothing was saved: somebody added “${other.title}” meanwhile.`;
      return { ok: false, why: "changed_meanwhile", message, now: other };
    }
    const taken = new Set(document.entries.map((e) => e.id));
    const [title = ""] = clause.trigger.split("\n");
    const id = taken.has(wanted) ? newId(title, taken) : wanted;
    return send(
      pin,
      document,
      id,
      fields,
      () =>
        createPromptDocumentClause(
          "policy",
          name,
          { ...fields, clause_id: id },
          pin
        ),
      SAVED
    );
  }

  return { readAgain, rewrite, rewriteIn, create };
}
