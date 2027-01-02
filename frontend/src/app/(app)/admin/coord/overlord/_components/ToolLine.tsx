"use client";

import { NAVIGATION_ONLY_PROPS, RefreshButton } from "@/components/console";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ACTIVITY_WINDOWS } from "@/lib/api/operations/overlordActivity";
import type { ActivityPage } from "../_hooks/useActivityPage";
import { WINDOW_WORDS } from "../_lib/stateLine";
import { sinceWords } from "../_lib/words";

const SEARCH = "Search by name, words or id";

/** How far back, only what is new, and the search. */
export function ToolLine({ page }: { page: ActivityPage }) {
  const { tools, longest, lastVisit, now, phone, change } = page;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <div
        role="group"
        aria-label="How far back"
        className="flex items-center gap-0.5"
        data-testid="overlord-activity-window"
      >
        {ACTIVITY_WINDOWS.filter((hours) => hours <= longest).map((hours) => (
          <Button
            {...NAVIGATION_ONLY_PROPS}
            key={hours}
            size="sm"
            variant={tools.hours === hours ? "secondary" : "ghost"}
            className="px-2 text-xs"
            aria-pressed={tools.hours === hours}
            // What is new since the last visit has a window of its own.
            onClick={() => change({ hours, sinceVisit: false })}
          >
            {WINDOW_WORDS[hours]}
          </Button>
        ))}
      </div>
      {lastVisit !== null && (
        <Button
          {...NAVIGATION_ONLY_PROPS}
          size="sm"
          variant={tools.sinceVisit ? "secondary" : "outline"}
          className="px-2 text-xs"
          aria-pressed={tools.sinceVisit}
          title="Shows only what the overlord did after your last visit, and all that needs you."
          onClick={() => change({ sinceVisit: !tools.sinceVisit })}
          data-testid="overlord-activity-since"
        >
          New since {sinceWords(lastVisit, now)}
        </Button>
      )}
      <Input
        {...NAVIGATION_ONLY_PROPS}
        type="search"
        value={tools.query}
        onChange={(e) => change({ query: e.target.value })}
        placeholder={phone ? "Search" : SEARCH}
        aria-label={SEARCH}
        className="h-8 min-w-36 flex-1 basis-40 text-sm @2xl/overlord:max-w-sm"
        data-testid="overlord-activity-search"
      />
      <RefreshButton
        onRefresh={page.refresh}
        label="Read the records again"
        title="Reads what the overlord did up to now. The page also does this every minute."
        className="h-8"
      />
    </div>
  );
}
