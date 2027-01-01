"use client";

/**
 * Project Overview — Costs. What the project has actually spent, and the time
 * people logged, entered by hand: one-time purchases (servers and their parts, a trademark filing),
 * recurring costs that charge the same each time (a Claude Code plan) or
 * vary (AWS, GitHub usage), each under a category the project chooses.
 *
 * What it reads, and from where:
 * - `cost_categories`, `recurring_costs`, `cost_entries` — resources on the
 *   overview authoring contract, read and written through the kit
 *   (`If-Match`, a conflict shown side by side, the change log);
 * - `GET /costs/summary` — every total, the month-by-category table and
 *   every recurring period that has fallen due. This page adds nothing up
 *   beyond a table row's total; a bill whose amount is not entered is
 *   counted, never shown as zero.
 * - `GET`/`PUT /settings`, in `BaseCurrency`: the project's base currency and
 *   its exchange rates, the settings this page may change.
 * - `effort_entries`, in `LoggedTime`: hours worked, each person's own.
 * - `GET /costs/ledger` and `GET /costs/estimate-comparison`, in `Ledger` and
 *   `EstimateComparison`: everything above in one list, and logged time beside
 *   the baseline estimate, whose roles and phases time is logged against.
 * - `GET /spend/summary` and `GET /spend/renewals` (`useSpend`): what each
 *   provider reports it charged, beside this ledger's own money, for the
 *   "As the providers report it" sections. A provider that could not be read
 *   is "not available" with the date and the reason, never $0, and a total
 *   over one is a floor ("at least $X"). Re-read after every write here,
 *   since those figures include this ledger's entries and recurring costs.
 *
 * Edit controls come from the served permission for THIS project
 * (`useCanEdit`) and are absent — not disabled — for a reader who may not
 * edit. Loading and failure are kept apart from "nothing recorded yet".
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { LoadFailure } from "@/components/overview/LoadFailure";
import { formatMicros } from "@/components/overview/money";
import {
  deleteCostCategory,
  deleteCostEntry,
  deleteRecurringCost,
} from "@/components/overview/editing/api";
import { useCanEdit } from "@/components/overview/editing/permissions";
import { useResourceList } from "@/components/overview/editing/useResource";
import {
  useOverviewPin,
  usePinnedState,
} from "@/components/overview/view-context";
import { useOverviewProject } from "../_hooks/useOverviewProject";
import { useLoad } from "../_hooks/useLoad";
import { useSpend, type BreakdownBy } from "../_hooks/useSpend";
import {
  AMOUNT_KIND_LABEL,
  CADENCE_LABEL,
  CATEGORY_WRITABLE,
  ENTRY_WRITABLE,
  RECURRING_WRITABLE,
  STARTER_CATEGORIES,
  arrangeEntries,
  categoryAndDescendants,
  categoryKey,
  categoryRowProblem,
  categoryTable,
  categoryToRow,
  categoryTree,
  entryRowProblem,
  entryTable,
  entryToRow,
  recurringBody,
  recurringKey,
  recurringRowProblem,
  recurringTable,
  recurringToRow,
  type CategoryRow,
  type EntryRow,
  type RecurringRow,
} from "../_lib/costs";
import {
  COST_CATEGORIES,
  COST_CATEGORIES_PATH,
  COST_ENTRIES,
  COST_ENTRIES_PATH,
  RECURRING_COSTS,
  RECURRING_COSTS_PATH,
  fetchCostSummary,
  type CostCategory,
  type CostEntry,
  type CostSummary,
  type RecurringCost,
} from "../_lib/costs-api";
import { fetchTimeChoices } from "../_lib/effort-api";
import { formatFetched, formatSpendDay } from "../_lib/spend";
import { formatDay } from "../_lib/timeline";
import { AlertsList, RenewalsList } from "./_components/AlertsAndRenewals";
import { BaseCurrency } from "./_components/BaseCurrency";
import { BillsToEnter } from "./_components/BillsToEnter";
import { CategoryTree } from "./_components/CategoryTree";
import { BreakdownTable } from "./_components/BreakdownTable";
import { CostHeadline } from "./_components/CostHeadline";
import { DailySpendChart } from "./_components/DailySpendChart";
import { EstimateComparison } from "./_components/EstimateComparison";
import { Ledger } from "./_components/Ledger";
import { LoggedTime } from "./_components/LoggedTime";
import { MonthTable } from "./_components/MonthTable";
import { RecordSection } from "./_components/RecordSection";
import { SourcesStrip } from "./_components/SourcesStrip";
import { SpendFigures } from "./_components/SpendFigures";
import { StillToArrive } from "./_components/StillToArrive";

type SummaryState =
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "ready"; summary: CostSummary };

/** The summary, re-read whenever `token` moves (after any write). */
function useSummary(hold: boolean, reloadKey: unknown, token: number) {
  const pin = useOverviewPin();
  const [value, setValue] = usePinnedState<SummaryState>(pin, {
    state: "loading",
  });
  useEffect(() => {
    if (hold) return;
    let live = true;
    fetchCostSummary({ pin }).then(
      (summary) => live && setValue({ state: "ready", summary }),
      (err: unknown) =>
        live &&
        setValue({
          state: "error",
          message: err instanceof Error ? err.message : String(err),
        })
    );
    return () => {
      live = false;
    };
  }, [hold, reloadKey, token, pin, setValue]);
  return value;
}

