"use client";

import { ClipboardCheck } from "lucide-react";
import { useCitationScopeBackfillPolicy } from "../_hooks/useCitationScopeBackfillPolicy";
import {
  PolicyChoicePanel,
  type PolicyChoice,
} from "../settings/_components/PolicyChoicePanel";
import {
  CITATION_SCOPE_BACKFILL_WRITE_DEFAULT_LEVEL,
  type CitationScopeBackfillWriteLevel,
} from "../types";

/**
 * What coord does with the level, which the words below must match
 * (`citation_scope_backfill.rs`): the level is read on every request; the
 * write only fills EMPTY records and is never undone by the level; at every
 * level an agent may still read the plan of what would change; the operator's
 * own run is not limited by it.
 */
const CHOICES: readonly PolicyChoice<CitationScopeBackfillWriteLevel>[] = [
  {
    level: "off",
    label: "Off",
    effect:
      "Nothing is written. Agents that ask to fill in records are refused; they can still read which ones are missing.",
  },
  {
    level: "dry_run",
    label: "Preview only",
    effect:
      "Nothing is written. Agents that ask get a report of which records and plans would change.",
  },
  {
    level: "live",
    label: "On",
    effect:
      "Agents fill in the records. That can take away a plan's shipped status; agents may then work on it again, which uses quota.",
    confirm: {
      title: "Let agents fill in missing delivery records?",
      points: [
        "Filling in a record can take away a plan's shipped status. Agents may then work on that plan again, which uses quota.",
        "How many plans would change is not known here. With Preview only, an agent can report it first.",
        "Switching back stops further writing. Records already filled in stay, and so does their effect on plans.",
      ],
      action: "Let agents write",
    },
  },
];

/**
 * The `citation_scope_backfill_write` setting: whether an AGENT may fill in
 * which part of a plan a linked pull request delivered. It is a cost decision
 * the operator makes once (plan
 * `2026-09-23-delivery-scope-backfill-write-is-operator-only-so-a-mechanical-reconcile-needs-a-human`).
 */
export function CitationBackfillPolicyPanel({
  projectId,
}: {
  /** The project named above this card. Every read and write is sent in it. */
  projectId: string | null;
}) {
  const dial = useCitationScopeBackfillPolicy({
    resolvePin: () => (projectId ? { tenant: projectId } : undefined),
  });
  return (
    <PolicyChoicePanel
      testId="citation-backfill"
      icon={ClipboardCheck}
      title="Agents fill in missing delivery records"
      purpose="Some pull requests are linked to a plan without saying which part of it they delivered. This limits agents only, not you."
      choices={CHOICES}
      defaultLevel={CITATION_SCOPE_BACKFILL_WRITE_DEFAULT_LEVEL}
      afterChange="A change counts from the next request. Switching back never removes records already filled in."
      dial={dial}
    />
  );
}
