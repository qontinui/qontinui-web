"use client";

/**
 * The parts of a chain's detail every list on `/admin/coord/overlord` shows:
 * the chain's rows oldest first (`RecordDetail`'s history slot), and its raw
 * ids (the raw slot).
 */

import { relativeTime } from "@/components/console";
import type {
  OverlordInterventionEntry,
  OverlordInterventionRow,
} from "@/lib/api/operations/overlordInterventions";
import {
  chainLength,
  chainRows,
  currentLabel,
  labelWordsOf,
  ownLabelNote,
  unattributedLabelNote,
} from "../_lib/overlordLedger";

function rowLabelWords(row: OverlordInterventionRow): string | null {
  const words = labelWordsOf(row);
  return words === null ? null : `labelled ${words}`;
}

/**
 * One line per row of the chain, oldest first: when, class, verb, mode,
 * label, and a label's note on the one row that introduced it (later rows
 * inherit the evidence it rides in).
 */
export function ChainHistory({ entry }: { entry: OverlordInterventionEntry }) {
  const rows = chainRows(entry);
  const { count, floor } = chainLength(entry);
  return (
    <div className="space-y-1 text-[11px] text-muted-foreground">
      <p className="m-0" data-testid="overlord-chain-length">
        {floor
          ? `A chain of at least ${count} row${count === 1 ? "" : "s"}; its older rows are not shown, and coord did not say how many there are.`
          : `Chain of ${count} row${count === 1 ? "" : "s"}${
              entry.history_truncated
                ? `; the oldest ${count - rows.length} are not shown`
                : ""
            }.`}
      </p>
      <ol
        className="m-0 list-none space-y-0.5 p-0"
        data-testid="overlord-chain-history"
      >
        {rows.map((row, index) => {
          const label = rowLabelWords(row);
          const note = ownLabelNote(rows, index, entry.history_truncated);
          const unattributed = unattributedLabelNote(
            rows,
            index,
            entry.history_truncated
          );
          return (
            <li key={row.id}>
              {relativeTime(row.recorded_at ?? row.observed_at, {
                absent: "time unknown",
              })}{" "}
              · class {row.stop_class ?? "?"} · {row.verb} · {row.mode}
              {label ? ` · ${label}` : ""}
              {label && row.label_source ? ` (${row.label_source})` : ""}
              {note ? ` · note "${note}"` : ""}
              {unattributed
                ? ` · note "${unattributed}" (written here or on an older row not shown)`
                : ""}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** The current label in words, with where it came from. */
export function currentLabelWords(entry: OverlordInterventionEntry): string {
  const label = currentLabel(entry);
  if (!label) return "unlabelled";
  return label.source ? `${label.label} (${label.source})` : label.label;
}

export function ChainRawIds({ entry }: { entry: OverlordInterventionEntry }) {
  return (
    <div className="space-y-0.5 break-all font-mono text-[10px] text-muted-foreground/60">
      <div>intervention {entry.intervention_id}</div>
      <div>row {entry.id}</div>
      <div>session {entry.session_id ?? "unknown"}</div>
      <div>claude {entry.claude_code_session_id ?? "unknown"}</div>
    </div>
  );
}
