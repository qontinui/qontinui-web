"use client";

import { holders } from "../../_rules/_lib/entryParts";
import type { Entry } from "../../_rules/_lib/ruleModel";
import { ActionButton } from "../../_shared/ActionButton";
import { Panel } from "../../_shared/Panel";
import { checks } from "../_lib/ruleWords";

/**
 * A program refuses some things whatever a text says. So before a new text goes
 * into a rule that one also checks: does it allow what is refused today?
 */
export function StricterQuestion({
  rule,
  busy,
  onStricter,
  onLooser,
  onBack,
}: {
  rule: Entry;
  busy: boolean;
  onStricter: () => Promise<void>;
  onLooser: () => unknown;
  onBack: () => unknown;
}) {
  return (
    <Panel heading="Does the new text allow something that is refused today?">
      <p className="max-w-prose">
        A text can only make this rule stricter, because {holders(rule)} also{" "}
        {checks(rule)} it. To allow more, the program has to change first.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <ActionButton
          id="overlord-rules-stricter"
          label="No, it refuses the same or more"
          does="Saves the new text."
          effect="write"
          variant="default"
          disabled={busy}
          onPress={onStricter}
        />
        <ActionButton
          id="overlord-rules-looser"
          label="Yes, it allows more"
          does="Keeps today's rule and goes on to ask for a change of the program."
          effect="read"
          disabled={busy}
          onPress={onLooser}
        />
        <ActionButton
          id="overlord-rules-stricter-back"
          label="Back"
          does="Goes back and saves nothing."
          effect="read"
          variant="ghost"
          disabled={busy}
          onPress={onBack}
        />
      </div>
    </Panel>
  );
}
