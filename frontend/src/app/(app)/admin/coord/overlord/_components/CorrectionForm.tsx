"use client";

import { useId, useState } from "react";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { formHint, problemOf, type FormText } from "../_lib/answerForm";
import { ANSWERS, answersFor, type AnswerId } from "../_lib/correction";
import { rewritesSentences } from "../_lib/commentWrite";
import type { Line } from "../_lib/lists";
import type { Entry } from "../_rules/_lib/ruleModel";
import { ActionButton } from "../_shared/ActionButton";
import { Panel } from "../_shared/Panel";
import { TextField } from "../_shared/TextField";

const HEADING = "What was wrong?";

/** "Wrong": what was wrong, in one of the answers that fit, and in your words. */
export function CorrectionForm({
  line,
  form,
  written,
  takesComments,
  waits,
  busy,
  onForm,
  onSend,
}: {
  line: Line;
  form: FormText;
  /** Your comment on the decision, when there is one already. */
  written: Entry | null;
  /** The project keeps your comments; else only the verdict is stored. */
  takesComments: boolean;
  /** Why it cannot be sent yet; null when it can. */
  waits: string | null;
  busy: boolean;
  /** Null closes the form. */
  onForm: (form: FormText | null) => void;
  onSend: (answer: AnswerId, comment: string) => Promise<void>;
}) {
  const id = useId();
  const [tried, setTried] = useState(false);
  const { answer, comment } = form;
  const rewrites =
    written && answer ? rewritesSentences(line, written, answer) : null;
  const problem = tried ? problemOf(form) : null;

  const send = async () => {
    setTried(true);
    if (answer !== null && problemOf(form) === null) {
      await onSend(answer, comment);
    }
  };

  return (
    <Panel heading={HEADING} data-testid="overlord-activity-form">
      <RadioGroup
        aria-label={HEADING}
        value={answer ?? ""}
        onValueChange={(chosen) =>
          onForm({ ...form, answer: chosen as AnswerId })
        }
        disabled={busy}
      >
        {answersFor(line, takesComments).map((option) => (
          <div key={option} className="flex items-center gap-2">
            <RadioGroupItem id={`${id}-${option}`} value={option} />
            <Label
              htmlFor={`${id}-${option}`}
              className="leading-5 font-normal"
            >
              {ANSWERS[option].label}
            </Label>
          </div>
        ))}
      </RadioGroup>
      <TextField
        label={
          answer === "something_else"
            ? "Your comment"
            : "Your comment (optional)"
        }
        hint={formHint(line, form, takesComments)}
        value={comment}
        disabled={busy}
        invalid={problem !== null && answer !== null}
        onValue={(text) => onForm({ ...form, comment: text })}
      />
      {rewrites && (
        <p role="status" className="max-w-prose text-xs">
          {rewrites}
        </p>
      )}
      {problem && (
        <p role="alert" className="text-xs font-medium">
          {problem}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <ActionButton
          id={`overlord-activity-send-${line.id}`}
          label="Send"
          sending="Sending…"
          does={
            takesComments
              ? "Stores your answer with the decision, and your comment for the next runs."
              : "Stores your answer with the decision."
          }
          effect="write"
          variant="default"
          disabled={busy || waits !== null}
          onPress={send}
        />
        <ActionButton
          id={`overlord-activity-cancel-${line.id}`}
          label="Cancel"
          does="Closes the form and sends nothing."
          effect="read"
          variant="ghost"
          disabled={busy}
          onPress={() => onForm(null)}
        />
        {waits && (
          <p role="status" className="text-xs text-muted-foreground">
            {waits}
          </p>
        )}
      </div>
    </Panel>
  );
}