function Section({
  id,
  title,
  lede,
  children,
}: {
  id: string;
  title: string;
  lede?: string;
  children: React.ReactNode;
}) {
  return (
    <section aria-labelledby={`${id}-heading`} data-ui-bridge-id={id}>
      <h2
        id={`${id}-heading`}
        className="font-[family-name:var(--font-overview-serif)] text-[1.625rem] leading-snug text-foreground"
      >
        {title}
      </h2>
      {lede && (
        <p className="mb-5 mt-1.5 max-w-[46rem] text-[15px] leading-relaxed text-muted-foreground">
          {lede}
        </p>
      )}
      <div className={lede ? "" : "mt-5"}>{children}</div>
    </section>
  );
}

function Loading({ uiBridgeId }: { uiBridgeId: string }) {
  return (
    <div className="space-y-3" aria-hidden data-ui-bridge-id={uiBridgeId}>
      <Skeleton className="h-7 w-52" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-11/12" />
    </div>
  );
}

function lines(parts: (string | null | false | undefined)[]): string {
  return parts.filter(Boolean).join("\n");
}

const ALL = "all";

/**
 * The provider-reported half of the page: what each provider says it
 * charged (and this ledger's money beside it), day by day, where it went,
 * whether each source can be trusted right now, the alerts sent, and the
 * yearly charges coming up. Each read fails or loads on its own, so the
 * ledger below never waits on it.
 */
function SpendSections({
  spend,
  breakdownBy,
  onBreakdownBy,
  breakdownVendor,
  onBreakdownVendor,
}: {
  spend: ReturnType<typeof useSpend>;
  breakdownBy: BreakdownBy;
  onBreakdownBy: (by: BreakdownBy) => void;
  breakdownVendor: string | null;
  onBreakdownVendor: (vendor: string | null) => void;
}) {
  const { summary, breakdown, renewals } = spend;
  if (summary.state === "loading")
    return (
      <Section
        id="overview.costs.section.spend"
        title="As the providers report it"
      >
        <Loading uiBridgeId="overview.costs.spend.loading" />
      </Section>
    );
  if (summary.state === "error")
    return (
      <Section
        id="overview.costs.section.spend"
        title="As the providers report it"
      >
        <LoadFailure
          what="what the providers report"
          message={summary.message}
          uiBridgeId="overview.costs.spend.error"
          announce={false}
        />
      </Section>
    );
  const data = summary.data;
  return (
    <div
      className={`space-y-14 transition-opacity ${summary.refreshing ? "opacity-60" : ""}`}
      aria-busy={summary.refreshing === true}
    >
      <Section
        id="overview.costs.section.spend"
        title="As the providers report it"
        lede={`What each provider reports it charged, in ${data.currency}, with what this page records beside it. Nothing here is estimated: a provider that could not be read is shown as not available, never as $0.`}
      >
        <SpendFigures summary={data} />
        <p className="mt-4 text-xs text-muted-foreground">
          {formatSpendDay(data.from)} to {formatSpendDay(data.to)} · read{" "}
          {formatFetched(data.generated_at)}
        </p>
      </Section>

      <Section
        id="overview.costs.section.daily"
        title="Day by day"
        lede="Each provider's daily charges over the last 60 days. A day whose amount is not known is left empty — it is not a $0 day."
      >
        <DailySpendChart summary={data} />
      </Section>

      <Section
        id="overview.costs.section.breakdown"
        title="Where it went"
        lede="By repository or service, or by the provider's own SKU, with any discount shown apart from what was billed."
      >
        <BreakdownTable
          breakdown={breakdown}
          vendors={data.vendors}
          by={breakdownBy}
          onBy={onBreakdownBy}
          vendor={breakdownVendor}
          onVendor={onBreakdownVendor}
        />
      </Section>

      <Section
        id="overview.costs.section.sources"
        title="Sources"
        lede="Where each provider's figures come from, and whether they are up to date."
      >
        <SourcesStrip summary={data} />
      </Section>

      <Section
        id="overview.costs.section.alerts"
        title="Spend alerts"
        lede="Alerts sent to the project's administrators, and whether each one reached a phone."
      >
        <AlertsList summary={data} />
      </Section>

      <Section
        id="overview.costs.section.renewals"
        title="Coming up"
        lede="Yearly recurring costs due in the next 60 days."
      >
        <RenewalsList renewals={renewals} />
      </Section>
    </div>
  );
}

