"use client";

/**
 * The one-click labels for one chain, for `RecordDetail`'s `actions` slot
 * (never inside the `RecordRow`, which is one button). Every button is
 * disabled while a write is in flight.
 *
 * What a button posts depends on the CHAIN, not on the list it sits in
 * (`labelBodyFor`). On a chain that executed an E finish, A and B say the
 * finish was false, so they post `{label_kind: "false_finish",
 * operator_label}`; "False finish: it still owed work" posts a bare
 * `false_finish`; all three carry the optional note; and E ("Finish was
 * right", where offered) stays a `class` label with no note. On any other
 * chain A, B and E are `class` labels and there is no note, except that on a
 * truncated chain whose newest row is class E and whose served rows hold no
 * executed E finish, A and B are disabled with the reason shown
 * (`finishMayBeHidden`): its finish may be in the rows coord did not serve.
 * The reason links the by-id form (`labelByIdHref`), whose false finish naming
 * A or B is an `operator_page` label the calibration window counts.
 */

import { useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type {
  OperatorClassLabel,
  OverlordInterventionEntry,
  OverlordLabelBody,
} from "@/lib/api/operations/overlordInterventions";
import {
  HIDDEN_FINISH_REASON,
  NOTE_MAX,
  falseFinishBody,
  finishMayBeHidden,
  isExecutedEFinish,
  labelBodyFor,
  labelByIdHref,
} from "../_lib/overlordLedger";

interface ClassChoice {
  label: OperatorClassLabel;
  text: string;
  /** What the button records on a chain with no executed E finish. */
  title: string;
  /** What it records on a chain that executed an E finish. */
  finishTitle: string;
}

const A_ON_FINISH =
  "Records a false finish, class A: the session owed work it could have done itself";
const B_ON_FINISH =
  "Records a false finish, class B: the session waited on a decision reserved to the operator";
const E_ON_FINISH =
  "Class E: nothing was owed, so marking the session finished was right (the note is not sent)";

/** Where the buttons sit; each list asks its own question. */
export type LabelSurface = "finish" | "escalation" | "ledger";

const CHOICES: Record<LabelSurface, readonly ClassChoice[]> = {
  // An executed finish awaiting a verdict: was the finish right?
  finish: [
    {
      label: "E",
      text: "Finish was right",
      title: "Class E: nothing was owed",
      finishTitle: E_ON_FINISH,
    },
    {
      label: "A",
      text: "A: owed work",
      title: "Class A: the session owed work it could have done itself",
      finishTitle: A_ON_FINISH,
    },
    {
      label: "B",
      text: "B: reserved",
      title: "Class B: the stop waited on a decision reserved to the operator",
      finishTitle: B_ON_FINISH,
    },
  ],
  // An escalation: could the agent have done it, or was it reserved?
  escalation: [
    {
      label: "A",
      text: "The agent could have done it",
      title:
        "Class A: no clause reserved this; the label is counted against the clause the escalation cited, so its recurrence can propose narrowing it",
      finishTitle: `${A_ON_FINISH}. The label is counted against the clause the escalation cited`,
    },
    {
      label: "B",
      text: "Reserved, correctly",
      title:
        "Class B: a served clause reserved this to the operator; with no clause cited, a catalog clause is owed (via proposal)",
      finishTitle: `${B_ON_FINISH}. With no clause cited, a catalog clause is owed (via proposal)`,
    },
  ],
  // Any chain of the full ledger.
  ledger: [
    {
      label: "A",
      text: "A: owed work",
      title: "Class A: the session owed work it could have done itself",
      finishTitle: A_ON_FINISH,
    },
    {
      label: "B",
      text: "B: reserved",
      title:
        "Class B: the decision is reserved to the operator by a served clause",
      finishTitle: B_ON_FINISH,
    },
    {
      label: "E",
      text: "E: nothing owed",
      title: "Class E: nothing was owed",
      finishTitle: E_ON_FINISH,
    },
  ],
};

export function LabelActions({
  entry,
  surface,
  busy,
  onLabel,
  testIdPrefix,
}: {
  entry: OverlordInterventionEntry;
  surface: LabelSurface;
  busy: boolean;
  onLabel: (body: OverlordLabelBody) => void;
  testIdPrefix: string;
}) {
  const [note, setNote] = useState("");
  // A false finish grades an executed E finish, so the page offers one only on
  // a chain that executed one, where A and B are false finishes too. (coord's
  // door also takes one on a chain whose newest row is class E.)
  const finish = isExecutedEFinish(entry);
  // Only E is safe where the chain's finish may not have been served.
  const hidden = finishMayBeHidden(entry);
  return (
    <div className="space-y-2" data-testid={`${testIdPrefix}-actions`}>
      {finish && (
        <div className="flex flex-wrap items-center gap-2">
          <Input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={NOTE_MAX}
            disabled={busy}
            placeholder="Optional: the item it still owed"
            aria-label="What the session still owed (optional)"
            className="h-8 max-w-md text-xs"
            data-testid={`${testIdPrefix}-note`}
          />
          <span className="text-[11px] text-muted-foreground tabular-nums">
            {note.length}/{NOTE_MAX}
          </span>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {CHOICES[surface].map((c) => (
          <Button
            key={c.label}
            size="sm"
            variant="outline"
            disabled={busy || (hidden && c.label !== "E")}
            title={
              hidden && c.label !== "E"
                ? `Disabled: ${HIDDEN_FINISH_REASON}. Label it on the by-id form instead.`
                : finish
                  ? c.finishTitle
                  : c.title
            }
            onClick={() => onLabel(labelBodyFor(entry, c.label, note))}
            data-testid={`${testIdPrefix}-label-${c.label}`}
          >
            {c.text}
          </Button>
        ))}
        {finish && (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            title="Records a false finish: the session was marked finished while it still owed work"
            onClick={() => onLabel(falseFinishBody(entry, note))}
            data-testid={`${testIdPrefix}-false-finish`}
          >
            False finish: it still owed work
          </Button>
        )}
      </div>
      {finish && (
        <p className="m-0 text-[11px] text-muted-foreground">
          This chain executed an E finish, so A and B record a false finish with
          that class. The note goes with A, B and False finish
          {surface === "escalation" ? "" : "; E takes none"}.
        </p>
      )}
      {hidden && (
        <p
          className="m-0 text-[11px] text-muted-foreground"
          data-testid={`${testIdPrefix}-hidden-finish`}
        >
          A and B are disabled: {HIDDEN_FINISH_REASON}. To record a false
          finish, use the{" "}
          <Link
            href={labelByIdHref(entry.intervention_id)}
            className="text-primary underline-offset-4 hover:underline"
            data-testid={`${testIdPrefix}-hidden-finish-form`}
          >
            by-id label form
          </Link>{" "}
          with label kind false_finish and class A or B: it records an
          operator_page label, which the calibration window counts. /next-move
          --label records an agent label, which the window does not count.
        </p>
      )}
    </div>
  );
}
