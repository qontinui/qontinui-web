"use client";

/**
 * /admin/coord/unfinished: finished sessions whose tab is still open, and
 * closed sessions whose work was never declared finished, for every computer
 * of the tenant.
 *
 * The first sentence answers whether closing works and whether anything needs
 * the reader. Both lists come from coord through the operations proxy, and
 * "Close anyway" goes over the owner's own socket to that computer.
 */

import { useCallback } from "react";
import { HealthStrip } from "@/components/console";
import { ClosedWorkLeft } from "./_components/ClosedWorkLeft";
import { ClosingFooter } from "./_components/ClosingFooter";
import { LeftOpenPanel } from "./_components/LeftOpenPanel";
import { ResumeUnfinishedPanel } from "./_components/ResumeUnfinishedPanel";
import { WaitingForAnswer } from "./_components/WaitingForAnswer";
import { attemptFor, useCloseAnyway } from "./_hooks/useCloseAnyway";
import { useLeftOpen } from "./_hooks/useLeftOpen";
import { useOwnedComputers } from "./_hooks/useOwnedComputers";
import { useResumeUnfinishedPolicy } from "./_hooks/useResumeUnfinishedPolicy";
import { useUnfinishedSessions } from "./_hooks/useUnfinishedSessions";
import { firstSentence } from "./_lib/firstSentence";
import {
  closedWorkState,
  leftOpenState,
  readSince,
  resumingState,
  withoutClosed,
} from "./_lib/pageState";
import { clockTime } from "./_lib/words";

export default function UnfinishedSessionsPage() {
  const leftOpen = useLeftOpen();
  const ownership = useOwnedComputers();
  const sessions = useUnfinishedSessions();
  // Resume and Dismiss are gated on the same admin read the toggle uses.
  const policyState = useResumeUnfinishedPolicy();

  const { refresh: refreshLeftOpen } = leftOpen;
  const { refresh: refreshSessions } = sessions;
  const { refresh: refreshOwnership } = ownership;
  const { refresh: refreshPolicy } = policyState;
  // A closed tab leaves the one list and can turn up on the other.
  const refreshLists = useCallback(() => {
    void refreshLeftOpen();
    void refreshSessions();
  }, [refreshLeftOpen, refreshSessions]);
  const { attempts, closeAnyway } = useCloseAnyway(refreshLists);

  const now = Date.now();
  const open = leftOpenState(leftOpen, ownership.owned, now);
  const closedWork = closedWorkState(sessions);
  const resuming = resumingState(policyState);
  const { level, headline, detail } = firstSentence({
    leftOpen: withoutClosed(
      open,
      (session) => attemptFor(attempts, session)?.state.kind === "closed"
    ),
    closedWork,
    resuming,
    ownership: ownership.state,
    now,
  });
  const readAt = clockTime(readSince(leftOpen.readAt, sessions.readAt), now);

  return (
    <div
      className="@container/unfinished space-y-4 p-3 sm:p-6"
      data-testid="unfinished-page"
    >
      <HealthStrip
        level={level}
        headline={headline}
        detail={
          <>
            {detail}{" "}
            {readAt !== null && (
              // The strip is read out when it changes. The time changes with
              // every read and is no news.
              <span aria-live="off">Read {readAt}.</span>
            )}
          </>
        }
        data-testid="unfinished-sentence"
      />
      <div className="grid gap-x-8 gap-y-4 @min-[96rem]/unfinished:grid-cols-2">
        <div className="min-w-0 space-y-4">
          <LeftOpenPanel
            state={open}
            error={leftOpen.error}
            attempts={attempts}
            ownership={ownership.state}
            now={now}
            onRefresh={() =>
              Promise.all([refreshLeftOpen(), refreshOwnership()])
            }
            onCloseAnyway={(session) => void closeAnyway(session)}
          />
          {open.kind === "read" && (
            <WaitingForAnswer computers={open.computers} now={now} />
          )}
        </div>
        <div className="min-w-0">
          <ClosedWorkLeft
            sessions={sessions}
            state={closedWork}
            resuming={resuming}
            canAct={policyState.policy?.can_edit === true}
            now={now}
            onRefresh={() => Promise.all([refreshSessions(), refreshPolicy()])}
          />
        </div>
      </div>
      <ClosingFooter state={open} />
      <ResumeUnfinishedPanel state={policyState} />
    </div>
  );
}
