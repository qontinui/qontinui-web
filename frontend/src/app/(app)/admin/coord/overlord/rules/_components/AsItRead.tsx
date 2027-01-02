"use client";

import { NotRead } from "../../_components/NotRead";
import { EntryCompare } from "../../_rules/_components/EntryCompare";
import { EntryText } from "../../_rules/_components/EntryText";
import { useEntryAtVersion } from "../../_rules/_hooks/useEntryHistory";
import { momentInWords } from "../../_rules/_lib/dates";
import { readsTheSame } from "../../_rules/_lib/ruleCompare";
import { questionText } from "../../_rules/_lib/ruleLayout";
import { RULES_DOCUMENT } from "../../_rules/_lib/ruleModel";
import type { Entry } from "../../_rules/_lib/ruleModel";
import type { RulesPage } from "../_hooks/useRulesPage";

/** How a rule read in the version that a decision followed. */
export function AsItRead({
  id,
  entry,
  version,
  page: { now, rules },
}: {
  id: string;
  /** How it reads now; null when it is not in the document any more. */
  entry: Entry | null;
  version: number;
  page: RulesPage;
}) {
  const then = useEntryAtVersion(RULES_DOCUMENT, id, version);
  if (then.state === "failed") {
    return (
      <NotRead
        id="overlord-rules-version-again"
        what="How it read then could not be read."
        why={then.error}
        onAgain={then.again}
      />
    );
  }
  if (then.state !== "ready" || then.writtenAt === null) {
    return (
      <p role="status" className="text-muted-foreground">
        Looking for how it read then…
      </p>
    );
  }
  const time = momentInWords(then.writtenAt, new Date(now));
  if (then.entry === null) return <p>On {time} it was not there.</p>;
  if (entry && readsTheSame(then.entry, entry)) {
    return <p>On {time} it already read like this.</p>;
  }
  return (
    <section className="space-y-1.5 border-b border-border pb-3">
      <h4 className="text-xs font-semibold">How it read on {time}</h4>
      {entry ? (
        <EntryCompare
          document={RULES_DOCUMENT}
          before={then.entry}
          now={entry}
          names={(slug) => questionText(slug, rules.layout)}
          beforeHeading={`On ${time}`}
          nowHeading="Now"
        />
      ) : (
        <>
          <p className="max-w-prose font-medium break-words">
            {then.entry.title}
          </p>
          <EntryText document={RULES_DOCUMENT} entry={then.entry} />
        </>
      )}
    </section>
  );
}
