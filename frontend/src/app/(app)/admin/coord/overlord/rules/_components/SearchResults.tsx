"use client";

import { counted } from "../../_lib/words";
import { ActionButton } from "../../_shared/ActionButton";
import type { Lists } from "../_lib/lists";
import { EntryList } from "./EntryList";
import type { RowTools } from "./EntryList";
import { HeadingRules } from "./HeadingRules";

/** Every rule that holds the words, in force, suggested or deleted. */
export function SearchResults({
  query,
  hits,
  found: { headings, suggested, deleted },
  tools,
  onClear,
}: {
  query: string;
  /** How many of them hold the words. */
  hits: number;
  /** Those, and what you have not saved yet. */
  found: Lists;
  tools: RowTools;
  onClear: () => void;
}) {
  const others = [
    { title: "Suggested", entries: suggested },
    { title: "Deleted", entries: deleted },
  ].filter(({ entries }) => entries.length > 0);
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <p role="status" className="min-w-0 break-words">
          {hits === 0
            ? "No rule holds"
            : counted(hits, "rule holds", "rules hold")}{" "}
          “{query}”.
        </p>
        <ActionButton
          id="overlord-rules-search-clear"
          label="Show all rules"
          does="Clears the search."
          effect="read"
          onPress={onClear}
        />
      </div>
      {headings.map((heading) => (
        <HeadingRules
          key={heading.key}
          heading={heading}
          titled
          tools={tools}
        />
      ))}
      {others.map(({ title, entries }) => (
        <section key={title} aria-label={title} className="space-y-1.5">
          <h2 className="text-base font-semibold">{title}</h2>
          <EntryList entries={entries} tools={tools} />
        </section>
      ))}
    </div>
  );
}
