"use client";

/**
 * PageTabs: the tabs that say what a page shows. From `sm` on they are one
 * strip (`FilterTabs`). On a phone that strip takes two or three lines, so
 * there they are one select with the same names and counts. What is noted about
 * the chosen count stands under the select, because a phone has no hover.
 */

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { countText, FilterTabs, type FilterTab } from "./FilterTabs";
import { NAVIGATION_ONLY_PROPS } from "./navigationOnly";

const numberIn = (tab: FilterTab<string>): string =>
  `${countText(tab.count, tab.countIsFloor)}${tab.countNote && tab.count != null ? "*" : ""}`;

export function PageTabs<Id extends string>({
  tabs,
  active,
  onChange,
  label,
  testIdPrefix,
}: {
  tabs: ReadonlyArray<FilterTab<Id>>;
  active: Id;
  onChange: (id: Id) => void;
  /** The accessible name of the select, such as "Which plans". */
  label: string;
  /** `${testIdPrefix}-${tab.id}` in the strip, `${testIdPrefix}-select`. */
  testIdPrefix: string;
}) {
  const chosen = tabs.find((tab) => tab.id === active);
  return (
    <div>
      <FilterTabs
        tabs={tabs}
        active={active}
        onChange={onChange}
        testIdPrefix={testIdPrefix}
        className="hidden flex-wrap items-center gap-1.5 sm:flex"
      />
      <div className="sm:hidden">
        <Select
          value={active}
          onValueChange={(id) => {
            const tab = tabs.find((t) => t.id === id);
            if (tab) onChange(tab.id);
          }}
        >
          <SelectTrigger
            {...NAVIGATION_ONLY_PROPS}
            className="w-full"
            aria-label={label}
            data-testid={`${testIdPrefix}-select`}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {tabs.map((tab) => (
              <SelectItem key={tab.id} value={tab.id}>
                {tab.label}
                {!tab.uncounted && ` (${numberIn(tab)})`}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {chosen?.countNote && chosen.count != null && (
          <p className="mt-1 text-xs text-muted-foreground">
            * {chosen.countNote}
          </p>
        )}
      </div>
    </div>
  );
}
