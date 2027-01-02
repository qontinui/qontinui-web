"use client";

import { EntryText } from "../../_rules/_components/EntryText";
import { lastChangeWords } from "../../_rules/_lib/changeWords";
import { RULES_DOCUMENT } from "../../_rules/_lib/ruleModel";
import { wentIntoRule } from "../../_rules/_lib/suggestions";
import { EntryLinks } from "./EntryLinks";
import { IfChangeable } from "./IfChangeable";
import type { Opened } from "./OpenedEntry";
import { OutcomeLine } from "./OutcomeLine";
import { Restore } from "./Restore";

/** What no run follows any more: when, by whom and why, and the way back. */
export function OpenedDeleted({ entry, next, page }: Opened) {
  const into = page.rules.entries.filter(
    ({ id }) => wentIntoRule(entry) && id === entry.replaces
  );
  return (
    <>
      <p className="max-w-prose break-words">
        {lastChangeWords(entry, page.now)}
      </p>
      {into.length > 0 && <EntryLinks entries={into} onOpen={page.open} />}
      <EntryText document={RULES_DOCUMENT} entry={entry} />
      <IfChangeable entry={entry}>
        <div ref={next} tabIndex={-1} className="space-y-3 outline-none">
          <OutcomeLine id={entry.id} page={page} />
          <Restore id="overlord-rules-restore" entry={entry} page={page} />
        </div>
      </IfChangeable>
    </>
  );
}
