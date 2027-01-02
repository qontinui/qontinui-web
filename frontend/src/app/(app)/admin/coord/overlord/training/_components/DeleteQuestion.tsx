"use client";

import type { Entry } from "../../_rules/_lib/ruleModel";
import { ActionButton } from "../../_shared/ActionButton";
import { Panel } from "../../_shared/Panel";
import { TextField } from "../../_shared/TextField";
import type { TrainingPage } from "../_hooks/useTrainingPage";

/** Before a comment is deleted: what follows from it, and why you do it. */
export function DeleteQuestion({
  comment,
  reason,
  page: { comments, writes, writing, drop },
}: {
  comment: Entry;
  /** What you wrote so far. */
  reason: string;
  page: TrainingPage;
}) {
  const { id } = comment;
  const { busy } = comments;
  return (
    <Panel
      heading="Delete this comment?"
      data-testid="overlord-training-delete-form"
    >
      <p className="max-w-prose">
        From the next run on it counts no more. You can restore it.
      </p>
      <TextField
        label="Why do you delete it? (optional)"
        value={reason}
        disabled={busy}
        onValue={(text) =>
          writing.work(id, { doing: "delete", from: comment, reason: text })
        }
      />
      <div className="flex flex-wrap items-center gap-2">
        <ActionButton
          id="overlord-training-delete-confirm"
          label="Delete comment"
          sending="Deleting…"
          does="Takes the comment out of force. It stays under “Deleted”, and you can restore it."
          effect="write"
          variant="destructive"
          disabled={busy}
          onPress={async () => {
            const { ok } = await writes.remove(comment, reason);
            if (ok) writing.work(id, null);
          }}
        />
        <ActionButton
          id="overlord-training-delete-cancel"
          label="Keep it"
          does="Closes this question and deletes nothing."
          effect="read"
          variant="ghost"
          disabled={busy}
          onPress={() => drop(id)}
        />
      </div>
    </Panel>
  );
}