export default function CostsPage() {
  const { projectId, hold, tenantsError, unresolved } = useOverviewProject();
  const pin = useOverviewPin();
  const canEditCategories = useCanEdit(COST_CATEGORIES);
  const canEditRecurring = useCanEdit(RECURRING_COSTS);
  const canEditEntries = useCanEdit(COST_ENTRIES);

  const categories = useResourceList<CostCategory>(COST_CATEGORIES_PATH, {
    hold,
    reloadKey: projectId,
  });
  const recurring = useResourceList<RecurringCost>(RECURRING_COSTS_PATH, {
    hold,
    reloadKey: projectId,
  });
  const entries = useResourceList<CostEntry>(COST_ENTRIES_PATH, {
    hold,
    reloadKey: projectId,
  });
  const [token, setToken] = useState(0);
  const summary = useSummary(hold, projectId, token);
  const refresh = useCallback(() => setToken((n) => n + 1), []);
  const [filter, setFilter] = useState<string>(ALL);
  const [seeding, setSeeding] = useState(false);
  const [seedErrors, setSeedErrors] = useState<string[]>([]);
  const [breakdownBy, setBreakdownBy] = useState<BreakdownBy>("scope");
  const [breakdownVendor, setBreakdownVendor] = useState<string | null>(null);
  const spend = useSpend({
    projectId,
    hold,
    refreshToken: token,
    breakdownBy,
    breakdownVendor,
  });

  const choicesRead = useLoad(
    () => fetchTimeChoices({ pin }),
    [],
    hold,
    projectId,
    pin
  );
  const timeChoices = choicesRead.state === "ready" ? choicesRead.data : null;

  const categoryItems = useMemo(
    () => (categories.list.state === "ready" ? categories.list.items : []),
    [categories.list]
  );
  const recurringItems = useMemo(
    () => (recurring.list.state === "ready" ? recurring.list.items : []),
    [recurring.list]
  );
  const entryItems = useMemo(
    () => (entries.list.state === "ready" ? entries.list.items : []),
    [entries.list]
  );
  const choices = useMemo(
    () =>
      categoryItems.map((c) => ({
        id: c.id,
        name: c.name,
        parent_id: c.parent_id,
      })),
    [categoryItems]
  );
  // Tree order, each category with the path that names it ("Computers ›
  // spaceship"): what the pickers, the filter and the tables call it.
  const tree = useMemo(() => categoryTree(categoryItems), [categoryItems]);
  const treeRecords = useMemo(() => tree.map((n) => n.category), [tree]);
  const categoryName = useCallback(
    (id: string | null) =>
      id === null
        ? null
        : (tree.find((n) => n.category.id === id)?.path ?? null),
    [tree]
  );
  // Unknown until the summary loads — never guessed (`recurringBody`).
  const baseCurrency =
    summary.state === "ready" ? summary.summary.base_currency : null;
  const recurringName = useCallback(
    (id: string | null) =>
      id === null
        ? null
        : (recurringItems.find((r) => r.id === id)?.name ?? null),
    [recurringItems]
  );

  const entriesTable = useMemo(() => entryTable(choices), [choices]);
  const recurringDecl = useMemo(() => recurringTable(choices), [choices]);
  const categoriesDecl = useMemo(() => categoryTable(choices), [choices]);
  const categoryProblem = useMemo(() => categoryRowProblem(choices), [choices]);
  // A category's filter shows its subcategories' costs too.
  const shownEntries = useMemo(() => {
    if (filter === ALL) return entryItems;
    if (filter === "none") return entryItems.filter((e) => !e.category_id);
    const wanted = categoryAndDescendants(choices, filter);
    return entryItems.filter((e) => e.category_id && wanted.has(e.category_id));
  }, [entryItems, filter, choices]);

  const createCategory = categories.create;
  const seedCategories = async () => {
    setSeeding(true);
    const failures: string[] = [];
    for (const starter of STARTER_CATEGORIES) {
      const result = await createCategory(starter);
      if (!result.ok && "error" in result)
        failures.push(`${starter.name}: ${result.error}`);
    }
    setSeeding(false);
    setSeedErrors(failures);
  };

  if (tenantsError) {
    return (
      <LoadFailure
        what={unresolved}
        message={tenantsError}
        uiBridgeId="overview.costs.error"
      />
    );
  }

  const failed = [
    ["the cost categories", categories.list],
    ["the recurring costs", recurring.list],
    ["the recorded costs", entries.list],
  ] as const;
  for (const [what, list] of failed) {
    if (list.state === "error")
      return (
        <LoadFailure
          what={what}
          message={list.message}
          uiBridgeId="overview.costs.error"
        />
      );
  }
  if (
    categories.list.state === "loading" ||
    recurring.list.state === "loading" ||
    entries.list.state === "loading"
  )
    return <Loading uiBridgeId="overview.costs.loading" />;

  const describeEntry = (row: EntryRow) =>
    lines([
      `${row.description} — ${formatDay(row.incurred_on) ?? row.incurred_on}`,
      row.vendor && `Paid to ${row.vendor}`,
      `Category: ${categoryName(row.category_id) ?? "none"}`,
      `Amount: ${formatMicros(row.amount_micros, row.currency, { maximumFractionDigits: 2 }) ?? "—"}`,
      row.expects_delivery &&
        (row.received_on
          ? `Received ${formatDay(row.received_on)}`
          : "Not yet received"),
      row.order_ref && `Order ${row.order_ref}`,
      row.notes && `Notes: ${row.notes}`,
    ]);
  const describeRecurring = (row: RecurringRow) =>
    lines([
      row.name,
      row.vendor && `Paid to ${row.vendor}`,
      `Category: ${categoryName(row.category_id) ?? "none"}`,
      `${CADENCE_LABEL[row.cadence]}, ${AMOUNT_KIND_LABEL[row.amount_kind].toLowerCase()}`,
      row.amount_micros !== null &&
        `Amount: ${formatMicros(row.amount_micros, row.currency, { maximumFractionDigits: 2 })}`,
      `From ${formatDay(row.start_date)}${row.end_date ? ` to ${formatDay(row.end_date)}` : ""}`,
      row.notes && `Notes: ${row.notes}`,
    ]);
  const describeCategory = (row: CategoryRow) =>
    lines([
      row.name,
      row.parent_id &&
        `Under ${categoryName(row.parent_id) ?? "a removed category"}`,
      row.description,
    ]);

  const periods = summary.state === "ready" ? summary.summary.periods : [];
  const ratesNeeded =
    summary.state === "ready"
      ? (summary.summary.missing_rates ?? []).map((m) => m.currency)
      : [];

  return (
    <div className="space-y-14" data-ui-bridge-id="overview.costs">
      <div>
        {summary.state === "loading" && (
          <Loading uiBridgeId="overview.costs.header.loading" />
        )}
        {summary.state === "error" && (
          <LoadFailure
            what="the cost totals"
            message={summary.message}
            uiBridgeId="overview.costs.header.error"
            announce={false}
          />
        )}
        {summary.state === "ready" && (
          <CostHeadline summary={summary.summary} />
        )}
        <BaseCurrency
          key={projectId ?? ""}
          projectId={projectId}
          hold={hold}
          ratesNeeded={ratesNeeded}
          onChanged={refresh}
        />
      </div>

      <SpendSections
        spend={spend}
        breakdownBy={breakdownBy}
        onBreakdownBy={setBreakdownBy}
        breakdownVendor={breakdownVendor}
        onBreakdownVendor={setBreakdownVendor}
      />

      <Section
        id="overview.costs.section.arrive"
        title="Still to arrive"
        lede="Items paid for that have not been received yet, oldest order first."
      >
        <StillToArrive
          entries={entryItems}
          categoryName={categoryName}
          canEdit={canEditEntries}
          today={summary.state === "ready" ? summary.summary.today : ""}
          update={(current, patch) => entries.update(current, patch)}
          onWritten={refresh}
        />
      </Section>

      <Section
        id="overview.costs.section.recurring"
        title="Recurring costs"
        lede="Subscriptions and bills that fall due on a schedule. One that is the same each time counts automatically every period; one that varies (a usage bill) needs each period's amount, entered below as it arrives. To change a price or billing day from now on, give the cost a last due date and add a new one — earlier periods keep what they cost. A cost entered wrongly can be removed and added again until one of its bills has been recorded."
      >
        <div className="space-y-6">
          <RecordSection<RecurringCost, RecurringRow>
            resource={RECURRING_COSTS}
            table={recurringDecl}
            records={recurringItems}
            toRow={recurringToRow}
            writable={RECURRING_WRITABLE}
            matchKey={recurringKey}
            rowProblem={recurringRowProblem}
            toBody={(fields, mode) => recurringBody(fields, baseCurrency, mode)}
            label={(row) => row.name || "A recurring cost"}
            describe={describeRecurring}
            canEdit={canEditRecurring}
            create={recurring.create}
            update={recurring.update}
            remove={(id, version) => deleteRecurringCost(id, version, { pin })}
            drop={recurring.drop}
            replace={recurring.replace}
            onWritten={refresh}
            uiBridgeId="overview.costs.recurring"
          />
          <BillsToEnter
            periods={periods}
            recurring={recurringItems}
            canEdit={canEditEntries}
            create={(body) => entries.create(body)}
            onWritten={refresh}
          />
        </div>
      </Section>

      <Section
        id="overview.costs.section.entries"
        title="Costs"
        lede="Everything paid for: purchases, fees, and each recorded bill of a recurring cost. Mark an item that has to be delivered, and add the day it arrived. Paste a list from a spreadsheet to add many at once; a negative amount is a refund."
      >
        <div className="space-y-3">
          <label className="flex items-center gap-2 text-sm text-muted-foreground">
            Show
            <select
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              className="h-9 rounded-md border border-border bg-background px-2 text-sm text-foreground"
              data-ui-bridge-id="overview.costs.entries.filter"
            >
              <option value={ALL}>every category</option>
              {tree.map((n) => (
                <option key={n.category.id} value={n.category.id}>
                  {n.path}
                </option>
              ))}
              <option value="none">no category</option>
            </select>
          </label>
          <RecordSection<CostEntry, EntryRow>
            resource={COST_ENTRIES}
            table={entriesTable}
            records={shownEntries}
            toRow={entryToRow}
            writable={ENTRY_WRITABLE}
            rowProblem={entryRowProblem}
            toBody={(fields) => ({ ...fields })}
            label={(row) =>
              [
                row.description || "A cost",
                recurringName(row.recurring_cost_id),
              ]
                .filter(Boolean)
                .join(" — ")
            }
            describe={describeEntry}
            canEdit={canEditEntries}
            create={entries.create}
            update={entries.update}
            remove={(id, version) => deleteCostEntry(id, version, { pin })}
            drop={entries.drop}
            replace={entries.replace}
            onWritten={refresh}
            uiBridgeId="overview.costs.entries"
            arrange={arrangeEntries}
            newRowFirst
          />
        </div>
      </Section>

      <Section
        id="overview.costs.section.time"
        title="Logged time"
        lede="Who worked, when and on what. Each person logs their own hours; whoever keeps the project's costs can log them for others too."
      >
        <div className="space-y-3">
          {choicesRead.state === "error" && (
            <LoadFailure
              what="the roles and phases to log time against"
              message={choicesRead.message}
              uiBridgeId="overview.costs.time.choices.error"
              announce={false}
            />
          )}
          <LoggedTime
            key={projectId ?? ""}
            projectId={projectId}
            hold={hold}
            billing={
              summary.state === "ready"
                ? (summary.summary.labour?.billing ?? null)
                : null
            }
            choices={timeChoices}
            onWritten={refresh}
          />
        </div>
      </Section>

      <Section
        id="overview.costs.section.comparison"
        title="Estimate against actual"
        lede="The work the baseline estimate plans for each phase, beside the time logged on it."
      >
        <EstimateComparison
          projectId={projectId}
          hold={hold}
          refreshToken={token}
        />
      </Section>

      <Section
        id="overview.costs.section.ledger"
        title="Ledger"
        lede="Every cost, every recurring charge that fell due and all logged time in one list, newest first. Narrow it, or download it as a spreadsheet."
      >
        <Ledger
          key={projectId ?? ""}
          projectId={projectId}
          hold={hold}
          refreshToken={token}
          categories={tree}
          categoryName={categoryName}
          phases={timeChoices?.phases ?? null}
        />
      </Section>

      <Section
        id="overview.costs.section.tree"
        title="By category"
        lede="What each category has cost to date. A category with subcategories (Computers, with one per machine) shows its own costs and what it comes to with everything below it."
      >
        {summary.state === "ready" ? (
          <CategoryTree
            categories={choices}
            totals={summary.summary.categories}
            currencies={summary.summary.currencies}
          />
        ) : (
          <Loading uiBridgeId="overview.costs.tree.loading" />
        )}
      </Section>

      <Section
        id="overview.costs.section.months"
        title="By month"
        lede="What was spent each month, by category. Each cost is shown under its own category, not added into its parent's."
      >
        {summary.state === "ready" ? (
          <MonthTable
            months={summary.summary.months}
            categoryName={categoryName}
          />
        ) : (
          <Loading uiBridgeId="overview.costs.months.loading" />
        )}
      </Section>

      <Section
        id="overview.costs.section.categories"
        title="Categories"
        lede="The headings costs are grouped under. Put a category under another to split it up — Computers, with one subcategory per machine. A category still in use, or with subcategories, cannot be removed — move its costs or subcategories first."
      >
        <div className="space-y-3">
          {categoryItems.length === 0 && canEditCategories && (
            <div
              className="flex flex-wrap items-center gap-3 rounded-md border border-dashed border-border px-4 py-3 text-sm text-muted-foreground"
              data-ui-bridge-id="overview.costs.categories.starter"
            >
              <span>
                Start with the usual headings:{" "}
                {STARTER_CATEGORIES.map((c) => c.name).join(", ")}.
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={seeding}
                onClick={() => void seedCategories()}
                data-ui-bridge-id="overview.costs.categories.starter.add"
              >
                Add them
              </Button>
              {seedErrors.length > 0 && (
                <span role="alert" className="text-destructive">
                  {seedErrors.join(" ")}
                </span>
              )}
            </div>
          )}
          <RecordSection<CostCategory, CategoryRow>
            resource={COST_CATEGORIES}
            table={categoriesDecl}
            records={treeRecords}
            toRow={categoryToRow}
            writable={CATEGORY_WRITABLE}
            matchKey={categoryKey}
            rowProblem={categoryProblem}
            toBody={(fields) => ({ ...fields })}
            label={(row) => row.name || "A category"}
            describe={describeCategory}
            canEdit={canEditCategories}
            create={categories.create}
            update={categories.update}
            remove={(id, version) => deleteCostCategory(id, version, { pin })}
            drop={categories.drop}
            replace={categories.replace}
            onWritten={refresh}
            uiBridgeId="overview.costs.categories"
          />
        </div>
      </Section>
    </div>
  );
}
