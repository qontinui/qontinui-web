"use client";

import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import type { NewProjectPoliciesChoice } from "./useNewProjectPolicies";

/**
 * "Start with these policies", in the New project dialog. Shown only to
 * someone coord says may have them, so everyone else's dialog stays as it was.
 */
export function NewProjectPoliciesField({
  choice,
  disabled,
}: {
  choice: NewProjectPoliciesChoice;
  disabled: boolean;
}) {
  if (choice.loading || choice.unread) {
    return (
      <p
        className="text-xs text-muted-foreground"
        role="status"
        data-testid="coord-project-create-policies-note"
      >
        {choice.loading
          ? "Checking which policies this project can start with…"
          : "It could not be checked whether this project can start with your current policies. Created now, it starts with the published edition; you can copy yours later in Prompt documents."}
      </p>
    );
  }
  if (!choice.offered) return null;
  return (
    <div
      className="space-y-2 rounded-md border border-border px-3 py-2.5"
      data-testid="coord-project-create-policies"
    >
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor="coord-project-policies">
          Start with the policies of {choice.sourceName}
        </Label>
        <Switch
          id="coord-project-policies"
          checked={choice.current}
          onCheckedChange={choice.setCurrent}
          disabled={disabled}
          aria-describedby="coord-project-policies-help"
          data-testid="coord-project-create-policies-switch"
          data-ui-bridge-id="coord.project-create.policies"
        />
      </div>
      <p
        id="coord-project-policies-help"
        className="text-xs text-muted-foreground"
      >
        {choice.current
          ? `Its ${choice.count} current policies are copied and kept up to date; a change an agent made can wait for your approval. Everyone you add to this project can read them.`
          : "The project starts with the published edition, which can be older."}
      </p>
      {choice.differsFromDefault ? (
        <div className="flex items-center gap-2">
          <Checkbox
            id="coord-project-policies-remember"
            checked={choice.remember}
            onCheckedChange={(v) => choice.setRemember(v === true)}
            disabled={disabled}
            data-testid="coord-project-create-policies-remember"
          />
          <Label
            htmlFor="coord-project-policies-remember"
            className="text-xs font-normal"
          >
            Remember this for my new projects
          </Label>
        </div>
      ) : null}
    </div>
  );
}
