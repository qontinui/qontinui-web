"use client";

/**
 * One session coord counts as closed in the window, with the time from its
 * first stop to its close — what the tile's "half of them" is made of (style
 * guide R2 row, R5 detail).
 *
 * The wire carries no session name for a closed session, only its key. A
 * `terminal:` key means no Claude session id was proven, so it has no session
 * page, and the detail says so rather than hiding the gap.
 */

import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { RecordDetail, RecordRow, RowTime } from "@/components/console";
import { upperFirst } from "../../_lib/words";
import { atTime } from "../../_shared/atTime";
import { sessionHref } from "../../_shared/links";
import {
  closedByWords,
  closedIds,
  closedRowKey,
  durationWords,
  laterStopAt,
  rowName,
  type ClosedSession,
} from "../_lib/overlordFlowStatus";
import { NARROW_ROW } from "./narrowRow";

export function ClosedSessionRow({
  row,
  title,
  now,
  expanded,
  onToggle,
}: {
  row: ClosedSession;
  /** What the Activity page calls the session. */
  title: string | null;
  now: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  const { sessionId, terminalId } = closedIds(row.key);
  const name = rowName(title, sessionId, terminalId);
  const how = closedByWords(row.closedBy);
  const lastStop = laterStopAt(row);
  return (
    <RecordRow
      data-testid="overlord-flow-closed-row"
      className={NARROW_ROW}
      rowKey={closedRowKey(row)}
      expanded={expanded}
      onToggle={onToggle}
      identity={
        <span className="font-sans text-[11px]">
          {how ?? "closed, not known how"}
        </span>
      }
      label={<span title={name}>{name}</span>}
      status={
        <Badge
          variant="outline"
          className="text-[11px]"
          title="Time from the first round that found it stopped until it was closed or gone."
          data-testid="overlord-flow-closed-secs"
        >
          {durationWords(row.secs)}
        </Badge>
      }
      time={<RowTime at={row.closedAt} verb="Closed" />}
    >
      <RecordDetail
        why={
          <div className="space-y-1">
            <p className="text-[13px] text-foreground/85 m-0">
              First found stopped {atTime(row.firstStoppedAt, now)}.{" "}
              {upperFirst(how ?? "closed")} {atTime(row.closedAt, now)}.
            </p>
            {lastStop && (
              <p
                className="text-xs text-muted-foreground m-0"
                data-testid="overlord-flow-closed-later-stop"
              >
                A round in between found it in another state, and it stopped
                again {atTime(lastStop, now)}. So it may not have stood still
                all this time.
              </p>
            )}
          </div>
        }
        actions={
          sessionId ? (
            <Link
              href={sessionHref(sessionId)}
              className="text-xs text-primary underline-offset-4 hover:underline"
              data-testid="overlord-flow-closed-open"
            >
              Open session
            </Link>
          ) : (
            <p
              className="text-xs text-muted-foreground m-0"
              data-testid="overlord-flow-closed-no-session"
            >
              No session is known in this tab, so there is no page to open.
            </p>
          )
        }
        raw={
          <p className="m-0 font-mono text-[10px] text-muted-foreground/60 break-all">
            {sessionId ? `session ${sessionId}` : `tab ${terminalId}`} · runner
            port {row.runnerPort ?? "not known"}
            {how === null && ` · recorded as ${row.closedBy}`}
          </p>
        }
      />
    </RecordRow>
  );
}
