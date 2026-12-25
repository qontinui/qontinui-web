"use client";

import { RecordList, RefreshButton } from "@/components/console";
import type { UnfinishedSessionsView } from "@/lib/api/operations/unfinished";
import type { useUnfinishedSessions } from "../_hooks/useUnfinishedSessions";
import type { ClosedWorkState, ResumingState } from "../_lib/firstSentence";
import { unknownDetailText, unknownReasonText } from "../_lib/unfinished";
import { clockTime, counted } from "../_lib/words";
import { UnfinishedRow } from "./UnfinishedRow";

const RESUMING: Readonly<Record<ResumingState, string | null>> = {
  reading: null,
  on: "Automatic resuming is on: one leaves this list when something has resumed it.",
  off: "Automatic resuming is off: nobody continues these unless you resume them.",
  unknown: "Whether they are resumed automatically could not be read.",
};

function countText(state: ClosedWorkState, now: number): string {
  switch (state.kind) {
    case "reading":
      return "Reading…";
    case "unknown":
      return "UNKNOWN";
    case "read": {
      const n = `${state.atLeast ? "At least " : ""}${counted(state.count, "session")}`;
      return state.staleSince === null
        ? `${n}.`
        : `${n} at ${clockTime(state.staleSince, now)}; reading them again failed.`;
    }
  }
}

/** What stands in the place of the list when it could not be read. */
function NotKnown({
  view,
}: {
  /** Coord's own answer that it cannot tell; null = no answer at all. */
  view: UnfinishedSessionsView | null;
}) {
  const detail = view && unknownDetailText(view);
  return (
    <p
      className="m-0 text-sm italic text-muted-foreground"
      data-testid={
        view === null ? "unfinished-read-failed" : "unfinished-unknown"
      }
    >
      {view === null
        ? "Could not read unfinished sessions — unknown, not none."
        : `UNKNOWN — ${unknownReasonText(view)}. Whether any session is unfinished is not known.`}
      {detail && (
        <span
          className="mt-1 block break-all font-mono text-[11px] not-italic"
          data-testid="unfinished-unknown-detail"
        >
          coord: {detail}
        </span>
      )}
    </p>
  );
}

/** Closed sessions whose work was never declared finished. */
export function ClosedWorkLeft({
  sessions,
  state,
  resuming,
  canAct,
  now,
  onRefresh,
}: {
  sessions: ReturnType<typeof useUnfinishedSessions>;
  state: ClosedWorkState;
  resuming: ResumingState;
  canAct: boolean;
  now: number;
  onRefresh: () => Promise<unknown>;
}) {
  const { view, error, busyId, dismiss, resume } = sessions;

  return (
    <section
      className="space-y-2"
      aria-labelledby="closed-work-left-heading"
      data-testid="closed-work-left"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 id="closed-work-left-heading" className="m-0 text-sm font-semibold">
          Closed, work left
        </h2>
        <p
          className="m-0 text-xs text-muted-foreground"
          data-testid="unfinished-health"
          data-state={state.kind}
        >
          {countText(state, now)} {RESUMING[resuming]}
        </p>
        <RefreshButton
          onRefresh={onRefresh}
          label="Refresh unfinished sessions"
          title="Re-reads the unfinished sessions from coord now"
          className="ml-auto h-7"
          data-testid="unfinished-refresh"
        />
      </div>
      {error && (
        <p
          className="m-0 text-sm text-destructive"
          data-testid="unfinished-error"
        >
          Failed to load: {error}
        </p>
      )}
      {state.kind === "unknown" ? (
        <NotKnown view={view} />
      ) : (
        <RecordList
          items={view?.sessions ?? []}
          itemKey={(r) => r.claude_session_id}
          loaded={state.kind === "read"}
          skeletonRows={4}
          empty={
            <p
              className="m-0 text-sm italic text-muted-foreground"
              data-testid="unfinished-empty"
            >
              No closed session is waiting on a finish mark.
            </p>
          }
          renderRow={(row, ctx) => (
            <UnfinishedRow
              row={row}
              expanded={ctx.expanded}
              onToggle={ctx.onToggle}
              busy={busyId === row.claude_session_id}
              canAct={canAct}
              onResume={resume}
              onDismiss={dismiss}
            />
          )}
        />
      )}
    </section>
  );
}
