"use client";

/**
 * The ledger: every recorded cost, every subscription charge that fell due,
 * and every logged hour, in one list, newest first. It can be narrowed and
 * downloaded as a spreadsheet; the download holds every matching row, not only
 * the ones on screen.
 *
 * Order, conversion and paging are the server's (`GET /overview/costs/ledger`).
 * An amount that is not known is said to be unknown, never shown as 0.
 */

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { LoadFailure } from "@/components/overview/LoadFailure";
import { formatDecimal, formatMicros } from "@/components/overview/money";
import { saveBlob } from "@/components/overview/save-blob";
import {
  useOverviewPin,
  usePinnedState,
} from "@/components/overview/view-context";
import { useLoad } from "../../_hooks/useLoad";
import type { CategoryNode } from "../../_lib/costs";
import {
  OTHER_PHASE,
  PHASE_NOT_LOADED,
  type PhaseChoice,
} from "../../_lib/effort";
import {
  MAX_CSV_ROWS,
  NO_FILTER,
  fetchLedger,
  fetchLedgerCsv,
  type LedgerFilter,
  type LedgerKind,
  type LedgerRow,
} from "../../_lib/effort-api";
import { formatDay } from "../../_lib/timeline";

const PAGE = 50;
/** The most the server sends at once. */
const MAX_SHOWN = 1_000;

const KIND_LABEL: Record<LedgerKind, string> = {
  cost: "Cost",
  recurring: "Recurring cost",
  effort: "Time",
};

const CONTROL =
  "h-9 rounded-md border border-border bg-background px-2 text-sm text-foreground";

function amountText(row: LedgerRow): string {
  const amount = formatMicros(row.amount_micros, row.currency, {
    maximumFractionDigits: 2,
  });
  if (amount !== null) return amount;
  if (row.kind === "recurring") return "amount needed";
  return row.unpriced ? "no day rate" : "—";
}

function baseText(row: LedgerRow, base: string): string {
  if (row.amount_micros === null) return "—";
  return (
    formatMicros(row.base_micros, base, { maximumFractionDigits: 2 }) ??
    `no rate for ${row.currency}`
  );
}

