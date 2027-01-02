"use client";

import { holders } from "../../_rules/_lib/entryParts";
import { nearlySame } from "../../_rules/_lib/ruleCompare";
import { limitsFor } from "../../_rules/_lib/ruleLayout";
import type { Entry } from "../../_rules/_lib/ruleModel";
import { ActionButton } from "../../_shared/ActionButton";
import { Panel } from "../../_shared/Panel";
import { TextField } from "../../_shared/TextField";
import type { RulesPage } from "../_hooks/useRulesPage";
import { checks } from "../_lib/ruleWords";
import { CommentLinks } from "./CommentLinks";
import { EntryLinks } from "./EntryLinks";
import { OutcomeLine } from "./OutcomeLine";

/** Before a rule is deleted: what decides such a case then? */
export function DeleteQuestion({
  rule,
  comments,
  reason,
  page,
}: {
  rule: Entry;
  /** Yours on such cases. */
  comments: readonly Entry[];
  reason: string;
  page: RulesPage;
}) {
  const { rules, desk, open } = page;
  const { id, title, when, then, question, reach } = rule;
  const similar = nearlySame(`${title} ${when} ${then}`, rules.entries, id);
  const limits = limitsFor(question, rules.layout);
  return (
    <Panel heading="Delete this rule?" data-testid="overlord-rules-delete-form">
      <p className="max-w-prose">
        From the next run on it counts no more. You can restore it.
      </p>
      {similar.length > 0 && (
        <div className="max-w-prose space-y-1">
          <p>Rules with similar words:</p>
          <EntryLinks entries={similar} onOpen={open} />
        </div>
      )}
      <CommentLinks
        says="Your comments on such cases count as before:"
        comments={comments}
        view={page.comments}
      />
      {limits.length > 0 && (
        <div className="max-w-prose space-y-1">
          <p>These limits hold as before:</p>
          <ul className="list-disc space-y-0.5 pl-4">
            {limits.map(({ text }) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
        </div>
      )}
      <p className="max-w-prose">
        {reach === "tighter_only" &&
          `What ${holders(rule)} ${checks(rule)} stays as it is. `}
        Where no rule fits, the run decides by its own judgement.
      </p>
      <TextField
        label="Why do you delete it? (optional)"
        value={reason}
        disabled={desk.busy}
        onValue={(text) => desk.work(id, { doing: "delete", reason: text })}
      />
      <OutcomeLine id={id} page={page} />
      <div className="flex flex-wrap items-center gap-2">
        <ActionButton
          id="overlord-rules-delete-confirm"
          label="Delete rule"
          sending="Deleting…"
          does="Takes the rule out of force. It stays under “Deleted”, and you can restore it."
          effect="write"
          variant="destructive"
          disabled={desk.busy}
          onPress={() => desk.remove(rule, reason)}
        />
        <ActionButton
          id="overlord-rules-delete-cancel"
          label="Keep it"
          does="Closes this question and deletes nothing."
          effect="read"
          variant="ghost"
          disabled={desk.busy}
          onPress={() => desk.work(id, null)}
        />
      </div>
    </Panel>
  );
}
