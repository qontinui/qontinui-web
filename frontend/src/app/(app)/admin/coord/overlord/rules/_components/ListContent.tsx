"use client";

import type { NoRuleCase } from "@/lib/api/operations/overlordActivity";
import {
  CHANGED,
  DELETED,
  headingsIn,
  NO_RULE,
  SUGGESTED,
  type Lists,
} from "../_lib/lists";
import { CasesWithoutRule } from "./CasesWithoutRule";
import { ChangedRules } from "./ChangedRules";
import { EntryList } from "./EntryList";
import type { RowTools } from "./EntryList";
import { HeadingRules } from "./HeadingRules";

const EMPTY = "text-sm text-muted-foreground";

/** What stands in one of the lists. */
export function ListContent({
  list,
  lists,
  cases,
  goesOn,
  tools,
}: {
  list: string;
  lists: Lists;
  cases: readonly NoRuleCase[];
  /** The headings after this one follow in the same list. */
  goesOn: boolean;
  tools: RowTools;
}) {
  const { suggested, deleted } = lists;
  if (list === CHANGED) return <ChangedRules page={tools.page} />;
  if (list === NO_RULE) {
    return <CasesWithoutRule cases={cases} page={tools.page} />;
  }
  if (list === SUGGESTED) {
    return suggested.length > 0 ? (
      <div className="space-y-1.5">
        <p className={EMPTY}>
          No run follows a suggestion until you say yes to it.
        </p>
        <EntryList entries={suggested} tools={tools} />
      </div>
    ) : (
      <p className={EMPTY}>Nothing is suggested at the moment.</p>
    );
  }
  if (list === DELETED) {
    return deleted.length > 0 ? (
      <EntryList entries={deleted} tools={tools} />
    ) : (
      <p className={EMPTY}>No rule was deleted.</p>
    );
  }
  return (
    <div className="space-y-6">
      {headingsIn(lists, list, goesOn).map((heading) => (
        <HeadingRules
          key={heading.key}
          heading={heading}
          titled={goesOn}
          tools={tools}
        />
      ))}
    </div>
  );
}
