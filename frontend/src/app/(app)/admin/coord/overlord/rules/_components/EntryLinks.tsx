"use client";

import { NAVIGATION_ONLY_PROPS } from "@/components/console";
import type { Entry } from "../../_rules/_lib/ruleModel";

/** Titles of other rules that open them. What you write here stays. */
export function EntryLinks({
  entries,
  onOpen,
}: {
  entries: readonly Entry[];
  onOpen: (entry: Entry) => void;
}) {
  return (
    <ul className="list-disc space-y-0.5 pl-4">
      {entries.map((entry) => (
        <li key={entry.id}>
          <button
            {...NAVIGATION_ONLY_PROPS}
            type="button"
            onClick={() => onOpen(entry)}
            className="rounded-sm text-left align-top break-words underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {entry.title}
          </button>
        </li>
      ))}
    </ul>
  );
}
