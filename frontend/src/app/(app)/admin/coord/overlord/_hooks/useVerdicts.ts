"use client";

/** Sends your verdicts to coord's ledger, and shows them until the page has read them. */

import { useCallback, useState } from "react";
import type { ActivityVerdict } from "@/lib/api/operations/overlordActivity";
import {
  postOverlordLabel,
  type OverlordLabelBody,
} from "@/lib/api/operations/overlordInterventions";
import { pinForWrite } from "../../prompt-documents/_hooks/usePageWriteGuard";
import { usePageSendGuard } from "../../prompt-documents/_hooks/usePageWriteGuardContext";
import { storedVerdict } from "../_lib/correction";
import type { Line } from "../_lib/lists";
import {
  verdictFailed,
  verdictStored,
  type VerdictResult,
} from "../_lib/verdictWrite";
import { timeOf } from "../_lib/words";

const PROJECT_CHANGED =
  "the project of this page changed, or it is not known. Reload the page.";

export interface Verdicts {
  send: (line: Line, body: OverlordLabelBody) => Promise<VerdictResult>;
  /** The line with the verdict you gave after it was read; null: some time ago. */
  shown: (line: Line, readAt: string | null) => Line;
}

export function useVerdicts(): Verdicts {
  const { writeAllowed, resolvePin } = usePageSendGuard();
  const [given, setGiven] = useState<Record<string, ActivityVerdict>>({});

  const send = useCallback(
    async (line: Line, body: OverlordLabelBody): Promise<VerdictResult> => {
      const pin = pinForWrite(writeAllowed, resolvePin);
      if (pin === undefined) return { state: "refused", why: PROJECT_CHANGED };
      const withWords = body.note !== undefined;
      const result = await postOverlordLabel(body, pin).then(
        (answer) => verdictStored(answer, withWords),
        (err: unknown) => verdictFailed(err, withWords)
      );
      if (result.state === "stored") {
        const at = result.at ?? new Date().toISOString();
        const verdict = storedVerdict(line, body, at);
        setGiven((all) => ({ ...all, [line.id]: verdict }));
      }
      return result;
    },
    [writeAllowed, resolvePin]
  );

  const shown = useCallback(
    (line: Line, readAt: string | null): Line => {
      const verdict = given[line.id];
      const isNewer = (timeOf(verdict?.at) ?? 0) > (timeOf(readAt) ?? 0);
      return verdict && isNewer ? { ...line, verdict } : line;
    },
    [given]
  );

  return { send, shown };
}
