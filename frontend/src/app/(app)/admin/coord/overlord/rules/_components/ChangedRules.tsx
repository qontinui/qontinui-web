"use client";

import { CoordAdminOnly } from "@/components/admin/coord/CoordAdminOnly";
import { NotRead } from "../../_components/NotRead";
import { ShowMore } from "../../_components/ShowMore";
import { useShowMore } from "../../_hooks/useShowMore";
import { ComparedParts } from "../../_rules/_components/EntryCompare";
import { EntryText } from "../../_rules/_components/EntryText";
import type { CreditedChange } from "../../_rules/_lib/changesSince";
import { changeWords, KIND_WORDS } from "../../_rules/_lib/changeWords";
import { comparedParts } from "../../_rules/_lib/entryParts";
import { questionText } from "../../_rules/_lib/ruleLayout";
import { RULES_DOCUMENT } from "../../_rules/_lib/ruleModel";
import { ActionButton } from "../../_shared/ActionButton";
import type { RulesPage } from "../_hooks/useRulesPage";
import { sinceWhen } from "../_lib/stateLine";
import { OutcomeLine } from "./OutcomeLine";
import { PutBack } from "./PutBack";
import { Restore } from "./Restore";

const FIRST = 3;

/** One rule that reads differently than at your last visit, and what you can do. */
function ChangedRule({
  change: { id, what, before, now: rule, until, onlyOnPage, ...credit },
  page,
}: {
  change: CreditedChange;
  page: RulesPage;
}) {
  const { now, rules, open } = page;
  const shown = rule ?? before;
  const both = what === "changed" && before && rule;
  return (
    <li className="space-y-2 border-t border-border pt-3 text-sm">
      <h3 className="max-w-prose font-medium break-words">{shown?.title}</h3>
      <p className="max-w-prose break-words text-muted-foreground">
        {changeWords(KIND_WORDS[what], credit, now)}
      </p>
      {both ? (
        <ComparedParts
          parts={comparedParts(
            RULES_DOCUMENT,
            before,
            rule,
            (slug) => questionText(slug, rules.layout),
            new Date(now)
            // The title stands above it already.
          ).filter(({ field, changed }) => changed || field !== "title")}
          beforeHeading="Before"
          nowHeading="Now"
        />
      ) : (
        shown && <EntryText document={RULES_DOCUMENT} entry={shown} />
      )}
      <OutcomeLine id={id} page={page} />
      {rule && (
        <div className="flex flex-wrap items-center gap-2">
          <ActionButton
            id={`overlord-rules-changed-open-${id}`}
            label="Open the rule"
            does="Shows the rule in its place, with everything you can do with it."
            effect="read"
            onPress={() => open(rule)}
          />
          {both && (
            <PutBack
              id={`overlord-rules-changed-put-back-${id}`}
              rule={rule}
              earlier={{ text: before, until, onlyOnPage }}
              page={page}
            />
          )}
          {rule.state === "deleted" && rule.editable && (
            <CoordAdminOnly>
              <Restore
                id={`overlord-rules-changed-restore-${id}`}
                entry={rule}
                page={page}
              />
            </CoordAdminOnly>
          )}
        </div>
      )}
    </li>
  );
}

/** What changed since your last visit: each rule whole, the old text beside it. */
export function ChangedRules({ page }: { page: RulesPage }) {
  const { now, since, changes } = page;
  const { shown, label, more } = useShowMore(changes.changes.length, FIRST);
  const heading =
    since === null
      ? "Changed since your last visit"
      : `Changed since ${sinceWhen(changes, since, now)}`;
  return (
    <section aria-labelledby="overlord-rules-changed" className="space-y-3">
      <h2 id="overlord-rules-changed" className="text-sm font-semibold">
        {heading}
      </h2>
      {since === null ? (
        <p className="text-sm text-muted-foreground">
          This is your first visit. From the next one on, what changed in
          between stands here.
        </p>
      ) : changes.state === "failed" ? (
        <NotRead
          id="overlord-rules-changes-again"
          what="What changed could not be read."
          why={changes.error}
          onAgain={changes.again}
        />
      ) : changes.state !== "ready" ? (
        <p role="status" className="text-sm text-muted-foreground">
          Looking for what changed…
        </p>
      ) : (
        changes.changes.length === 0 && (
          <p className="text-sm text-muted-foreground">No rule changed.</p>
        )
      )}
      <ul className="space-y-4">
        {changes.changes.slice(0, shown).map((change) => (
          <ChangedRule key={change.id} change={change} page={page} />
        ))}
      </ul>
      <ShowMore id="overlord-rules-more-changed" label={label} onMore={more} />
    </section>
  );
}
