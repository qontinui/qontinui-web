"use client";

/**
 * Which sessions the time-to-close tile counted (coord's
 * `time_to_close.sessions`), newest close first, so its times can be traced back
 * to the sessions behind them. Collapsed by default: the list can be long.
 */

import { useMemo } from "react";
import { CheckCircle2 } from "lucide-react";
import { CollapsiblePanel, RecordList } from "@/components/console";
import { NOT_KNOWN } from "../../_lib/words";
import { useSessionTitles } from "../_hooks/useSessionTitles";
import {
  CAPPED_READ_NOTE,
  closedCountMismatch,
  closedIds,
  closedRowKey,
  countWords,
  type ClosedSessions,
} from "../_lib/overlordFlowStatus";
import { ClosedSessionRow } from "./ClosedSessionRow";
import { PanelTitle } from "./PanelTitle";

/** Why the list can be short of the sessions that were closed. */
function cutWords(
  closed: ClosedSessions,
  total: number | undefined
): string | null {
  if (closed.truncated === undefined) {
    return "It is not known whether this list is complete.";
  }
  return closed.truncated
    ? `Only the ${closed.sessions.length}${total === undefined ? "" : ` of ${total}`} that stopped last are listed. One that stopped long ago and closed just now may be missing.`
    : closedCountMismatch(closed, total);
}

/** Mounted once the panel is open: only then are the names read. */
function ClosedList({
  closed,
  windowWords,
  now,
}: {
  closed: ClosedSessions;
  windowWords: string;
  now: number;
}) {
  const titleOf = useSessionTitles(
    useMemo(
      () => closed.sessions.map((s) => closedIds(s.key).sessionId),
      [closed]
    )
  );
  return (
    <RecordList
      items={closed.sessions}
      itemKey={closedRowKey}
      loaded
      renderRow={(r, ctx) => (
        <ClosedSessionRow
          row={r}
          title={titleOf(closedIds(r.key).sessionId)}
          now={now}
          expanded={ctx.expanded}
          onToggle={ctx.onToggle}
        />
      )}
      empty={
        <p
          className="text-sm text-muted-foreground italic m-0"
          data-testid="overlord-flow-closed-empty"
        >
          No session that stopped in {windowWords} is closed yet.
        </p>
      }
    />
  );
}

export function ClosedSessionsPanel({
  closed,
  total,
  windowWords,
  now,
  reading,
  capped,
}: {
  /** `null` = the list has not been read, or could not be: unknown, not empty. */
  closed: ClosedSessions | null;
  /** The tile's count over ALL closed sessions, which a cut list can be short of. */
  total: number | undefined;
  windowWords: string;
  now: number;
  /** No read has answered yet, so `closed === null` says nothing about coord. */
  reading: boolean;
  /** coord's `truncated`: the passes behind this list were themselves capped. */
  capped: boolean;
}) {
  const cut = closed && cutWords(closed, total);
  return (
    <CollapsiblePanel
      title={<PanelTitle>Closed sessions</PanelTitle>}
      titleAs="h2"
      icon={
        <CheckCircle2 className="h-4 w-4 text-muted-foreground" aria-hidden />
      }
      summary={
        <span
          className="text-xs normal-case tracking-normal text-muted-foreground"
          data-testid="overlord-flow-closed-summary"
        >
          {reading
            ? "reading…"
            : closed === null
              ? NOT_KNOWN
              : `${countWords(closed.sessions.length, closed.truncated !== false)} in ${windowWords}`}
        </span>
      }
      defaultOpen={false}
      storageKey="coord-overlord-flow-closed-open"
      data-testid="overlord-flow-closed"
    >
      {reading ? (
        <p
          className="text-sm text-muted-foreground m-0"
          data-testid="overlord-flow-closed-reading"
        >
          Reading the records…
        </p>
      ) : closed === null ? (
        <p
          className="text-sm text-muted-foreground italic m-0"
          data-testid="overlord-flow-closed-unknown"
        >
          Not known: this list could not be read.
        </p>
      ) : (
        <div className="space-y-1">
          {capped && (
            <p
              className="text-xs text-muted-foreground m-0"
              data-testid="overlord-flow-closed-capped"
            >
              {CAPPED_READ_NOTE}
            </p>
          )}
          {cut && (
            <p
              className="text-xs text-muted-foreground m-0"
              data-testid="overlord-flow-closed-cut"
            >
              {cut}
            </p>
          )}
          <p
            className="text-[11px] text-muted-foreground m-0"
            data-testid="overlord-flow-closed-caption"
          >
            The time counts from the first stop that a round saw in{" "}
            {windowWords}. A session that had stopped before shows less than its
            real time.
          </p>
          <ClosedList closed={closed} windowWords={windowWords} now={now} />
        </div>
      )}
    </CollapsiblePanel>
  );
}
