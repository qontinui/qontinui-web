"use client";

/**
 * "Finishes awaiting a verdict" — the chains holding an executed live finish
 * (on any row, so a later re-check or re-judgment does not hide one) with no
 * label of either kind and no cleared T+24 h re-check on that finish or
 * after it, oldest first (plan
 * `2026-10-01-overlord-session-supervisor-classifies-stops-and-absorbs-avoidable-escalations`
 * Phase 5, Revision 4). It sits above everything but the headlines, because
 * Phase 0's clause 2 cannot pass while any remain.
 *
 * Below the list, collapsed: the finishes whose current label is a false
 * finish, each with its `/finish-session --undo` offer.
 */

import { Badge } from "@/components/ui/badge";
import { CollapsiblePanel, RecordList } from "@/components/console";
import type {
  OverlordInterventionEntry,
  OverlordLabelBody,
} from "@/lib/api/operations/overlordInterventions";
import {
  countWords,
  falseFinishNote,
  shortId,
  type WriteOutcome,
} from "../_lib/overlordLedger";
import type { ChainSetRead } from "../_hooks/useLedgerReads";
import { FinishRow } from "./FinishRow";
import { UndoOffer } from "./UndoOffer";
import { WriteOutcomeNotice } from "./WriteOutcomeNotice";

export function FinishesSection({
  read,
  awaiting,
  falseFinished,
  busy,
  outcome,
  onLabel,
}: {
  read: ChainSetRead;
  /** `null` until the full-ledger read has answered. */
  awaiting: OverlordInterventionEntry[] | null;
  /** Finishes whose current label is a false finish; `null` until read. */
  falseFinished: OverlordInterventionEntry[] | null;
  busy: boolean;
  outcome: WriteOutcome | undefined;
  onLabel: (entry: OverlordInterventionEntry, body: OverlordLabelBody) => void;
}) {
  const unknown = read.failed && !read.loaded;
  const capped = read.set !== null && !read.set.complete;
  return (
    <section className="space-y-2" data-testid="overlord-ledger-finishes">
      <h2 className="m-0 text-xs font-medium uppercase tracking-wide text-muted-foreground">
        Finishes awaiting a verdict
      </h2>
      <p className="m-0 text-xs text-muted-foreground">
        Executed live finishes with no label and no cleared T+24 h re-check
        since the chain&apos;s newest finish, oldest first. Phase 0&apos;s
        clause 2 cannot pass while any remain.
      </p>
      <WriteOutcomeNotice
        outcome={outcome}
        data-testid="overlord-finishes-outcome"
      />
      {read.failed && read.loaded && (
        <p
          className="m-0 text-xs text-muted-foreground"
          data-testid="overlord-finishes-stale"
        >
          The latest refresh failed ({read.failure}); this is the last good
          read.
        </p>
      )}
      {capped && (
        <p
          className="m-0 text-xs text-muted-foreground"
          data-testid="overlord-finishes-capped"
        >
          The ledger read is incomplete ({read.set?.gaps.join("; ")}), so other
          finishes may also await a verdict.
        </p>
      )}
      <RecordList
        items={awaiting ?? []}
        itemKey={(e) => e.intervention_id}
        loaded={read.loaded || read.failed}
        skeletonRows={2}
        renderRow={(e, ctx) => (
          <FinishRow
            entry={e}
            expanded={ctx.expanded}
            onToggle={ctx.onToggle}
            busy={busy}
            onLabel={onLabel}
          />
        )}
        empty={
          unknown ? (
            <p
              className="m-0 text-sm italic text-muted-foreground"
              data-testid="overlord-finishes-unknown"
            >
              UNKNOWN — {read.failure ?? "the ledger could not be read"}.
              Whether any executed finish awaits a verdict is unknown; this is
              not an empty list.
            </p>
          ) : (
            <p
              className="m-0 text-sm italic text-muted-foreground"
              data-testid="overlord-finishes-empty"
            >
              No executed finish awaits a verdict
              {capped ? " among those read" : ""}
              {read.failed ? " at the last good read" : ""}.
            </p>
          )
        }
      />
      {falseFinished && falseFinished.length > 0 && (
        <CollapsiblePanel
          title="Labelled false finishes"
          titleAs="h3"
          defaultOpen={false}
          summary={
            <Badge
              variant="outline"
              className="font-mono text-[11px]"
              title={
                capped
                  ? "At least this many: the ledger read is incomplete, so a false finish it did not read is not counted"
                  : undefined
              }
              data-testid="overlord-false-finishes-count"
            >
              {countWords(falseFinished.length, !capped)}
            </Badge>
          }
          data-testid="overlord-false-finishes"
        >
          <ul className="m-0 list-none space-y-2 p-0">
            {falseFinished.map((e) => {
              const note = falseFinishNote(e);
              const session = e.claude_code_session_id ?? e.session_id;
              return (
                <li
                  key={e.intervention_id}
                  className="space-y-0.5"
                  data-testid="overlord-false-finish-item"
                >
                  <p className="m-0 text-xs text-muted-foreground">
                    Intervention{" "}
                    <span className="font-mono">
                      {shortId(e.intervention_id)}
                    </span>
                    , session{" "}
                    <span className="font-mono">
                      {session ? shortId(session) : "unknown"}
                    </span>
                    {note ? ` — still owed: ${note}` : ""}
                  </p>
                  <UndoOffer claudeCodeSessionId={e.claude_code_session_id} />
                </li>
              );
            })}
          </ul>
        </CollapsiblePanel>
      )}
    </section>
  );
}
