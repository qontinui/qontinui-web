"use client";

/**
 * "Right", "Wrong" and "Take back" on any line of the page.
 *
 * An answer has two halves: a verdict in coord's ledger, and a comment that the
 * next runs read. Each is sent and can fail by itself, so what became of them is
 * kept per decision, also while its line is closed.
 */

import { useCallback, useMemo, useRef, useState } from "react";
import type { ProjectPin } from "@/services/http-client";
import type { DocumentView } from "../_rules/_hooks/useOverlordDocument";
import type { WriteResult } from "../_rules/_lib/documentWrites";
import { commentFor } from "../_lib/commentText";
import { retiresComment, savesComment } from "../_lib/commentWrite";
import { agreement, verdictFor, type AnswerId } from "../_lib/correction";
import {
  doneWords,
  troublesOf,
  type Act,
  type Half,
  type Halves,
  type Trouble,
} from "../_lib/correctionResult";
import { readLooks } from "../_lib/decisionRecord";
import { isUnasked, type Line } from "../_lib/lists";
import type { VerdictResult } from "../_lib/verdictWrite";
import { useProject } from "../_shared/useProject";
import { useVerdicts, type Verdicts } from "./useVerdicts";

export interface Correction {
  busy: boolean;
  /** What coord has now; null while it is sent, and when nothing arrived. */
  done: string | null;
  troubles: Trouble[];
}

export interface Answered {
  answer: AnswerId;
  comment: string;
  judgesFinish: boolean;
  /** The rules that decided, as far as the run wrote them down. */
  rules: string[];
}

export interface Corrections {
  /** What became of your answer; null: you have sent none. */
  of: (decision: string) => Correction | null;
  shown: Verdicts["shown"];
  /** `judgesFinish` null: the full record was not read yet, so it is read first. */
  agree: (line: Line, judgesFinish: boolean | null) => Promise<void>;
  /** True when at least one half arrived. */
  correct: (line: Line, answered: Answered) => Promise<boolean>;
  takeBack: (line: Line, judgesFinish: boolean) => Promise<void>;
  /** Sends the half again that did not arrive. */
  again: (decision: string, half: Half) => Promise<void>;
}

interface Job extends Halves {
  act: Act;
  busy: boolean;
}

/** Null: this answer has no such half. */
interface Senders {
  verdict: (() => Promise<VerdictResult>) | null;
  comment: (() => Promise<WriteResult>) | null;
}

const RECORD_NOT_READ: VerdictResult = {
  state: "refused",
  why: "the full record could not be read.",
};

/** Had the decision marked the session finished? Undefined: it could not be read. */
async function readFinish(
  { id, session }: Line,
  pin: ProjectPin
): Promise<boolean | undefined> {
  try {
    const looks = await readLooks(session, pin);
    return looks.find((look) => look.id === id)?.judgesFinish ?? false;
  } catch {
    return undefined;
  }
}

export function useCorrections(
  comments: DocumentView,
  /** Reads the page again after something arrived. */
  reread: () => Promise<void>
): Corrections {
  const { pin } = useProject();
  const { send: sendVerdict, shown } = useVerdicts();
  const [jobs, setJobs] = useState<Record<string, Job>>({});
  const senders = useRef(new Map<string, Senders>());
  const newest = useRef(comments);
  newest.current = comments;

  /** Sends both halves, or only `half`, and keeps what became of each. */
  const send = useCallback(
    async (decision: string, act: Act, half?: Half): Promise<boolean> => {
      const keep = (change: Partial<Halves>, busy: boolean) =>
        setJobs((all) => {
          const before = all[decision] ?? { verdict: null, comment: null };
          return { ...all, [decision]: { ...before, ...change, act, busy } };
        });
      keep(half ? {} : { verdict: null, comment: null }, true);
      const sender = senders.current.get(decision);
      const verdict = half === "comment" ? null : await sender?.verdict?.();
      // Beside an answer that you have not seen, your comment would contradict it.
      const overtaken = verdict?.state === "refused" && verdict.overtaken;
      const comment =
        half === "verdict" || overtaken ? null : await sender?.comment?.();
      keep({ ...(verdict && { verdict }), ...(comment && { comment }) }, false);
      const arrived = verdict?.state === "stored" || comment?.ok === true;
      if (arrived || overtaken) void reread();
      // Theirs can have a comment, too.
      if (overtaken) void newest.current.refresh();
      return arrived;
    },
    [reread]
  );

  const agree = useCallback(
    async (line: Line, judgesFinish: boolean | null): Promise<void> => {
      if (agreement(line, false) === null) return;
      const settles = isUnasked(line);
      const meaning = settles ? "settled" : undefined;
      const verdict = async () => {
        const finish = judgesFinish ?? (pin && (await readFinish(line, pin)));
        const body =
          finish === undefined ? null : agreement(line, finish, meaning);
        return body ? sendVerdict(line, body) : RECORD_NOT_READ;
      };
      senders.current.set(line.id, { verdict, comment: null });
      await send(line.id, settles ? "settle" : "agree");
    },
    [pin, send, sendVerdict]
  );

  const correct = useCallback(
    (line: Line, answered: Answered): Promise<boolean> => {
      const { answer, comment, judgesFinish, rules } = answered;
      const body = verdictFor(line, answer, comment, judgesFinish);
      const said = commentFor(line, answer, comment.trim(), rules);
      const now = new Date();
      senders.current.set(line.id, {
        verdict: body && (() => sendVerdict(line, body)),
        comment:
          newest.current.state === "absent"
            ? null
            : savesComment(() => newest.current, line, answer, said, now),
      });
      return send(line.id, "correct");
    },
    [send, sendVerdict]
  );

  const takeBack = useCallback(
    async (line: Line, judgesFinish: boolean): Promise<void> => {
      const body = line.verdict && agreement(line, judgesFinish, "taken_back");
      senders.current.set(line.id, {
        verdict: body && (() => sendVerdict(line, body)),
        comment: retiresComment(() => newest.current, line),
      });
      await send(line.id, "take_back");
    },
    [send, sendVerdict]
  );

  const again = useCallback(
    async (decision: string, half: Half): Promise<void> => {
      const job = jobs[decision];
      if (job) await send(decision, job.act, half);
    },
    [jobs, send]
  );

  const of = useCallback(
    (decision: string): Correction | null => {
      const job = jobs[decision];
      if (job === undefined) return null;
      return job.busy
        ? { busy: true, done: null, troubles: [] }
        : {
            busy: false,
            done: doneWords(job.act, job),
            troubles: troublesOf(job.act, job),
          };
    },
    [jobs]
  );

  return useMemo(
    () => ({ of, shown, agree, correct, takeBack, again }),
    [of, shown, agree, correct, takeBack, again]
  );
}
