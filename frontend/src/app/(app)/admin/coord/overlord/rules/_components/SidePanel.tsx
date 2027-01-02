"use client";

import type { Entry } from "../../_rules/_lib/ruleModel";
import type { RulesPage } from "../_hooks/useRulesPage";
import { AddRule } from "./AddRule";
import { OpenedEntry } from "./OpenedEntry";

/** What you opened, beside the list, on a screen that has room for both. */
export function SidePanel({
  entry,
  page,
}: {
  /** Null while you write a new rule. */
  entry: Entry | null;
  page: RulesPage;
}) {
  return (
    // A container of its own: two texts stand side by side only when they fit here.
    <aside
      aria-label={entry ? "The opened rule" : "The new rule"}
      className="@container/overlord sticky top-4 max-h-[calc(100dvh-8rem)] overflow-y-auto"
    >
      {entry ? (
        <>
          <h2 className="rounded-t-md border border-border bg-accent/60 px-4 py-2 text-sm font-semibold break-words">
            {entry.title}
          </h2>
          <OpenedEntry
            key={`${entry.id} ${entry.state}`}
            entry={entry}
            page={page}
          />
        </>
      ) : (
        <AddRule page={page} />
      )}
    </aside>
  );
}
