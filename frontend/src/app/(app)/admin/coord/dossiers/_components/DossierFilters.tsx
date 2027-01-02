"use client";

/**
 * What the list shows: the tabs, then one line with search, how far back, the
 * order, and the rarer filters behind a press.
 */

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Search, SlidersHorizontal, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  FilterChips,
  FilterTabs,
  NAVIGATION_ONLY_PROPS,
} from "@/components/console";
import type { DossierSort } from "@/lib/api/operations/coordDossiers";
import {
  DOSSIER_TABS,
  dossierTab,
  readinessOptions,
  tabCount,
  type DossierTabId,
} from "../_lib/dossierStatus";
import {
  READY,
  type DossierView,
  type SeenWindow,
} from "../_lib/dossierDeepLink";

/** The rarer filters. They are typed values, kept out of the address. */
export interface ExtraFilters {
  recurrenceMin: string;
  recurrenceMax: string;
  lastSeenSince: string;
  lastSeenUntil: string;
  firstSeenSince: string;
  firstSeenUntil: string;
  updatedSince: string;
  updatedUntil: string;
}

export const NO_EXTRA: ExtraFilters = {
  recurrenceMin: "",
  recurrenceMax: "",
  lastSeenSince: "",
  lastSeenUntil: "",
  firstSeenSince: "",
  firstSeenUntil: "",
  updatedSince: "",
  updatedUntil: "",
};

/** A non-negative whole number from an input, or `null` for blank or junk. */
export function intOrNull(raw: string): number | null {
  const t = raw.trim();
  return /^[0-9]{1,9}$/.test(t) ? Number(t) : null;
}

/** The filters that reach coord: a count that is not a number does not. */
export function appliedExtra(extra: ExtraFilters): number {
  return (Object.keys(extra) as (keyof ExtraFilters)[]).filter((key) =>
    key === "recurrenceMin" || key === "recurrenceMax"
      ? intOrNull(extra[key]) !== null
      : extra[key].trim() !== ""
  ).length;
}

const SORT_CHOICES: readonly {
  sort: DossierSort;
  order: "asc" | "desc";
  label: string;
}[] = [
  { sort: "recurrence_count", order: "desc", label: "Counted most" },
  { sort: "recurrence_count", order: "asc", label: "Counted least" },
  { sort: "last_seen", order: "desc", label: "Seen most recently" },
  { sort: "last_seen", order: "asc", label: "Seen longest ago" },
  { sort: "first_seen", order: "desc", label: "Newest problem" },
  { sort: "first_seen", order: "asc", label: "Oldest problem" },
  { sort: "updated", order: "desc", label: "Record changed last" },
  { sort: "updated", order: "asc", label: "Record unchanged longest" },
  { sort: "slug", order: "asc", label: "Name, A to Z" },
  { sort: "slug", order: "desc", label: "Name, Z to A" },
];

/** The order in force: the view's own, else the tab's. */
export function sortOf(view: DossierView): {
  sort: DossierSort;
  order: "asc" | "desc";
} {
  const sort = view.sort ?? dossierTab(view.tab).sort;
  return { sort, order: view.order ?? (sort === "slug" ? "asc" : "desc") };
}

type Counts = Record<string, number> | null;

const DEBOUNCE_MS = 300;

