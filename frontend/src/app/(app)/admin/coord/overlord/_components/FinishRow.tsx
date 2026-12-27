"use client";

/**
 * One chain awaiting the operator's verdict on its executed finish: the
 * overlord marked the session finished and executed it, and nobody has said
 * whether it was right. A re-check or a re-judgment since then is badged, and
 * does not settle it. The finish is usually class E; coord's finish predicate
 * has no class term, so a legacy finish of another class is listed too, and
 * its detail says why it takes class labels only. The labels sit in the
 * detail's actions slot.
 */

import { Badge } from "@/components/ui/badge";
import { RecordDetail, RecordRow, RowTime } from "@/components/console";
import type {
  OverlordInterventionEntry,
  OverlordLabelBody,
} from "@/lib/api/operations/overlordInterventions";
import {
  isExecutedEFinish,
  newestExecutedFinishRow,
  shortId,
} from "../_lib/overlordLedger";
import { ChainHistory, ChainRawIds } from "./ChainDetail";
import { LabelActions } from "./LabelActions";

export function FinishRow({
  entry,
  expanded,
  onToggle,
  busy,
  onLabel,
}: {
  entry: OverlordInterventionEntry;
  expanded: boolean;
  onToggle: () => void;
  busy: boolean;
  onLabel: (entry: OverlordInterventionEntry, body: OverlordLabelBody) => void;
}) {
  const session = entry.claude_code_session_id ?? entry.session_id;
  const eFinish = isExecutedEFinish(entry);
  const finishClass =
    newestExecutedFinishRow(entry)?.stop_class ??
    "with no class (coord served none)";
  return (
    <RecordRow
      data-testid="overlord-finish-row"
      rowKey={entry.intervention_id}
      expanded={expanded}
      onToggle={onToggle}
      identity={shortId(entry.intervention_id)}
      label={
        <span title={session ?? "session unknown"}>
          Executed finish · session{" "}
          <span className="font-mono">
            {session ? shortId(session) : "unknown"}
          </span>
        </span>
      }
      status={
        <>
          {entry.verb !== "finish+close" && (
            <Badge
              variant="outline"
              title="The chain's newest row: the overlord re-checked or re-judged the session after the finish"
              data-testid="overlord-finish-row-since"
            >
              since: {entry.verb} ({entry.stop_class ?? "?"})
            </Badge>
          )}
          <Badge
            variant="outline"
            title="No label and no passed T+24 h re-check on the chain's newest executed finish or a later row"
            data-testid="overlord-finish-row-no-verdict"
          >
            no verdict
          </Badge>
        </>
      }
      time={
        <RowTime
          at={entry.observed_at}
          verb="Observed"
          absent={{
            label: "time unknown",
            title: "coord served no observation time — unknown, not never",
          }}
        />
      }
    >
      <RecordDetail
        data-testid="overlord-finish-detail"
        why={
          eFinish ? (
            <p className="m-0 text-xs text-muted-foreground">
              The overlord classified this stop E (nothing owed) and marked the
              session finished. Was it right? If it still owed work, record a
              false finish (A, B, or without a class), naming the owed item if
              you can; the page then offers{" "}
              <code className="font-mono">/finish-session --undo</code> for the
              session.
            </p>
          ) : (
            <p
              className="m-0 text-xs text-muted-foreground"
              data-testid="overlord-finish-why-class"
            >
              The overlord classified this finish {finishClass} and marked the
              session finished. A false finish grades an E finish, so this page
              offers no false-finish button here. Label the class the stop
              should have had.
            </p>
          )
        }
        actions={
          <LabelActions
            entry={entry}
            surface="finish"
            busy={busy}
            onLabel={(body) => onLabel(entry, body)}
            testIdPrefix="overlord-finish"
          />
        }
        history={<ChainHistory entry={entry} />}
        raw={<ChainRawIds entry={entry} />}
      />
    </RecordRow>
  );
}
