"use client";

/**
 * Label writes from `/admin/coord/overlord`. One write at a time: every label
 * button on the page is disabled from the POST until the re-read after it has
 * landed, so the operator never labels a chain whose state is about to move.
 * A read that supersedes the re-read (Refresh, a filter or page change) holds
 * them disabled until IT lands: a superseded reload resolves only once the
 * newest read has (`useLedgerReads`). The outcome is kept per section, where
 * the write was made.
 */

import { useCallback, useRef, useState } from "react";
import {
  postOverlordLabel,
  type OverlordInterventionEntry,
  type OverlordLabelBody,
} from "@/lib/api/operations/overlordInterventions";
import {
  labelFailed,
  labelSucceeded,
  type LedgerSectionId,
  type WriteOutcome,
} from "../_lib/overlordLedger";

export interface LabelWrites {
  /** A write, or the re-read after it, is in flight. */
  busy: boolean;
  outcomes: Partial<Record<LedgerSectionId, WriteOutcome>>;
  write: (
    section: LedgerSectionId,
    entry: OverlordInterventionEntry,
    body: OverlordLabelBody
  ) => Promise<void>;
}

/** `reread` refreshes everything a label can move; it must not throw. */
export function useLabelWrites(reread: () => Promise<void>): LabelWrites {
  const [busy, setBusy] = useState(false);
  const [outcomes, setOutcomes] = useState<
    Partial<Record<LedgerSectionId, WriteOutcome>>
  >({});
  // The disabled buttons follow `busy` one render late; this refuses a second
  // click that lands before they do.
  const inFlight = useRef(false);

  const write = useCallback(
    async (
      section: LedgerSectionId,
      entry: OverlordInterventionEntry,
      body: OverlordLabelBody
    ) => {
      if (inFlight.current) return;
      inFlight.current = true;
      setBusy(true);
      let outcome: WriteOutcome;
      try {
        outcome = labelSucceeded(
          section,
          entry,
          body,
          await postOverlordLabel(body)
        );
      } catch (e) {
        outcome = labelFailed(section, entry, body, e);
      }
      setOutcomes((prev) => ({ ...prev, [section]: outcome }));
      try {
        await reread();
      } finally {
        inFlight.current = false;
        setBusy(false);
      }
    },
    [reread]
  );

  return { busy, outcomes, write };
}
