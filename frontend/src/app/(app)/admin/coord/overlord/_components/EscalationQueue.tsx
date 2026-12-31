"use client";

/**
 * The queue of overlord escalations: every chain with an `escalate` row,
 * whatever came after it, unlabelled ones first. Each takes "The agent could
 * have done it" (class A) or "Reserved, correctly" (class B), and shows how
 * many escalations citing the same clause are labelled A.
 *
 * The page records the label, with the cited clause on it, and nothing more:
 * the policy-ambiguity occurrence finding and the policy-proposal draft are
 * written elsewhere, from those labels. The overlord never writes policy.
 */

import { RecordList } from "@/components/console";
import type {
  OverlordInterventionEntry,
  OverlordLabelBody,
} from "@/lib/api/operations/overlordInterventions";
import { escalationClause, type WriteOutcome } from "../_lib/overlordLedger";
import type { ChainSetRead } from "../_hooks/useLedgerReads";
import { EscalationRow } from "./EscalationRow";
import { WriteOutcomeNotice } from "./WriteOutcomeNotice";

export function EscalationQueue({
  read,
  queue,
  occurrences,
  busy,
  outcome,
  onLabel,
}: {
  read: ChainSetRead;
  /** The escalations in queue order; `null` until they have answered. */
  queue: OverlordInterventionEntry[] | null;
  /** Escalations labelled A, per cited clause key. */
  occurrences: ReadonlyMap<string, number>;
  busy: boolean;
  outcome: WriteOutcome | undefined;
  onLabel: (entry: OverlordInterventionEntry, body: OverlordLabelBody) => void;
}) {
  const unknown = read.failed && !read.loaded;
  const complete = read.set?.complete ?? false;
  return (
    <section className="space-y-2" data-testid="overlord-ledger-escalations">
      <h2 className="m-0 text-xs font-medium uppercase tracking-wide text-muted-foreground">
        Escalation queue
      </h2>
      <p className="m-0 text-xs text-muted-foreground">
        Every chain the overlord escalated, unlabelled first. This page records
        your label and counts it against the clause the escalation cited; it
        does not itself write the policy-ambiguity occurrence finding or the
        proposal draft.
      </p>
      <WriteOutcomeNotice
        outcome={outcome}
        data-testid="overlord-escalations-outcome"
      />
      {read.failed && read.loaded && (
        <p
          className="m-0 text-xs text-muted-foreground"
          data-testid="overlord-escalations-stale"
        >
          The latest refresh failed ({read.failure}); this is the last good
          read.
        </p>
      )}
      {read.set !== null && !complete && (
        <p
          className="m-0 text-xs text-muted-foreground"
          data-testid="overlord-escalations-capped"
        >
          The ledger read is incomplete ({read.set.gaps.join("; ")}): the queue
          may miss escalations, and the counts below are floors.
        </p>
      )}
      <RecordList
        items={queue ?? []}
        itemKey={(e) => e.intervention_id}
        loaded={read.loaded || read.failed}
        skeletonRows={2}
        renderRow={(e, ctx) => {
          const key = escalationClause(e).key;
          return (
            <EscalationRow
              entry={e}
              occurrences={key === null ? 0 : (occurrences.get(key) ?? 0)}
              occurrencesComplete={complete}
              expanded={ctx.expanded}
              onToggle={ctx.onToggle}
              busy={busy}
              onLabel={onLabel}
            />
          );
        }}
        empty={
          unknown ? (
            <p
              className="m-0 text-sm italic text-muted-foreground"
              data-testid="overlord-escalations-unknown"
            >
              UNKNOWN — {read.failure ?? "the ledger could not be read"}. This
              is not an empty queue.
            </p>
          ) : (
            <p
              className="m-0 text-sm italic text-muted-foreground"
              data-testid="overlord-escalations-empty"
            >
              The overlord has no escalation on record
              {read.set !== null && !complete ? " among those read" : ""}
              {read.failed ? " at the last good read" : ""}.
            </p>
          )
        }
      />
    </section>
  );
}
