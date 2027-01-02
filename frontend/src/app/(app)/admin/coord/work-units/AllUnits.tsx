"use client";

/**
 * Every work unit coord holds, finished ones too.
 *
 * coord serves this list 500 at a time and the whole of it takes a minute or
 * two, so the rows are shown as they arrive, with how far the read has come.
 * Until it ends, "not found" is only said of the part that was read.
 */

import { useMemo, useState } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  BackendErrorMessage,
  CollapsiblePanel,
  FilterChips,
  RecordList,
  relativeTime,
} from "@/components/console";
import { Button } from "@/components/ui/button";
import {
  DIFFICULTY_FILTERS,
  difficultyCell,
  matchesDifficulty,
  type DifficultyFilter,
  type DifficultyIndex,
} from "@/components/admin/coord/planDifficulty";
import {
  filterPlansByBodySignal,
  hasBodyFilterValue,
  type HasBodyFilter,
} from "@/components/admin/coord/planBodySignal";
import { planAuthoredAt } from "@/components/admin/coord/planStatus";
import type { SpawnTarget } from "../plans/PlanListDetail";
import { SORTS, sortPlans, type SortKey } from "./planSort";
import {
  WALK_PAGE_LIMIT,
  timeSpan,
  type PartialReason,
  type ServerOrder,
} from "./planWalk";
import {
  SHEPHERD_FILTERS,
  SHEPHERD_SLUG_PREFIX,
  type ShepherdFilter,
} from "./plansHealth";
import { UnitRow } from "./UnitRow";
import { isWhole, type UnitsRead } from "./useWorkUnits";
import { looksLikeName, matchesSearch, tallyOf, type Tally } from "./workUnits";

/** A whole read is some twenty requests, one after the other. */
export const ALL_INTERVAL_MS: Record<ServerOrder, number> = {
  authored_desc: 600_000,
  updated_desc: 60_000,
};

const SHOWN = 50;

const STATUSES = [
  { value: "draft", label: "Draft" },
  { value: "vetted", label: "Vetted" },
  { value: "ready", label: "Ready" },
  { value: "in_progress", label: "In progress" },
  { value: "blocked", label: "Blocked" },
  { value: "shipped", label: "Shipped" },
  { value: "superseded", label: "Superseded" },
  { value: "obsolete", label: "Obsolete" },
];

const DOCUMENT_CHOICES = [
  { value: "yes", label: "has a plan" },
  { value: "no", label: "no plan" },
  { value: "unknown", label: "not known" },
] as const satisfies readonly { value: HasBodyFilter; label: string }[];

const STOPPED: Record<PartialReason, string> = {
  error: "a part could not be read",
  page_cap: "the list is longer than this page reads",
  stalled: "coord stopped handing out new parts",
};

export interface AllFilters {
  status: string;
  prs: ShepherdFilter;
  sort: SortKey;
}

export const ALL_DEFAULTS: AllFilters = {
  status: "any",
  prs: "include",
  sort: "authored_desc",
};

/** What coord is asked; the order goes beside it. */
export function allQuery({ status, prs }: AllFilters): string {
  const qs = new URLSearchParams();
  if (status !== "any") qs.set("status", status);
  if (prs === "exclude") qs.set("exclude_slug_prefix", SHEPHERD_SLUG_PREFIX);
  return qs.toString();
}

/** A direct question for one name; empty when the search is not a name. */
export function nameQuery(q: string): string {
  return looksLikeName(q)
    ? new URLSearchParams({ slug_prefix: q }).toString()
    : "";
}

const n = (value: number) => value.toLocaleString("en-US");