function SearchBox({
  applied,
  onSearch,
}: {
  applied: string;
  onSearch: (q: string) => void;
}) {
  const [typed, setTyped] = useState(applied);
  const last = useRef(applied);
  const input = useRef<HTMLInputElement>(null);
  // The address changed without this box (back button, "clear"): follow it,
  // unless there is an edit in the box that was not applied yet.
  useEffect(() => {
    const before = last.current;
    last.current = applied;
    if (applied !== before)
      setTyped((now) => (now.trim() === before ? applied : now));
  }, [applied]);
  useEffect(() => {
    const next = typed.trim();
    if (next === applied) return;
    const timer = setTimeout(() => onSearch(next), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [typed, applied, onSearch]);

  return (
    <div className="relative min-w-[180px] flex-1 basis-full sm:basis-0">
      <Search
        className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
        aria-hidden
      />
      <Input
        {...NAVIGATION_ONLY_PROPS}
        ref={input}
        className="h-8 pl-8 pr-8"
        placeholder="Search the name or what is wrong"
        aria-label="Search recurring problems"
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        data-testid="coord-dossiers-q"
      />
      {typed !== "" && (
        <Button
          {...NAVIGATION_ONLY_PROPS}
          type="button"
          variant="ghost"
          size="sm"
          className="absolute right-0.5 top-1/2 h-7 -translate-y-1/2 px-2"
          onClick={() => {
            setTyped("");
            onSearch("");
            // This button goes away: the focus goes to the box.
            input.current?.focus();
          }}
          aria-label="Clear search"
        >
          <X className="size-3.5" aria-hidden />
        </Button>
      )}
    </div>
  );
}

function Range({
  label,
  invalid = false,
  children,
}: {
  label: string;
  invalid?: boolean;
  children: ReactNode;
}) {
  return (
    <fieldset className="min-w-0 space-y-1">
      <legend className="text-xs text-muted-foreground">{label}</legend>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {children}
      </div>
      {invalid && (
        <p className="text-xs text-destructive">
          Not a whole number, so it is not applied.
        </p>
      )}
    </fieldset>
  );
}

export function DossierFilters({
  view,
  onView,
  extra,
  onExtra,
  counts,
  readiness,
  refresh,
}: {
  view: DossierView;
  onView: (change: Partial<DossierView>) => void;
  extra: ExtraFilters;
  onExtra: (next: ExtraFilters) => void;
  /** Problems per state under the filters in force; null = not counted. */
  counts: Counts;
  /** Problems per readiness word under the filters in force. */
  readiness: Counts;
  refresh: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  const tabs = DOSSIER_TABS.map((t) => ({
    id: t.id,
    label: t.label,
    title: t.title,
    count: tabCount(counts, t),
    // Nothing was ever dropped, on most days: the tab appears when it has any.
  })).filter((t) => t.id !== "dropped" || t.count || view.tab === "dropped");
  const onTab = (tab: DossierTabId) => onView({ tab, sort: null, order: null });

  const { sort, order } = sortOf(view);
  const readyOnly = view.readiness.length === 1 && view.readiness[0] === READY;
  const readyCount = readiness === null ? null : (readiness[READY] ?? 0);
  const stages = readinessOptions(readiness, view.readiness);
  const stageSelected = stages
    .filter((o) => o.values.some((v) => view.readiness.includes(v)))
    .map((o) => o.label);
  const extraCount =
    appliedExtra(extra) +
    (view.readiness.length > 0 && !(readyOnly && view.tab === "none") ? 1 : 0);

  const set = (key: keyof ExtraFilters) => (value: string) => {
    onExtra({ ...extra, [key]: value });
    // A date of its own replaces the "last 14 days".
    if (key === "lastSeenSince" || key === "lastSeenUntil")
      onView({ seen: "all" });
  };
  const date = (key: keyof ExtraFilters, name: string, testId: string) => (
    <Input
      {...NAVIGATION_ONLY_PROPS}
      type="date"
      className="h-8 w-[150px] text-xs"
      value={extra[key]}
      onChange={(e) => set(key)(e.target.value)}
      aria-label={name}
      data-testid={testId}
    />
  );
  const number = (key: keyof ExtraFilters, name: string, testId: string) => (
    <Input
      {...NAVIGATION_ONLY_PROPS}
      inputMode="numeric"
      className="h-8 w-[80px] text-xs"
      value={extra[key]}
      onChange={(e) => set(key)(e.target.value)}
      aria-label={name}
      aria-invalid={extra[key].trim() !== "" && intOrNull(extra[key]) === null}
      data-testid={testId}
    />
  );
  const badNumber = [extra.recurrenceMin, extra.recurrenceMax].some(
    (v) => v.trim() !== "" && intOrNull(v) === null
  );

  return (
    <div className="space-y-2">
      <FilterTabs
        tabs={tabs}
        active={view.tab}
        onChange={onTab}
        testIdPrefix="coord-dossiers-tab"
        className="hidden flex-wrap items-center gap-1.5 sm:flex"
      />
      <div className="sm:hidden">
        <Select
          value={view.tab}
          onValueChange={(v) => onTab(v as DossierTabId)}
        >
          <SelectTrigger
            {...NAVIGATION_ONLY_PROPS}
            className="w-full"
            aria-label="Which problems"
            data-testid="coord-dossiers-tab-select"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {tabs.map((t) => (
              <SelectItem key={t.id} value={t.id}>
                {t.label} ({t.count ?? "–"})
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <SearchBox applied={view.q} onSearch={(q) => onView({ q })} />
        <Select
          value={view.seen}
          onValueChange={(v) => {
            onExtra({ ...extra, lastSeenSince: "", lastSeenUntil: "" });
            onView({ seen: v as SeenWindow });
          }}
        >
          <SelectTrigger
            {...NAVIGATION_ONLY_PROPS}
            size="sm"
            className="w-auto text-xs"
            aria-label="Last seen"
            data-testid="coord-dossiers-seen"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="14">Seen in 14 days</SelectItem>
            <SelectItem value="60">Seen in 60 days</SelectItem>
            <SelectItem value="all">
              {extra.lastSeenSince || extra.lastSeenUntil
                ? "Dates below"
                : "All dates"}
            </SelectItem>
          </SelectContent>
        </Select>
        <Select
          value={`${sort}:${order}`}
          onValueChange={(v) => {
            const pick = SORT_CHOICES.find((c) => `${c.sort}:${c.order}` === v);
            if (pick) onView({ sort: pick.sort, order: pick.order });
          }}
        >
          <SelectTrigger
            {...NAVIGATION_ONLY_PROPS}
            size="sm"
            className="w-auto text-xs"
            aria-label="Order"
            data-testid="coord-dossiers-sort"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {SORT_CHOICES.map((c) => (
              <SelectItem
                key={`${c.sort}:${c.order}`}
                value={`${c.sort}:${c.order}`}
              >
                {c.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {view.tab === "none" && (
          <Button
            {...NAVIGATION_ONLY_PROPS}
            type="button"
            size="sm"
            variant={readyOnly ? "secondary" : "outline"}
            aria-pressed={readyOnly}
            onClick={() => onView({ readiness: readyOnly ? [] : [READY] })}
            title="Only problems the sessions say have enough evidence to start a fix."
            data-testid="coord-dossiers-ready"
          >
            Ready to fix
            <span className="font-mono text-[11px] text-muted-foreground">
              {readyCount ?? "–"}
            </span>
          </Button>
        )}
        <Button
          {...NAVIGATION_ONLY_PROPS}
          type="button"
          size="sm"
          variant={extraCount > 0 ? "secondary" : "outline"}
          aria-expanded={open}
          aria-controls={panel}
          aria-label={
            extraCount > 0
              ? `More filters, ${extraCount} in use`
              : "More filters"
          }
          onClick={() => setOpen((o) => !o)}
          data-testid="coord-dossiers-more-filters"
        >
          <SlidersHorizontal className="size-3.5" aria-hidden />
          <span className="hidden sm:inline">More filters</span>
          {extraCount > 0 && (
            <span className="font-mono text-[11px]">{extraCount}</span>
          )}
        </Button>
        {refresh}
      </div>

      {open && (
        <div
          id={panel}
          className="space-y-3 rounded-md border border-border bg-card/30 p-3"
          data-testid="coord-dossiers-filter-panel"
        >
          <FilterChips
            label="The sessions' word"
            options={stages.map((o) => ({
              value: o.label,
              label: o.label,
              count: o.count,
            }))}
            selected={stageSelected}
            onToggle={(label) => {
              const values =
                stages.find((o) => o.label === label)?.values ?? [];
              onView({
                readiness: stageSelected.includes(label)
                  ? view.readiness.filter((v) => !values.includes(v))
                  : [...view.readiness, ...values],
              });
            }}
            onClear={() => onView({ readiness: [] })}
            maxVisible={8}
            testIdPrefix="coord-dossiers-readiness"
          />
          <div className="flex flex-wrap gap-x-6 gap-y-3">
            <Range label="Counted" invalid={badNumber}>
              at least
              {number(
                "recurrenceMin",
                "Counted at least",
                "coord-dossiers-recurrence-min"
              )}
              at most
              {number(
                "recurrenceMax",
                "Counted at most",
                "coord-dossiers-recurrence-max"
              )}
            </Range>
            <Range label="Last seen, from and to">
              {date(
                "lastSeenSince",
                "Last seen on or after",
                "coord-dossiers-last-seen-since"
              )}
              {date(
                "lastSeenUntil",
                "Last seen on or before",
                "coord-dossiers-last-seen-until"
              )}
            </Range>
            <Range label="First seen, from and to">
              {date(
                "firstSeenSince",
                "First seen on or after",
                "coord-dossiers-first-seen-since"
              )}
              {date(
                "firstSeenUntil",
                "First seen on or before",
                "coord-dossiers-first-seen-until"
              )}
            </Range>
            <Range label="Record changed, from and to">
              {date(
                "updatedSince",
                "Record changed on or after",
                "coord-dossiers-updated-since"
              )}
              {date(
                "updatedUntil",
                "Record changed on or before",
                "coord-dossiers-updated-until"
              )}
            </Range>
          </div>
          {(extraCount > 0 || badNumber) && (
            <Button
              {...NAVIGATION_ONLY_PROPS}
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                onExtra(NO_EXTRA);
                onView({ readiness: [] });
              }}
              data-testid="coord-dossiers-clear-extra"
            >
              Clear these filters
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
