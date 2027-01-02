"use client";

/**
 * One of the overlord's two documents, and every way to change it.
 *
 * The page reads and writes in its own project only: every request is pinned to
 * it, another tab's switch of project stops every write, and after a switch in
 * this tab nothing of the project before is shown any more.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createReadSequence } from "@/components/console";
import type { ProjectPin } from "@/services/http-client";
import { pinForWrite } from "../../../prompt-documents/_hooks/usePageWriteGuard";
import { useRequiredPageWriteGuard } from "../../../prompt-documents/_hooks/usePageWriteGuardContext";
import { readFailure } from "../../_shared/readFailure";
import { NO_PROJECT, useProject } from "../../_shared/useProject";
import { dateOf } from "../_lib/dates";
import { readDocument } from "../_lib/documentRead";
import type { ServedDocument } from "../_lib/documentRead";
import { documentWrites } from "../_lib/documentWrites";
import type { DocumentWrites, WriteResult } from "../_lib/documentWrites";
import { parseLayout } from "../_lib/ruleLayout";
import type { Layout } from "../_lib/ruleLayout";
import type { Entry, OverlordDocument } from "../_lib/ruleModel";

export type { DocumentWrites, WriteResult } from "../_lib/documentWrites";

export interface DocumentView {
  /** `absent`: this project has no such document. `failed`: it could not be read. */
  state: "loading" | "failed" | "absent" | "ready";
  /** Set after a failed read, also while older entries are still shown. */
  error: string | null;
  /** In the order of the document; the last good ones after a failed re-read. */
  entries: Entry[];
  /** Stored as one text: its entries can only be read, and none can be added. */
  textOnly: boolean;
  /** What the page shows of the text before the rules. Empty for the comments. */
  layout: Layout;
  version: number | null;
  /** When the document last changed, ISO 8601. */
  changedAt: string | null;
  /** When `entries` were read, ISO 8601. */
  readAt: string | null;
  refresh: () => Promise<void>;
  /** A write is under way: every write button waits. */
  busy: boolean;
  writes: DocumentWrites;
}

/** What was read last, and in which project. */
interface Read {
  tenant: string;
  document: ServedDocument | null;
  absent: boolean;
  error: string | null;
  readAt: string | null;
}

const NO_ENTRIES: Entry[] = [];
const NO_LAYOUT = parseLayout("");
const STILL_SAVING: WriteResult = {
  ok: false,
  why: "refused",
  message: "Nothing was saved: another change is still being saved.",
  now: null,
};

export function useOverlordDocument(name: OverlordDocument): DocumentView {
  const { writeAllowed, resolvePin } = useRequiredPageWriteGuard();
  const { pin, noProject, readerKnown } = useProject();
  const [latest, setLatest] = useState<Read | null>(null);
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const [sequence] = useState(createReadSequence);

  const read =
    readerKnown && latest !== null && latest.tenant === pin?.tenant
      ? latest
      : null;
  const entries = read?.document?.entries ?? NO_ENTRIES;
  const page = useRef({ entries, tenant: pin?.tenant });
  page.current = { entries, tenant: pin?.tenant };

  const reread = useCallback(
    async (asked: ProjectPin): Promise<ServedDocument | null> => {
      const { tenant } = asked;
      // A write goes on in its project when the page has left it. What it reads
      // there is for the write alone.
      const onPage = () => page.current.tenant === tenant;
      const ticket = sequence.issue();
      try {
        const document = await readDocument(name, asked);
        if (onPage() && sequence.settle(ticket, true)) {
          setLatest({
            tenant,
            document,
            absent: document === null,
            error: null,
            readAt: new Date().toISOString(),
          });
        }
        return document;
      } catch (err) {
        if (onPage()) {
          sequence.settle(ticket, false);
          if (sequence.isStale() || !sequence.hasDelivered()) {
            const { error } = readFailure(err);
            setLatest((before) =>
              before?.tenant === tenant
                ? { ...before, error }
                : { tenant, document: null, absent: false, error, readAt: null }
            );
          }
        }
        throw err;
      }
    },
    [name, sequence]
  );

  const refresh = useCallback(async () => {
    if (pin === undefined) return;
    // A failed read is shown on the page as `error`.
    await reread(pin).catch(() => undefined);
  }, [pin, reread]);

  useEffect(() => void refresh(), [refresh]);

  const writes = useMemo<DocumentWrites>(() => {
    const plain = documentWrites({
      name,
      reread,
      shown: () => page.current.entries,
      pinForSend: () => pinForWrite(writeAllowed, resolvePin) ?? null,
      today: () => dateOf(new Date()),
    });
    const oneAtATime =
      <Args extends unknown[]>(
        write: (...args: Args) => Promise<WriteResult>
      ) =>
      async (...args: Args): Promise<WriteResult> => {
        if (writing.current) return STILL_SAVING;
        writing.current = true;
        setBusy(true);
        try {
          return await write(...args);
        } finally {
          writing.current = false;
          setBusy(false);
        }
      };
    return {
      create: oneAtATime(plain.create),
      change: oneAtATime(plain.change),
      setState: oneAtATime(plain.setState),
      accept: oneAtATime(plain.accept),
      undoAccept: oneAtATime(plain.undoAccept),
      ask: oneAtATime(plain.ask),
      withdrawRequest: oneAtATime(plain.withdrawRequest),
    };
  }, [name, reread, writeAllowed, resolvePin]);

  const error = noProject ? NO_PROJECT : (read?.error ?? null);
  return {
    state: read?.document
      ? "ready"
      : read?.absent
        ? "absent"
        : error
          ? "failed"
          : "loading",
    error,
    entries,
    textOnly: read?.document?.textOnly ?? false,
    layout: read?.document?.layout ?? NO_LAYOUT,
    version: read?.document?.version ?? null,
    changedAt: read?.document?.changedAt ?? null,
    readAt: read?.readAt ?? null,
    refresh,
    busy,
    writes,
  };
}
