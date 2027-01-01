"use client";

/**
 * Where the money went over the window: by repository or service (scope), or
 * by the provider's SKU, with gross, discount and net kept apart. Gross and
 * discount read "not reported" where the provider does not report them —
 * the net alone is never back-filled into them.
 *
 * Choosing one provider is the drill-down from the chart: its scopes (a
 * GitHub repository, an AWS service) on their own.
 */

import { formatMicros } from "@/components/overview/money";
import { NotAvailable } from "@/components/overview/UnavailableNotes";
import { LoadFailure } from "@/components/overview/LoadFailure";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  UNATTRIBUTED_ID,
  UNATTRIBUTED_NAME,
  breakdownRows,
  formatSpendDay,
} from "../../_lib/spend";
import type { SpendSummary, SpendVendor } from "../../_lib/spend-api";
import type { Loadable } from "../../_hooks/useLoad";
import type { BreakdownBy } from "../../_hooks/useSpend";

const BY_LABEL: Record<BreakdownBy, string> = {
  scope: "repository or service",
  sku: "SKU",
};

const SOURCE_WORD: Record<string, string> = {
  connector: "reported by the provider",
  recurring: "recurring cost on this page",
  manual: "entered on this page",
};

const SELECT =
  "h-9 rounded-md border border-border bg-background px-2 text-sm text-foreground";

function Money({
  micros,
  currency,
  label,
}: {
  micros: number | null;
  currency: string;
  label: string;
}) {
  const text = formatMicros(micros, currency, { maximumFractionDigits: 2 });
  return text === null ? <NotAvailable label={label} /> : <>{text}</>;
}

export function BreakdownTable({
  breakdown,
  vendors,
  by,
  onBy,
  vendor,
  onVendor,
}: {
  breakdown: Loadable<SpendSummary>;
  vendors: readonly SpendVendor[];
  by: BreakdownBy;
  onBy: (by: BreakdownBy) => void;
  vendor: string | null;
  onVendor: (vendor: string | null) => void;
}) {
  const names = new Map<string, string>(vendors.map((v) => [v.id, v.name]));
  names.set(UNATTRIBUTED_ID, UNATTRIBUTED_NAME);
  const id = "overview.costs.spend.breakdown";
  return (
    <div data-ui-bridge-id={id}>
      <div className="mb-4 flex flex-wrap items-center gap-4">
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          Break down by
          <select
            value={by}
            onChange={(e) => onBy(e.target.value as BreakdownBy)}
            className={SELECT}
            data-ui-bridge-id={`${id}.by`}
          >
            <option value="scope">{BY_LABEL.scope}</option>
            <option value="sku">{BY_LABEL.sku}</option>
          </select>
        </label>
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          Provider
          <select
            value={vendor ?? ""}
            onChange={(e) => onVendor(e.target.value || null)}
            className={SELECT}
            data-ui-bridge-id={`${id}.vendor`}
          >
            <option value="">every provider</option>
            {vendors.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
        </label>
      </div>

      {breakdown.state === "loading" && (
        <div className="space-y-2" aria-hidden>
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-11/12" />
          <Skeleton className="h-4 w-10/12" />
        </div>
      )}
      {breakdown.state === "error" && (
        <LoadFailure
          what="the breakdown"
          message={breakdown.message}
          uiBridgeId={`${id}.error`}
          announce={false}
        />
      )}
      {breakdown.state === "ready" && (
        <div
          className={
            breakdown.refreshing ? "opacity-60 transition-opacity" : ""
          }
        >
          <BreakdownBody summary={breakdown.data} names={names} by={by} />
        </div>
      )}
    </div>
  );
}

function BreakdownBody({
  summary,
  names,
  by,
}: {
  summary: SpendSummary;
  names: Map<string, string>;
  by: BreakdownBy;
}) {
  const rows = breakdownRows(summary.series);
  const id = "overview.costs.spend.breakdown";
  const partial = summary.totals.unknown_vendors;
  if (rows.length === 0) {
    return (
      <p
        className="text-sm text-muted-foreground"
        data-ui-bridge-id={`${id}.empty`}
      >
        Nothing was reported between {formatSpendDay(summary.from)} and{" "}
        {formatSpendDay(summary.to)}. That is not the same as nothing spent —
        the sources below say which providers could be read.
      </p>
    );
  }
  return (
    <>
      <Table>
        <TableCaption className="sr-only">
          Spend by {BY_LABEL[by]}, {formatSpendDay(summary.from)} to{" "}
          {formatSpendDay(summary.to)}
        </TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead>Provider</TableHead>
            <TableHead>
              {by === "scope" ? "Repository or service" : "SKU"}
            </TableHead>
            <TableHead className="text-right">Gross</TableHead>
            <TableHead className="text-right">Discount</TableHead>
            <TableHead className="text-right">Net</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow
              key={`${row.ownerId}:${row.key}`}
              data-ui-bridge-id={`${id}.row.${row.ownerId}.${row.key}`}
            >
              <TableCell className="text-muted-foreground">
                {names.get(row.ownerId) ?? row.ownerId}
              </TableCell>
              <TableCell>
                {row.key}
                <span className="ml-2 text-xs text-muted-foreground">
                  {row.sources.map((s) => SOURCE_WORD[s] ?? s).join(", ")}
                </span>
              </TableCell>
              <TableCell className="text-right tabular-nums">
                <Money
                  micros={row.gross}
                  currency={summary.currency}
                  label="not reported"
                />
              </TableCell>
              <TableCell className="text-right tabular-nums">
                <Money
                  micros={row.discount}
                  currency={summary.currency}
                  label="not reported"
                />
              </TableCell>
              <TableCell className="text-right tabular-nums">
                <Money
                  micros={row.net}
                  currency={summary.currency}
                  label="not available"
                />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <p
        className="mt-2 text-xs text-muted-foreground"
        data-ui-bridge-id={`${id}.note`}
      >
        Net is what was billed, in {summary.currency}.
        {partial.length > 0 &&
          ` ${partial.join(", ")}: not known for every day of this window (a day not yet fetched, a bill awaiting its amount, or money in another currency), so this table may leave some of their spend out.`}
      </p>
    </>
  );
}
