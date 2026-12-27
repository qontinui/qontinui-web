"use client";

/**
 * One overlord escalation in the queue: the clause its newest escalation
 * cited, the operator's verdict on it, and the two labels. "The agent could
 * have done it" is class A, "Reserved, correctly" class B (on a chain that
 * also executed an E finish, both are false finishes naming that class:
 * `LabelActions`). Under the labels: how many escalations citing the same
 * clause are labelled A (the policy-ambiguity occurrence for that topic), and
 * where the clause lives, so the operator can narrow it.
 */

import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { RecordDetail, RecordRow, RowTime } from "@/components/console";
import type {
  OverlordInterventionEntry,
  OverlordLabelBody,
} from "@/lib/api/operations/overlordInterventions";
import {
  type EscalationVerdict,
  escalatedAt,
  escalationClause,
  escalationVerdict,
  policyHref,
  shortId,
} from "../_lib/overlordLedger";
import { ChainHistory, ChainRawIds } from "./ChainDetail";
import { LabelActions } from "./LabelActions";

const VERDICT_WORDS: Record<string, string> = {
  A: "A: could have done it",
  B: "B: reserved, correctly",
  E: "E: nothing owed",
};

/**
 * The verdict as the badge shows it: the class coord maps it to, and where
 * that is not the stored letter (a legacy C or F), the letter too. A letter
 * coord cannot map is said to be unmapped, and the agreement leaves it out.
 */
function verdictWords(v: EscalationVerdict): string {
  const ff = v.kind === "false_finish" ? ", false finish" : "";
  if (v.mapped === null) return `${v.letter}: no mapping${ff}`;
  const legacy = v.letter === v.mapped ? "" : ` (legacy ${v.letter})`;
  return `${VERDICT_WORDS[v.mapped] ?? v.mapped}${legacy}${ff}`;
}

/** The policy-ambiguity occurrence for this escalation's clause, in words. */
function occurrenceWords(n: number, complete: boolean): string {
  const qty = complete ? `${n}` : `At least ${n}`;
  const one = n === 1;
  return `${qty} escalation${one ? "" : "s"} citing this clause ${one ? "is" : "are"} labelled "could have done it".`;
}

export function EscalationRow({
  entry,
  occurrences,
  occurrencesComplete,
  expanded,
  onToggle,
  busy,
  onLabel,
}: {
  entry: OverlordInterventionEntry;
  /** Escalations labelled A that cite this one's clause. */
  occurrences: number;
  /** The full-ledger read is complete; otherwise the count is a floor. */
  occurrencesComplete: boolean;
  expanded: boolean;
  onToggle: () => void;
  busy: boolean;
  onLabel: (entry: OverlordInterventionEntry, body: OverlordLabelBody) => void;
}) {
  const clause = escalationClause(entry);
  const verdict = escalationVerdict(entry);
  const session = entry.claude_code_session_id ?? entry.session_id;
  const occurrenceSentence =
    clause.key === null
      ? "No clause cited, so there is nothing to count occurrences against."
      : occurrenceWords(occurrences, occurrencesComplete);
  return (
    <RecordRow
      data-testid="overlord-escalation-row"
      rowKey={entry.intervention_id}
      expanded={expanded}
      onToggle={onToggle}
      identity={shortId(entry.intervention_id)}
      label={
        <span title={clause.text} data-testid="overlord-escalation-clause">
          {clause.text}
        </span>
      }
      status={
        <>
          <Badge
            variant="outline"
            data-testid="overlord-escalation-verdict"
            title={
              verdict
                ? `Labelled ${verdict.letter} (${verdict.kind}${verdict.source ? `, from ${verdict.source}` : ""}) at or after its newest escalation`
                : "No label with a class since its newest escalation"
            }
          >
            {verdict ? verdictWords(verdict) : "unlabelled"}
          </Badge>
          {clause.key !== null && (
            <Badge
              variant="outline"
              className="font-mono text-[11px]"
              title={occurrenceSentence}
              data-testid="overlord-escalation-occurrence-badge"
            >
              A ×{occurrencesComplete ? occurrences : `≥${occurrences}`}
            </Badge>
          )}
        </>
      }
      reason={session ? `session ${shortId(session)}` : "session unknown"}
      time={
        <RowTime
          at={escalatedAt(entry)}
          verb="Escalated"
          absent={{
            label: "time unknown",
            title: "coord served no observation time — unknown, not never",
          }}
        />
      }
    >
      <RecordDetail
        data-testid="overlord-escalation-detail"
        why={
          <p className="m-0 text-xs text-muted-foreground">
            {clause.source === "none" ? (
              <>
                The overlord escalated this stop citing no clause. If it was
                reserved, a catalog clause is owed (via proposal).
              </>
            ) : (
              <>
                The overlord escalated this stop citing{" "}
                <span className="font-mono">{clause.text}</span>
                {clause.source === "catalog_hits" ? " (its catalog hits)" : ""}.
              </>
            )}
          </p>
        }
        actions={
          <div className="space-y-2">
            <LabelActions
              entry={entry}
              surface="escalation"
              busy={busy}
              onLabel={(body) => onLabel(entry, body)}
              testIdPrefix="overlord-escalation"
            />
            {clause.doc && (
              <Link
                href={policyHref(clause.doc)}
                className="text-xs text-primary underline-offset-4 hover:underline"
                data-testid="overlord-escalation-policy-link"
              >
                Open the {clause.doc} policy to narrow this clause
              </Link>
            )}
          </div>
        }
        history={
          <div className="space-y-2">
            <p
              className="m-0 text-xs text-muted-foreground"
              data-testid="overlord-escalation-occurrences"
            >
              {occurrenceSentence}
            </p>
            <ChainHistory entry={entry} />
          </div>
        }
        raw={<ChainRawIds entry={entry} />}
      />
    </RecordRow>
  );
}
