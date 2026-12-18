"use client";

/**
 * The full intervention ledger, one page of chains at a time, newest
 * observation first. Filters (class, mode, verb, unlabelled only) apply to
 * each chain's NEWEST row, as coord applies them. The active tab's count is
 * coord's `total_matching` for the current filters, marked (`countNote`) when
 * a refresh failed and it is the last good read's; every other tab's is
 * unknown (`–`), because this page never read it.
 */

import { Button } from "@/components/ui/button";
import { FilterTabs, RecordList, type FilterTab } from "@/components/console";
import type {
  OverlordInterventionEntry,
  OverlordLabelBody,
} from "@/lib/api/operations/overlordInterventions";
import {
  INTERVENTION_MODES,
  INTERVENTION_VERBS,
  LEDGER_PAGE_LIMIT,
  STOP_CLASSES,
  type ClassFilter,
  type LedgerFilters,
  type ModeFilter,
  type VerbFilter,
  type WriteOutcome,
} from "../_lib/overlordLedger";
import type { LedgerPageRead } from "../_hooks/useLedgerReads";
import { LedgerRow } from "./LedgerRow";
import { WriteOutcomeNotice } from "./WriteOutcomeNotice";

/** The active tab's note when its count is the last good read's. */
export const STALE_COUNT_NOTE = "last good read: the latest refresh failed";

function tabs<Id extends string>(
  ids: readonly Id[],
  active: Id,
  count: number | null,
  stale: boolean,
  label: (id: Id) => string
): FilterTab<Id>[] {
  return ids.map((id) => ({
    id,
    label: label(id),
    count: id === active ? count : null,
    countNote: id === active && stale ? STALE_COUNT_NOTE : null,
    title:
      id !== active
        ? "not read: select the tab to count it"
        : stale
          ? "chains matching every filter now set, at the last good read: the latest refresh failed"
          : "chains matching every filter now set",
  }));
}

/**
 * The empty slot's sentence. After a failed refresh the empty answer is the
 * last good read's, and it says so (style guide R6): the filters may match
 * chains now.
 */
function emptyWords(offset: number, stale: boolean): string {
  if (stale) {
    return offset > 0
      ? "No chain was on this page at the last good read; the latest refresh failed."
      : "No chain matched these filters at the last good read; the latest refresh failed.";
  }
  return offset > 0
    ? "No chain on this page; go back a page."
    : "No chain matches these filters.";
}

export function LedgerSection({
  read,
  filters,
  onFiltersChange,
  offset,
  onOffsetChange,
  busy,
  outcome,
  onLabel,
}: {
  read: LedgerPageRead;
  filters: LedgerFilters;
  onFiltersChange: (next: LedgerFilters) => void;
  offset: number;
  onOffsetChange: (next: number) => void;
  busy: boolean;
  outcome: WriteOutcome | undefined;
  onLabel: (entry: OverlordInterventionEntry, body: OverlordLabelBody) => void;
}) {
  const page = read.page;
  const total = page?.total_matching ?? null;
  const unknown = read.failed && !read.loaded;
  // A failed refresh keeps the last good page, so its total is that page's.
  const stale = read.failed && read.loaded;
  const shown = page?.interventions.length ?? 0;
  const set = (patch: Partial<LedgerFilters>) =>
    onFiltersChange({ ...filters, ...patch });

  return (
    <section className="space-y-2" data-testid="overlord-ledger-list">
      <h2 className="m-0 text-xs font-medium uppercase tracking-wide text-muted-foreground">
        Intervention ledger
      </h2>
      <FilterTabs<ClassFilter>
        tabs={tabs<ClassFilter>(
          ["all", ...STOP_CLASSES],
          filters.stopClass,
          total,
          stale,
          (id) => (id === "all" ? "All classes" : id)
        )}
        active={filters.stopClass}
        onChange={(stopClass) => set({ stopClass })}
        testIdPrefix="overlord-ledger-filter-class"
      />
      <div className="flex flex-wrap items-end gap-3">
        <FilterTabs<ModeFilter>
          tabs={tabs<ModeFilter>(
            ["all", ...INTERVENTION_MODES],
            filters.mode,
            total,
            stale,
            (id) => (id === "all" ? "Live and shadow" : id)
          )}
          active={filters.mode}
          onChange={(mode) => set({ mode })}
          testIdPrefix="overlord-ledger-filter-mode"
        />
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          Verb
          <select
            className="h-8 rounded-md border border-input bg-background px-2 text-sm text-foreground"
            value={filters.verb}
            onChange={(e) => set({ verb: e.target.value as VerbFilter })}
            data-testid="overlord-ledger-verb"
          >
            <option value="all">All verbs</option>
            {INTERVENTION_VERBS.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <Button
          size="sm"
          variant={filters.unlabelledOnly ? "secondary" : "ghost"}
          aria-pressed={filters.unlabelledOnly}
          onClick={() => set({ unlabelledOnly: !filters.unlabelledOnly })}
          data-testid="overlord-ledger-unlabelled"
        >
          Unlabelled only
        </Button>
      </div>
      <WriteOutcomeNotice
        outcome={outcome}
        data-testid="overlord-ledger-outcome"
      />
      {read.failed && read.loaded && (
        <p
          className="m-0 text-xs text-muted-foreground"
          data-testid="overlord-ledger-stale"
        >
          The latest refresh failed ({read.failure}); these rows are the last
          good read for these filters.
        </p>
      )}
      <RecordList
        items={page?.interventions ?? []}
        itemKey={(e) => e.intervention_id}
        loaded={read.loaded || read.failed}
        skeletonRows={3}
        renderRow={(e, ctx) => (
          <LedgerRow
            entry={e}
            expanded={ctx.expanded}
            onToggle={ctx.onToggle}
            busy={busy}
            onLabel={onLabel}
          />
        )}
        empty={
          unknown ? (
            <p
              className="m-0 text-sm italic text-muted-foreground"
              data-testid="overlord-ledger-unknown"
            >
              UNKNOWN — {read.failure ?? "the ledger could not be read"}. This
              is not an empty ledger.
            </p>
          ) : (
            <p
              className="m-0 text-sm italic text-muted-foreground"
              data-testid="overlord-ledger-empty"
              data-stale={read.failed ? "true" : undefined}
            >
              {emptyWords(offset, read.failed)}
            </p>
          )
        }
      />
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <Button
          size="sm"
          variant="ghost"
          disabled={offset === 0}
          onClick={() =>
            onOffsetChange(Math.max(0, offset - LEDGER_PAGE_LIMIT))
          }
          data-testid="overlord-ledger-prev"
        >
          Previous
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={!page?.truncated}
          onClick={() => onOffsetChange(offset + LEDGER_PAGE_LIMIT)}
          data-testid="overlord-ledger-next"
        >
          Next
        </Button>
        <span data-testid="overlord-ledger-range">
          {page === null
            ? "–"
            : shown === 0
              ? `none of ${total ?? "–"}`
              : `${offset + 1}–${offset + shown} of ${total ?? "–"}`}
        </span>
      </div>
    </section>
  );
}
