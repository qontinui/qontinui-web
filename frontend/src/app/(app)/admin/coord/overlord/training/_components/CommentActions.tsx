"use client";

import Link from "next/link";
import { CoordAdminOnly } from "@/components/admin/coord/CoordAdminOnly";
import { buttonVariants } from "@/components/ui/button";
import type { Entry } from "../../_rules/_lib/ruleModel";
import { ActionButton } from "../../_shared/ActionButton";
import { makeRuleHref } from "../../_shared/links";
import type { TrainingPage } from "../_hooks/useTrainingPage";
import { asksAgain, placesOf } from "../_lib/commentFacts";

const LINK_BUTTON = buttonVariants({ variant: "outline", size: "sm" });

const NO =
  "“No” deletes it. The text stays under “Deleted”, and you can restore it.";

function yesDoes({ words }: Entry): string {
  const kept =
    words.length === 0 ? ", and keeps the sentence as your words of today" : "";
  return `“Yes” puts it in force${kept}: from the next run on, every run is told to judge like this.`;
}

function restoreDoes(comment: Entry): string {
  return asksAgain(comment)
    ? "“Restore” asks you again whether it is right. No run follows it until you say yes."
    : "“Restore” puts it back in force: the next run reads it.";
}

/** What you can do with a comment: it depends on whether it is in force. */
export function CommentActions({
  comment,
  page: { comments, writes, writing, edit },
}: {
  comment: Entry;
  page: TrainingPage;
}) {
  const { id, state, rules, editable } = comment;
  const disabled = comments.busy;
  /** What the buttons do. It stands under them: nobody has to point at them first. */
  const does =
    state === "suggested"
      ? [yesDoes(comment), NO]
      : state === "deleted"
        ? [restoreDoes(comment)]
        : [];
  return (
    <>
      {!editable && (
        <p className="max-w-prose">
          This comment is stored as one block of text, so it can only be read
          here.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2 empty:hidden">
        <CoordAdminOnly>
          {editable && state === "suggested" && (
            <>
              <ActionButton
                id="overlord-training-yes"
                label="Yes, judge like this"
                does={yesDoes(comment)}
                effect="write"
                variant="default"
                disabled={disabled}
                onPress={() => writes.confirm(comment)}
              />
              <ActionButton
                id="overlord-training-no"
                label="No, forget it"
                does={NO}
                effect="write"
                disabled={disabled}
                onPress={() => writes.reject(comment)}
              />
            </>
          )}
          {editable && state === "in_force" && (
            <>
              <ActionButton
                id="overlord-training-edit"
                label="Edit"
                does="Opens the form with this comment in it."
                effect="read"
                disabled={disabled}
                onPress={() => edit(comment)}
              />
              <ActionButton
                id="overlord-training-delete"
                label="Delete"
                does="Asks before it deletes the comment."
                effect="read"
                disabled={disabled}
                onPress={() => {
                  writes.forget();
                  writing.work(id, {
                    doing: "delete",
                    from: comment,
                    reason: "",
                  });
                }}
              />
            </>
          )}
          {editable && state === "deleted" && (
            <ActionButton
              id="overlord-training-restore"
              label="Restore"
              does={restoreDoes(comment)}
              effect="write"
              disabled={disabled}
              onPress={() => writes.restore(comment)}
            />
          )}
          {state === "in_force" && rules.length === 0 && (
            <Link
              href={makeRuleHref(id)}
              className={LINK_BUTTON}
              title="Opens the form for a new rule, with the text of this comment in it."
              data-testid="overlord-training-make-rule"
            >
              Make it a rule
            </Link>
          )}
        </CoordAdminOnly>
        {placesOf(comment).map(({ text, href }) => (
          <Link key={href} href={href} className={LINK_BUTTON}>
            {text}
          </Link>
        ))}
      </div>
      <CoordAdminOnly>
        {editable && does.length > 0 && (
          <div
            className="max-w-prose space-y-1 text-xs text-muted-foreground"
            data-testid="overlord-training-does"
          >
            {does.map((sentence) => (
              <p key={sentence}>{sentence}</p>
            ))}
          </div>
        )}
      </CoordAdminOnly>
    </>
  );
}
