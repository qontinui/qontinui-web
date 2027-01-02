"use client";

/**
 * One session that stayed the same in consecutive rounds over all open tabs
 * (style guide R2 row, R5 detail).
 *
 * The row is a `<RecordRow>` button, so the link to the session cannot live on
 * it (a link inside a button is invalid and unreachable by keyboard); it is the
 * detail's action, to `/sessions/<claude_session_id>`, the console's per-session
 * view, which resolves a Claude session id. A row whose Claude session id was
 * never proven has no page to open, and says so instead of hiding the gap.
 */

import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { RecordDetail, RecordRow, RowTime } from "@/components/console";
import type { FlowUnchangedSession } from "@/lib/api/operations/overlordFlow";
import { atTime } from "../../_shared/atTime";
import { sessionHref } from "../../_shared/links";
import { lastLookWords } from "../_lib/lastLook";
import {
  judgmentHref,
  rowName,
  unchangedRowKey,
} from "../_lib/overlordFlowStatus";
import { reasonSentences, stateWords, withoutWords } from "../_lib/tabWords";
import { NARROW_ROW } from "./narrowRow";

export function UnchangedRow({
  row,
  title,
  now,
  expanded,
  onToggle,
}: {
  row: FlowUnchangedSession;
  /** What the Activity page calls the session. */
  title: string | null;
  now: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  const session = row.claude_session_id;
  const name = rowName(row.session_name ?? title, session, row.terminal_id);
  const state = stateWords(row.verdict);
  const rounds = row.consecutive_full_passes;
  const reasons =
    row.reason_codes.length > 0
      ? reasonSentences(row.reason_codes).join(" ")
      : "No reason is recorded.";
  const withoutWord = withoutWords(row.verdict, row.reason_codes);
  const look = row.last_intervention;
  const lookWords = lastLookWords(row, now);
  const lookHref = judgmentHref(row);
  return (
    <RecordRow
      data-testid="overlord-flow-unchanged-row"
      className={NARROW_ROW}
      rowKey={unchangedRowKey(row)}
      expanded={expanded}
      onToggle={onToggle}
      identity={
        <span
          className="font-sans text-[11px]"
          data-testid="overlord-flow-unchanged-verdict"
        >
          {state}
        </span>
      }
      label={<span title={name}>{name}</span>}
      status={
        <Badge
          variant="outline"
          className="text-[11px]"
          title="Found in the same state, for the same reasons, in this many rounds in a row. Only rounds over all open tabs count."
          data-testid="overlord-flow-unchanged-passes"
        >
          the same in {rounds} rounds
        </Badge>
      }
      reason={reasons}
      reasonTestId="overlord-flow-unchanged-reasons"
      time={<RowTime at={row.last_seen_at || null} verb="Last seen" />}
    >
      <RecordDetail
        why={
          <div className="space-y-1 text-[13px] text-foreground/85">
            <p className="m-0">
              The same in each of the last {rounds} rounds over all open tabs:{" "}
              {state}.{" "}
              {row.first_seen_at
                ? `First seen like this ${atTime(row.first_seen_at, now)}.`
                : "Since when is not known."}
            </p>
            {reasons && <p className="m-0">{reasons}</p>}
            {lookWords && (
              <p className="m-0" data-testid="overlord-flow-unchanged-judgment">
                {lookWords}
              </p>
            )}
          </div>
        }
        actions={
          session ? (
            <span className="flex flex-wrap gap-4">
              <Link
                href={sessionHref(session)}
                className="text-xs text-primary underline-offset-4 hover:underline"
                data-testid="overlord-flow-unchanged-open"
              >
                Open session
              </Link>
              {lookHref && (
                <Link
                  href={lookHref}
                  className="text-xs text-primary underline-offset-4 hover:underline"
                  data-testid="overlord-flow-unchanged-label"
                >
                  Open this look
                </Link>
              )}
            </span>
          ) : (
            <p
              className="text-xs text-muted-foreground m-0"
              data-testid="overlord-flow-unchanged-no-session"
            >
              No session is known in this tab, so there is no page to open.
            </p>
          )
        }
        raw={
          <p className="m-0 font-mono text-[10px] text-muted-foreground/60 break-all">
            {[
              `session ${session ?? "not known"}`,
              `tab ${row.terminal_id}`,
              `runner port ${row.runner_port ?? "not known"}`,
              look &&
                `look ${look.intervention_id} (${look.stop_class}, ${look.verb}, ${look.mode})`,
              withoutWord.length > 0 && `recorded as ${withoutWord.join(", ")}`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        }
      />
    </RecordRow>
  );
}
