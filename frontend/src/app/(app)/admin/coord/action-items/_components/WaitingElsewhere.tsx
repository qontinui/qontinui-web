"use client";

/**
 * "Also waiting for you" — the approvals and questions that wait for the
 * operator on Gates and Questions, each with its count and one link there.
 *
 * Counts only, never the rows: Gates and Questions are where he answers, and a
 * third copy of their lists would make the pages harder to tell apart.
 */

import { useCallback, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { RowTime } from "@/components/console";
import { useVisiblePoll } from "@/components/admin/coord/useVisiblePoll";
import { COORD_DASHBOARD_POLL_OPTIONS } from "@/components/operations/coordPollError";
import {
  fetchPendingAgentQuestions,
  fetchPendingPolicyGapQuestions,
} from "@/lib/api/operations/agentQuestions";
import { adminDevService } from "@/services/admin-dev-service";
import {
  GATES_PAGE_SIZE,
  OPERATOR_APPROVAL_FILTERS,
} from "../../home/_lib/homeSupplements";
import { PENDING_INBOX_LIMIT } from "../../home/_lib/pendingInbox";
import {
  WAITING_NOT_READ,
  afterFailure,
  approvalsLine,
  questionsLine,
  readApprovals,
  readQuestions,
  waitingFigure,
  type WaitingCount,
} from "../_lib/waitingElsewhere";

/** Home reads the same two queues on the same cadence. */
const WAITING_POLL_MS = 60_000;
/** The Questions page asks for as many. */
const PENDING_GAPS_LIMIT = 200;

export interface WaitingElsewhereData {
  approvals: WaitingCount;
  questions: WaitingCount;
  refresh: () => Promise<void>;
}

export function useWaitingElsewhere(): WaitingElsewhereData {
  const [approvals, setApprovals] = useState(WAITING_NOT_READ);
  const [questions, setQuestions] = useState(WAITING_NOT_READ);
  // Answers settle in the order they were asked: a slow poll that lands after
  // the operator's refresh never overwrites it.
  const generation = useRef(0);
  const refreshing = useRef(0);

  const read = useCallback(async (fresh: boolean) => {
    const mine = ++generation.current;
    const settle = (
      set: typeof setApprovals,
      reading: Promise<WaitingCount | null>
    ) =>
      reading
        .catch(() => null)
        .then((next) => {
          if (generation.current !== mine) return;
          set((prev) => next ?? afterFailure(prev));
        });
    // Each count lands on its own: a slow one does not hold the other back.
    await Promise.all([
      settle(
        setApprovals,
        adminDevService
          .getOverview({
            ...OPERATOR_APPROVAL_FILTERS,
            limit: GATES_PAGE_SIZE,
            ...(fresh ? { refresh: true } : {}),
          })
          .then(readApprovals)
      ),
      settle(
        setQuestions,
        Promise.all([
          fetchPendingAgentQuestions(
            { limit: PENDING_INBOX_LIMIT, audience: "operator" },
            COORD_DASHBOARD_POLL_OPTIONS
          ),
          fetchPendingPolicyGapQuestions(
            PENDING_GAPS_LIMIT,
            COORD_DASHBOARD_POLL_OPTIONS
          ).catch(() => null),
        ]).then(([body, gapBody]) => readQuestions(body, gapBody))
      ),
    ]);
  }, []);

  // A poll may be answered from a cache, so it never supersedes a refresh.
  const poll = useCallback(async () => {
    if (refreshing.current === 0) await read(false);
  }, [read]);
  const refresh = useCallback(async () => {
    refreshing.current += 1;
    try {
      await read(true);
    } finally {
      refreshing.current -= 1;
    }
  }, [read]);
  useVisiblePoll(poll, WAITING_POLL_MS, { runOnMount: true });
  return { approvals, questions, refresh };
}

function WaitingLink({
  href,
  title,
  figure,
  line,
  oldest,
  state,
  testId,
}: {
  href: string;
  title: string;
  figure: string;
  line: string;
  oldest: string | null;
  state: WaitingCount["state"];
  testId: string;
}) {
  return (
    <li className="min-w-0">
      <Link
        href={href}
        className="block h-full rounded-md border border-border bg-card/30 px-3 py-2 transition-colors hover:bg-accent/60"
        data-testid={testId}
        data-state={state}
      >
        <span className="flex items-center gap-2 text-sm font-medium text-foreground">
          {title}
          <span
            className="font-mono tabular-nums"
            data-testid={`${testId}-count`}
          >
            {figure}
          </span>
          <ChevronRight
            className="ml-auto h-3.5 w-3.5 shrink-0 text-muted-foreground"
            aria-hidden
          />
        </span>
        <span className="mt-0.5 block text-xs text-muted-foreground">
          {line}
          {oldest && (
            <>
              {" Oldest: "}
              <RowTime at={oldest} verb="Raised" className="inline" />
            </>
          )}
        </span>
      </Link>
    </li>
  );
}

export function WaitingElsewhere({
  approvals,
  questions,
  listUnavailable = false,
  action,
}: Pick<WaitingElsewhereData, "approvals" | "questions"> & {
  /** The page has no list of its own: say where by-hand jobs are filed. */
  listUnavailable?: boolean;
  /** A control for the heading's line. */
  action?: ReactNode;
}) {
  return (
    <section
      aria-labelledby="action-items-elsewhere-title"
      className="space-y-2"
      data-testid="action-items-elsewhere"
    >
      <div className="flex items-center gap-2">
        <h2
          id="action-items-elsewhere-title"
          className="text-sm font-semibold text-foreground"
        >
          {listUnavailable ? "What waits for you" : "Also waiting for you"}
        </h2>
        {action && <span className="ml-auto">{action}</span>}
      </div>
      {/* Side by side at every width: both counts stay on a phone's first screen. */}
      <ul className="grid grid-cols-2 gap-2">
        <WaitingLink
          href="/admin/coord/gates?view=needs-operator"
          title="Approvals"
          figure={waitingFigure(approvals)}
          line={approvalsLine(approvals, listUnavailable)}
          oldest={approvals.oldest}
          state={approvals.state}
          testId="action-items-elsewhere-approvals"
        />
        <WaitingLink
          href="/admin/coord/questions"
          title="Questions"
          figure={waitingFigure(questions)}
          line={questionsLine(questions)}
          oldest={questions.oldest}
          state={questions.state}
          testId="action-items-elsewhere-questions"
        />
      </ul>
    </section>
  );
}
