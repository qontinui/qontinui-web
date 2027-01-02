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
import { otherVerdict, storedVerdict } from "../_lib/correction";
import type { Line } from "../_lib/lists";
import {
  verdictFailed,
  verdictStored,
  type VerdictResult,
} from "../_lib/verdictWrite";
import { timeOf } from "../_lib/words";

const PROJECT_CHANGED =
  "the project of this page changed, or it is not known. Reload the page.";

/** What stands since the page was read: your verdict, or the one that came before it. */
interface Given {
  verdict: ActivityVerdict | null;
  at: string;
}

export interface Verdicts {
  send: (line: Line, body: OverlordLabelBody) => Promise<VerdictResult>;
  /** The line with the verdict that came after it was read; null: some time ago. */
  shown: (line: Line, readAt: string | null) => Line;
}

export function useVerdicts(): Verdicts {
  const { writeAllowed, resolvePin } = usePageSendGuard();
  const [given, setGiven] = useState<Record<string, Given>>({});

  const send = useCallback(
    async (line: Line, body: OverlordLabelBody): Promise<VerdictResult> => {
      const pin = pinForWrite(writeAllowed, resolvePin);
      if (pin === undefined) return { state: "refused", why: PROJECT_CHANGED };
      const withWords = body.note !== undefined;
      const result = await postOverlordLabel(body, pin).then(
        (answer) => verdictStored(answer, withWords),
        (err: unknown) => verdictFailed(err, withWords)
      );
      const now = new Date().toISOString();
      const keep = (at: string, verdict: ActivityVerdict | null) =>
        setGiven((all) => ({ ...all, [line.id]: { verdict, at } }));
      if (result.state === "stored") {
        const at = result.at ?? now;
        keep(at, storedVerdict(line, body, at, result.wordsKept));
      } else if (result.state === "refused" && result.overtaken) {
        const { verdict, at } = result.overtaken;
        keep(at ?? now, verdict && otherVerdict(line, verdict, at ?? now));
      }
      return result;
    },
    [writeAllowed, resolvePin]
  );

  const shown = useCallback(
    (line: Line, readAt: string | null): Line => {
      const last = given[line.id];
      const isNewer = (timeOf(last?.at) ?? 0) > (timeOf(readAt) ?? 0);
      return last && isNewer ? { ...line, verdict: last.verdict } : line;
    },
    [given]
  );

  return { send, shown };
}
