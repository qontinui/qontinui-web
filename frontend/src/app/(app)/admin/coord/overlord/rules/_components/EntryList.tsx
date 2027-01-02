"use client";

import { foundIn } from "../../_rules/_lib/entrySearch";
import { RULES_DOCUMENT } from "../../_rules/_lib/ruleModel";
import type { Entry } from "../../_rules/_lib/ruleModel";
import type { RulesPage } from "../_hooks/useRulesPage";
import { listOf } from "../_lib/lists";
import { markOf } from "../_lib/ruleWords";
import { EntryRow } from "./EntryRow";
import { OpenedEntry } from "./OpenedEntry";

/** What the rows of every list need to know. */
export interface RowTools {
  page: RulesPage;
  /** The entry that is open. */
  open: string | null;
  /** The opened entry stands beside the list instead of in it. */
  beside: boolean;
  /** The list that stays open; null: the one where the entry stands. */
  list: string | null;
}

/** The one thing to know about an entry beside its title. */
function rowMark(entry: Entry, page: RulesPage): string {
  const { now, rules, use, notRead, overruled, query, desk } = page;
  const { id } = entry;
  if (desk.unsaved.includes(id) && desk.asking !== id) return "not saved yet";
  return (
    foundIn(RULES_DOCUMENT, entry, query, new Date(now)) ??
    markOf(entry, {
      entries: rules.entries,
      activity: use.activity,
      overruled: overruled.some(({ rule }) => rule === id),
      notRead: notRead.ids.has(id),
      now,
    })
  );
}

export function EntryList({
  entries,
  tools: { page, open, beside, list },
}: {
  entries: readonly Entry[];
  tools: RowTools;
}) {
  const { rules, waiting, go } = page;
  return (
    <ul className="space-y-1">
      {entries.map((entry) => {
        const isOpen = entry.id === open;
        return (
          <EntryRow
            key={entry.id}
            entry={entry}
            mark={rowMark(entry, page)}
            attention={waiting.includes(entry) ? "author" : "none"}
            open={isOpen}
            onToggle={() =>
              go({
                heading: list ?? listOf(entry, rules.layout),
                rule: isOpen && !beside ? null : entry.id,
              })
            }
          >
            {isOpen && !beside && (
              <OpenedEntry key={entry.state} entry={entry} page={page} />
            )}
          </EntryRow>
        );
      })}
    </ul>
  );
}
