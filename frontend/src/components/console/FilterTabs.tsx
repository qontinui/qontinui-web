"use client";

/**
 * FilterTabs — the tab strip with live counts, plus the filter input.
 *
 * **Enforces R6 — "Filter tabs carry live counts."**
 * See `frontend/docs/console-ui-style-guide.md` §2 R6 and §3.2.
 *
 * Generalised out of `MergePipeline.tsx`'s filter-tab block by plan
 * `2026-08-16-coord-console-ui-unification-pipeline-style.md` Phase 1.
 *
 * **The load-bearing clause is the dash.** A count that has NOT BEEN FETCHED
 * renders `–`, never `0`:
 *
 * > "before that a count would be a lie" — `MergePipeline.tsx`, on the merged
 * > tab, whose rows are only fetched while that tab is open.
 *
 * A `0` says *we looked and there is nothing*. A tab whose data has not been
 * requested has not looked, and painting that as `0` is the
 * `silent-empty-is-unknown` mistake with a number attached — an operator reads
 * "nothing landed today" off a count that means "nobody asked". The rule lives
 * HERE, in the primitive, rather than in each page's JSX, precisely because it
 * is the clause a page author will not think to reproduce:
 *
 *   `count == null` → `–`   (unknown: not fetched, or the source could not answer)
 *   `count === 0`   → `0`   (known: we looked, there is nothing)
 *
 * so a caller expresses "unknown" by passing `null`/`undefined`, which is what
 * an unfetched value already is.
 *
 * **A count that is not CURRENT says so** (`countNote`): a number kept from
 * the last good read across a failed one is still real, but it is not this
 * poll's, and a bare number cannot tell the two apart. With a note, a number
 * carries a visible `*`; the note is the COUNT's hover title, and it is part
 * of the tab's accessible name as screen-reader text — said once. (A title on
 * the tab itself would be announced again as its description.) A dash with a
 * note says WHY it is a dash the same way.
 *
 * **The selected tab is announced** (`aria-pressed`), not only coloured. The
 * strip is a row of toggle buttons rather than an ARIA `tablist`: it filters a
 * list, and has no tab panels to name.
 *
 * **Navigation-only by construction.** A filter tab narrows a VIEW (§3.3: a
 * control that changes a write target is deliberately a different control),
 * so the tabs and the query input carry `NAVIGATION_ONLY_PROPS` and stay live
 * in presentation mode (plan `2026-10-23-console-presentation-spaces` D3.2).
 */

import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { NAVIGATION_ONLY_PROPS } from "./navigationOnly";

export interface FilterTab<Id extends string> {
  id: Id;
  label: ReactNode;
  /**
   * The tab's live count. `null`/`undefined` means NOT FETCHED / UNKNOWN and
   * renders `–`. Pass `0` only when you actually looked.
   *
   * A STRING is a count that is not a plain number and says so in its own
   * text — `"≥1000"` for a read that stopped at its ceiling, so the tab claims
   * a lower bound rather than an exact total (`StatCluster`'s `value` takes a
   * string for the same reason, and a page spells one floor the same way in
   * both). It renders verbatim; `–` stays the only spelling of unknown.
   */
  count?: number | string | null;
  /** The view counts nothing, like an overview: neither a number nor `–`. */
  uncounted?: boolean;
  /**
   * The sentence the count slot has no room for, as the tab's `title` — e.g.
   * a floor of zero, which the slot shows as a bare `0` and whose title says
   * it counts only the rows read.
   */
  title?: string;
  /**
   * Why the count is not a CURRENT number — kept from the last good read, a
   * read that failed, an answer that did not take it — or `null`/absent for a
   * current one. Rendered as a `*` beside a number, as the count's hover
   * title, and once in the tab's accessible name.
   */
  countNote?: string | null;
  /**
   * The count is a FLOOR, not a total: it was read from a bounded page and
   * more rows exist beyond it. Rendered as `N+`.
   */
  countIsFloor?: boolean;
  /**
   * Render the count in the attention hue. Reserve it for a count of rows that
   * genuinely need a human (R3) — a red number nobody must act on is the same
   * bug as a red badge nobody must act on.
   */
  attention?: boolean;
  /** Overrides `${testIdPrefix}-${id}`. */
  testId?: string;
}

export interface FilterTabsProps<Id extends string> {
  tabs: ReadonlyArray<FilterTab<Id>>;
  active: Id;
  onChange: (id: Id) => void;
  /** `${testIdPrefix}-${tab.id}` for each tab, when a tab has no own testId. */
  testIdPrefix?: string;
  /** Right-aligned filter input. Rendered only when `onQueryChange` is given. */
  query?: string;
  onQueryChange?: (query: string) => void;
  queryPlaceholder?: string;
  queryTestId?: string;
  className?: string;
}

/** R6's unfetched-count rule, in one place; a floor reads `N+`. */
export function countText(
  count: number | string | null | undefined,
  isFloor?: boolean
): string {
  if (count == null) return "–";
  return `${count}${isFloor ? "+" : ""}`;
}

export function FilterTabs<Id extends string>({
  tabs,
  active,
  onChange,
  testIdPrefix,
  query,
  onQueryChange,
  queryPlaceholder,
  queryTestId,
  className,
}: FilterTabsProps<Id>) {
  return (
    <div className={className ?? "flex items-center gap-1.5 flex-wrap"}>
      {tabs.map((tab) => (
        <Button
          // Before the spread: a key after one makes the compiler pass the
          // children as a plain array, and React then warns they have no keys.
          key={tab.id}
          {...NAVIGATION_ONLY_PROPS}
          size="sm"
          variant={active === tab.id ? "secondary" : "ghost"}
          aria-pressed={active === tab.id}
          onClick={() => onChange(tab.id)}
          data-count-note={tab.countNote ? "" : undefined}
          title={tab.title}
          data-testid={
            tab.testId ??
            (testIdPrefix ? `${testIdPrefix}-${tab.id}` : undefined)
          }
        >
          {tab.label}
          {!tab.uncounted && (
            <span
              className={`font-mono text-[11px] ${
                tab.attention ? "text-red-300" : "text-muted-foreground"
              }`}
              title={tab.countNote ?? undefined}
            >
              {countText(tab.count, tab.countIsFloor)}
              {tab.countNote && tab.count != null ? (
                <span aria-hidden="true">*</span>
              ) : null}
            </span>
          )}
          {tab.countNote ? (
            <span className="sr-only"> ({tab.countNote})</span>
          ) : null}
        </Button>
      ))}
      {onQueryChange && (
        <input
          {...NAVIGATION_ONLY_PROPS}
          value={query ?? ""}
          onChange={(e) => onQueryChange(e.target.value)}
          placeholder={queryPlaceholder}
          className="ml-auto w-56 rounded-md border border-border bg-card px-2.5 py-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
          data-testid={queryTestId}
        />
      )}
    </div>
  );
}