export function Ledger({
  projectId,
  hold,
  refreshToken,
  categories,
  categoryName,
  phases,
}: {
  projectId: string | null;
  hold: boolean;
  /** Moves after any write on the page. */
  refreshToken: number;
  /** In tree order, each with its path. */
  categories: CategoryNode[];
  categoryName: (id: string | null) => string | null;
  /** The baseline's; null until they are known. */
  phases: PhaseChoice[] | null;
}) {
  const pin = useOverviewPin();
  const [filter, setFilter] = usePinnedState<LedgerFilter>(pin, NO_FILTER);
  const [limit, setLimit] = useState(PAGE);
  const [download, setDownload] = usePinnedState<
    { state: "idle" } | { state: "busy" } | { state: "failed"; message: string }
  >(pin, { state: "idle" });
  const filterKey = JSON.stringify(filter);
  const page = useLoad(
    () => fetchLedger(filter, limit, { pin }),
    [filterKey, limit, refreshToken],
    hold,
    projectId,
    pin
  );

  const narrow = (change: Partial<LedgerFilter>) => {
    setFilter((was) => ({ ...was, ...change }));
    setLimit(PAGE);
    setDownload({ state: "idle" });
  };

  const save = async () => {
    setDownload({ state: "busy" });
    try {
      saveBlob(await fetchLedgerCsv(filter, { pin }), "costs-ledger.csv");
      setDownload({ state: "idle" });
    } catch (err) {
      setDownload({
        state: "failed",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const phaseName = (id: string | null) => {
    if (id === null) return null;
    if (phases === null) return PHASE_NOT_LOADED;
    const phase = phases.find((p) => p.id === id);
    return phase ? `${phase.code} ${phase.name}` : OTHER_PHASE;
  };
  const about = (row: LedgerRow) =>
    row.kind === "effort"
      ? [
          row.person,
          `${formatDecimal(row.hours)} h`,
          row.role_code,
          phaseName(row.phase_id),
        ]
      : [row.vendor, categoryName(row.category_id)];

  const controls = (
    <div className="flex flex-wrap items-end gap-3 text-sm text-muted-foreground">
      <label className="flex flex-col gap-1">
        Show
        <select
          value={filter.kind}
          onChange={(e) => {
            const kind = e.target.value as LedgerKind | "";
            // A filter the new kind has no control for would narrow unseen.
            narrow({
              kind,
              ...(kind === "effort" ? { categoryId: "" } : {}),
              ...(kind === "cost" || kind === "recurring"
                ? { phaseId: "" }
                : {}),
            });
          }}
          className={CONTROL}
          data-ui-bridge-id="overview.costs.ledger.kind"
        >
          <option value="">everything</option>
          <option value="cost">costs</option>
          <option value="recurring">recurring costs</option>
          <option value="effort">time</option>
        </select>
      </label>
      {filter.kind !== "effort" && filter.phaseId === "" && (
        <label className="flex flex-col gap-1">
          Category
          <select
            value={filter.categoryId}
            onChange={(e) => narrow({ categoryId: e.target.value })}
            className={CONTROL}
            data-ui-bridge-id="overview.costs.ledger.category"
          >
            <option value="">any</option>
            {categories.map((n) => (
              <option key={n.category.id} value={n.category.id}>
                {n.path}
              </option>
            ))}
            <option value="none">none</option>
          </select>
        </label>
      )}
      {phases !== null &&
        phases.length > 0 &&
        (filter.kind === "effort" || filter.kind === "") &&
        filter.categoryId === "" && (
          <label className="flex flex-col gap-1">
            Phase
            <select
              value={filter.phaseId}
              onChange={(e) => narrow({ phaseId: e.target.value })}
              className={CONTROL}
              data-ui-bridge-id="overview.costs.ledger.phase"
            >
              <option value="">any</option>
              {phases.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code} {p.name}
                </option>
              ))}
              <option value="none">none</option>
            </select>
          </label>
        )}
      {(["from", "to"] as const).map((edge) => (
        <label key={edge} className="flex flex-col gap-1">
          {edge === "from" ? "From" : "To"}
          <input
            type="date"
            value={filter[edge]}
            onChange={(e) => narrow({ [edge]: e.target.value })}
            className={CONTROL}
            data-ui-bridge-id={`overview.costs.ledger.${edge}`}
          />
        </label>
      ))}
      <Button
        type="button"
        variant="outline"
        className="text-foreground"
        disabled={download.state === "busy" || page.state !== "ready"}
        onClick={() => void save()}
        data-ui-bridge-id="overview.costs.ledger.download"
      >
        {download.state === "busy" ? "Preparing…" : "Download as CSV"}
      </Button>
    </div>
  );

  return (
    <div className="space-y-3" data-ui-bridge-id="overview.costs.ledger">
      {controls}
      {download.state === "failed" && (
        <p
          role="alert"
          className="text-sm text-destructive"
          data-ui-bridge-id="overview.costs.ledger.download.error"
        >
          The file could not be downloaded: {download.message}
        </p>
      )}
      {page.state === "loading" && (
        <Skeleton
          className="h-40 w-full"
          data-ui-bridge-id="overview.costs.ledger.loading"
        />
      )}
      {page.state === "error" && (
        <LoadFailure
          what="the ledger"
          message={page.message}
          uiBridgeId="overview.costs.ledger.error"
          announce={false}
        />
      )}
      {page.state === "ready" && (
        <div
          aria-busy={page.refreshing === true}
          className={page.refreshing ? "opacity-60" : ""}
        >
          <div className="overflow-x-auto rounded-md border border-border">
            <table className="w-full min-w-[40rem] border-collapse text-sm">
              <thead>
                <tr className="border-b border-border text-left text-muted-foreground">
                  <th scope="col" className="px-2 py-2 font-medium">
                    Day
                  </th>
                  <th scope="col" className="px-2 py-2 font-medium">
                    Kind
                  </th>
                  <th scope="col" className="px-2 py-2 font-medium">
                    What
                  </th>
                  <th scope="col" className="px-2 py-2 text-right font-medium">
                    Amount
                  </th>
                  <th scope="col" className="px-2 py-2 text-right font-medium">
                    In {page.data.base_currency}
                  </th>
                </tr>
              </thead>
              <tbody>
                {page.data.rows.length === 0 && (
                  <tr>
                    <td
                      colSpan={5}
                      className="px-2 py-3 text-muted-foreground"
                      data-ui-bridge-id="overview.costs.ledger.empty"
                    >
                      {filterKey === JSON.stringify(NO_FILTER)
                        ? "Nothing recorded yet."
                        : "Nothing matches."}
                    </td>
                  </tr>
                )}
                {page.data.rows.map((row) => (
                  <tr
                    // One recurring cost is a row per period.
                    key={`${row.kind}:${row.id}:${row.date}`}
                    className="border-b border-border/60 align-top"
                  >
                    <td className="whitespace-nowrap px-2 py-1.5">
                      {formatDay(row.date) ?? row.date}
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-muted-foreground">
                      {KIND_LABEL[row.kind]}
                    </td>
                    <td className="px-2 py-1.5 text-foreground">
                      {row.description ||
                        (row.kind === "effort" ? "Time" : "—")}
                      <div className="text-xs text-muted-foreground">
                        {about(row).filter(Boolean).join(" · ")}
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-right tabular-nums">
                      {amountText(row)}
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-right tabular-nums text-muted-foreground">
                      {baseText(row, page.data.base_currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
            <span data-ui-bridge-id="overview.costs.ledger.count">
              {page.data.rows.length} of {page.data.total_rows} shown
              {page.data.total_rows > MAX_CSV_ROWS &&
                `. A download holds the newest ${MAX_CSV_ROWS.toLocaleString()}; choose dates for the rest`}
              .
            </span>
            {page.data.total_rows > page.data.rows.length &&
              (limit < MAX_SHOWN ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={page.refreshing === true}
                  onClick={() =>
                    setLimit((n) => Math.min(n + 4 * PAGE, MAX_SHOWN))
                  }
                  data-ui-bridge-id="overview.costs.ledger.more"
                >
                  Show more
                </Button>
              ) : (
                <span>
                  Choose dates, or download the file, to see the rest.
                </span>
              ))}
          </div>
        </div>
      )}
    </div>
  );
}