export function AllUnits({
  read,
  named,
  tally,
  q,
  filters,
  onFilters,
  difficulty,
  onStart,
}: {
  read: UnitsRead;
  /** What coord answered for the searched name itself. */
  named: UnitsRead;
  tally: Tally;
  q: string;
  filters: AllFilters;
  onFilters: (next: AllFilters) => void;
  difficulty: DifficultyIndex;
  onStart: (target: SpawnTarget) => void;
}) {
  const { status, prs, sort } = filters;
  const [document, setDocument] = useState<HasBodyFilter[]>([]);
  const [level, setLevel] = useState<DifficultyFilter>("any");
  const [shown, setShown] = useState(SHOWN);

  // A new question starts at its first rows.
  const question = `${status}:${prs}:${sort}:${q}:${document.join()}:${level}`;
  const [asked, setAsked] = useState(question);
  if (asked !== question) {
    setAsked(question);
    setShown(SHOWN);
  }

  const { rows, outcome } = read;
  const reading = outcome === null && read.failure === null;
  const whole = isWhole(outcome);
  const ratingsRead = difficulty.state === "loaded";

  const matches = useMemo(() => {
    const bySlug = new Map(rows.map((r) => [r.slug, r]));
    if (q !== "" && status === "any" && prs === "include") {
      for (const r of named.rows) bySlug.set(r.slug, r);
    }
    const kept = filterPlansByBodySignal([...bySlug.values()], {
      provenance: [],
      hasBody: document,
    }).filter(
      (r) =>
        (q === "" || matchesSearch(r, q)) &&
        (level === "any" ||
          !ratingsRead ||
          matchesDifficulty(difficultyCell(difficulty, r.slug), level))
    );
    return sortPlans(kept, sort);
  }, [
    rows,
    named.rows,
    q,
    status,
    prs,
    document,
    level,
    ratingsRead,
    difficulty,
    sort,
  ]);

  // Newest first is the order in which the parts arrive. In any other order
  // the first rows are only known at the end.
  const showable = !reading || sort === "authored_desc" || q !== "";
  const total = prs === "include" ? tallyOf(tally, status) : null;
  const undated = rows.filter((r) => planAuthoredAt(r) === null).length;
  // Nobody has counted a list that is not read, or that came without the word.
  const documentsKnown =
    outcome !== null && rows.some((r) => r.has_body !== undefined);
  const narrowed =
    q !== "" || document.length > 0 || (level !== "any" && ratingsRead);

  const state = (() => {
    if (reading) {
      const of = total !== null ? ` of ${n(total)}` : "";
      return rows.length === 0
        ? total !== null && total > WALK_PAGE_LIMIT
          ? `Reading ${n(total)} work units. The first ones come in a few seconds, the whole list takes a minute or two.`
          : "Reading the work units…"
        : `${n(rows.length)}${of} read so far. ${showable ? "More follow." : "This order is shown once all are read."}`;
    }
    if (outcome === null) return null;
    const age = read.readAt
      ? `, read ${relativeTime(new Date(read.readAt).toISOString())}`
      : "";
    if (outcome.kind === "partial") {
      return `Only ${n(rows.length)}${total !== null ? ` of ${n(total)}` : ""} could be read${age}: ${STOPPED[outcome.reason]}${outcome.error ? ` (${outcome.error})` : ""}. The rest is missing here.`;
    }
    if (outcome.kind === "single_page" && outcome.truncated) {
      const span = timeSpan(rows, (r) => r.updated_at);
      return `The ${n(rows.length)} last updated${span ? `, back to ${relativeTime(span.oldest)}` : ""}${age}. Anything older is not in this order.`;
    }
    return `${n(rows.length)} work unit${rows.length === 1 ? "" : "s"}${age}.${
      undated > 0 && sort.startsWith("authored")
        ? ` ${n(undated)} without a written date come last.`
        : ""
    }`;
  })();

  const emptyText = reading
    ? `Not found in the ${n(rows.length)} read so far. Still looking.`
    : !whole && outcome !== null
      ? "Nothing found in the part that was read."
      : narrowed
        ? q !== ""
          ? `No work unit here matches “${q}”.`
          : "No work unit matches these filters."
        : read.refreshFailed
          ? "None at the last good read."
          : "No work units here.";

  const moreActive = document.length + (level !== "any" ? 1 : 0);

  return (
    <section className="space-y-3" data-testid="coord-work-units-all">
      <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
        <Select
          value={status}
          onValueChange={(v) => onFilters({ ...filters, status: v })}
        >
          <SelectTrigger
            className="w-full sm:w-[190px]"
            aria-label="Status"
            data-testid="coord-work-units-status-select"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="any">Any status</SelectItem>
            {STATUSES.map((s) => {
              const count = tallyOf(tally, s.value);
              return (
                <SelectItem key={s.value} value={s.value}>
                  {s.label}
                  {count !== null && ` (${n(count)})`}
                </SelectItem>
              );
            })}
          </SelectContent>
        </Select>
        <Select
          value={sort}
          onValueChange={(v) => onFilters({ ...filters, sort: v as SortKey })}
        >
          <SelectTrigger
            className="w-full sm:w-[190px]"
            aria-label="Order"
            data-testid="coord-work-units-sort-select"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {SORTS.map((s) => (
              <SelectItem key={s.value} value={s.value}>
                {s.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <CollapsiblePanel
        titleAs="div"
        className="p-2.5"
        defaultOpen={false}
        title="More filters"
        summary={
          moreActive > 0 ? (
            <span className="text-xs normal-case tracking-normal">
              {moreActive} on
            </span>
          ) : undefined
        }
        contentClassName="space-y-2"
        data-testid="coord-work-units-more-filters"
      >
        <FilterChips
          label="plan document"
          testIdPrefix="coord-work-units-has-body-filter"
          options={DOCUMENT_CHOICES.map((o) => ({
            ...o,
            count: !documentsKnown
              ? null
              : rows.filter((r) => hasBodyFilterValue(r.has_body) === o.value)
                  .length,
          }))}
          selected={document}
          onToggle={(v) =>
            setDocument((was) =>
              was.includes(v) ? was.filter((x) => x !== v) : [...was, v]
            )
          }
          onClear={() => setDocument([])}
        />
        <div className="flex flex-wrap gap-2">
          <Select
            value={ratingsRead ? level : "any"}
            onValueChange={(v) => setLevel(v as DifficultyFilter)}
            disabled={!ratingsRead}
          >
            <SelectTrigger
              className="w-full sm:w-[190px]"
              aria-label="Difficulty"
              data-testid="coord-work-units-difficulty-select"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {DIFFICULTY_FILTERS.map((o) => (
                <SelectItem key={o.value} value={o.value}>
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select
            value={prs}
            onValueChange={(v) =>
              onFilters({ ...filters, prs: v as ShepherdFilter })
            }
          >
            <SelectTrigger
              className="w-full sm:w-[270px]"
              aria-label="Handed-over pull requests"
              data-testid="coord-work-units-shepherd-select"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SHEPHERD_FILTERS.map((o) => (
                <SelectItem key={o.value} value={o.value}>
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {difficulty.state === "failed" && (
          <p
            className="text-xs text-muted-foreground"
            data-testid="coord-work-units-difficulty-unknown"
          >
            The difficulty ratings could not be read.
          </p>
        )}
      </CollapsiblePanel>

      {state !== null && (
        <p
          className={`text-xs ${outcome?.kind === "partial" ? "text-amber-200" : "text-muted-foreground"}`}
          role="status"
          data-testid="coord-work-units-read-state"
        >
          {state}
          {narrowed && matches.length > 0 && ` ${n(matches.length)} found.`}
          {named.outcome?.kind === "partial" &&
            !whole &&
            ` Of the names that start with “${q}”, only the first ${n(WALK_PAGE_LIMIT)} were read.`}
        </p>
      )}
      {read.refreshFailed && (
        <p
          className="text-sm text-destructive"
          data-testid="coord-work-units-error"
        >
          {outcome !== null ? (
            "The last refresh failed. This list may be out of date."
          ) : (
            <span data-testid="coord-work-units-unknown">
              The work units could not be read.
            </span>
          )}{" "}
          {read.failure && <BackendErrorMessage error={read.failure} />}
        </p>
      )}

      <RecordList
        // Another question is another list: nothing stays open.
        key={question}
        items={showable ? matches.slice(0, shown) : []}
        itemKey={(r) => r.slug}
        loaded={
          !reading || (showable && (rows.length > 0 || matches.length > 0))
        }
        skeletonRows={6}
        empty={
          read.failure !== null && outcome === null ? (
            <span />
          ) : (
            <p
              className="text-sm text-muted-foreground"
              data-testid={
                read.refreshFailed && whole && !narrowed
                  ? "coord-work-units-stale"
                  : "coord-work-units-empty"
              }
            >
              {emptyText}
            </p>
          )
        }
        renderRow={(row, ctx) => (
          <UnitRow
            row={row}
            group={null}
            difficulty={difficultyCell(difficulty, row.slug)}
            expanded={ctx.expanded}
            onToggle={ctx.onToggle}
            onStart={onStart}
          />
        )}
      />
      {showable && matches.length > shown && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setShown((was) => was + SHOWN)}
          data-testid="coord-work-units-more"
        >
          Show {Math.min(SHOWN, matches.length - shown)} more
        </Button>
      )}
    </section>
  );
}
