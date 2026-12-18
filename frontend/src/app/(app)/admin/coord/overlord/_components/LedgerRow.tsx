"use client";

/**
 * One chain of the full ledger: its class, verb, mode, when it was observed,
 * the session, the current label and where it came from, the chain's length
 * and the clause it cited. Every row takes a one-click label: A, B or E as a
 * class, except that on a chain that executed an E finish A and B are false
 * finishes, beside a bare "False finish" (`LabelActions`). A chain whose
 * current finish label is a false finish carries the `/finish-session --undo`
 * offer.
 */

import { Badge } from "@/components/ui/badge";
import { RecordDetail, RecordRow, RowTime } from "@/components/console";
import type {
  OverlordInterventionEntry,
  OverlordLabelBody,
} from "@/lib/api/operations/overlordInterventions";
import {
  chainLength,
  escalationClause,
  falseFinishNote,
  hasFalseFinish,
  isExecutedFinish,
  shortId,
} from "../_lib/overlordLedger";
import { ChainHistory, ChainRawIds, currentLabelWords } from "./ChainDetail";
import { LabelActions } from "./LabelActions";
import { UndoOffer } from "./UndoOffer";

export function LedgerRow({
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
  const clause = escalationClause(entry);
  const session = entry.claude_code_session_id ?? entry.session_id;
  const executedFinish = isExecutedFinish(entry);
  const falseFinish = hasFalseFinish(entry);
  const note = falseFinish ? falseFinishNote(entry) : null;
  const length = chainLength(entry);
  const rowCount = length.floor ? `${length.count}+` : `${length.count}`;
  const rowWords = `${length.floor ? "at least " : ""}${length.count} row${length.count === 1 ? "" : "s"}`;
  return (
    <RecordRow
      data-testid="overlord-ledger-row"
      rowKey={entry.intervention_id}
      expanded={expanded}
      onToggle={onToggle}
      identity={shortId(entry.intervention_id)}
      label={
        <span title={session ?? "session unknown"}>
          <span className="font-mono">{entry.verb}</span> · session{" "}
          <span className="font-mono">
            {session ? shortId(session) : "unknown"}
          </span>
        </span>
      }
      status={
        <>
          <Badge
            variant="outline"
            title={`Stop class ${entry.stop_class ?? "unknown"}`}
            data-testid="overlord-ledger-row-class"
          >
            {entry.stop_class ?? "?"}
          </Badge>
          <Badge
            variant="outline"
            title={
              entry.mode === "shadow"
                ? "Shadow: what the overlord would have done"
                : "Live: what the overlord did"
            }
            data-testid="overlord-ledger-row-mode"
          >
            {entry.mode}
          </Badge>
          <Badge
            variant="outline"
            title={`Current label: ${currentLabelWords(entry)}; the chain has ${rowWords}`}
            data-testid="overlord-ledger-row-label"
          >
            {currentLabelWords(entry)} · {rowCount}
          </Badge>
        </>
      }
      reason={clause.source === "none" ? undefined : clause.text}
      reasonTestId="overlord-ledger-row-clause"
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
        data-testid="overlord-ledger-detail"
        why={
          <p className="m-0 text-xs text-muted-foreground">
            Class {entry.stop_class ?? "unknown"}, {entry.verb} ({entry.mode})
            {executedFinish ? ", an executed finish" : ""}. Cited:{" "}
            <span className="font-mono">{clause.text}</span>. Label:{" "}
            {currentLabelWords(entry)}.
          </p>
        }
        problems={
          falseFinish ? (
            <div className="space-y-1">
              <p className="m-0 text-xs text-muted-foreground">
                Labelled a false finish: it still owed work
                {note ? ` (${note})` : ""}.
              </p>
              <UndoOffer
                claudeCodeSessionId={entry.claude_code_session_id}
                data-testid="overlord-ledger-undo"
              />
            </div>
          ) : undefined
        }
        actions={
          <LabelActions
            entry={entry}
            surface="ledger"
            busy={busy}
            onLabel={(body) => onLabel(entry, body)}
            testIdPrefix="overlord-ledger"
          />
        }
        history={<ChainHistory entry={entry} />}
        raw={<ChainRawIds entry={entry} />}
      />
    </RecordRow>
  );
}
