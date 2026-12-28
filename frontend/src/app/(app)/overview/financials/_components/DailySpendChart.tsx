"use client";

/**
 * Daily spend, stacked by owner (each vendor, and the Costs-page money that
 * names none), for the summary's window — the last 60 days. A day whose
 * amount is not known is a GAP in that owner's stack — the value is `null`,
 * which draws no segment — never a $0 segment; the tooltip and the table say
 * why ("no data reported", "a bill awaiting its amount", "money in another
 * currency").
 *
 * The same numbers are available as a table (folded away), so identity never
 * rests on colour alone. Colours are the console's categorical slots
 * (`chartCategorical`) in fixed order; owners past the last slot fold into
 * one neutral "Other" series rather than a generated hue.
 */

import { useMemo } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { formatMicros } from "@/components/overview/money";
import { NotAvailable } from "@/components/overview/UnavailableNotes";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { chartCategorical, colors } from "@/config/theme";
import {
  GAP_WORDS,
  dailyBars,
  formatShortDay,
  formatSpendDay,
  spendOwners,
  type DailyBar,
  type DayGap,
  type SpendOwner,
} from "../../_lib/spend";
import type { SpendSummary } from "../../_lib/spend-api";

const OTHER = "__other__";

export interface ChartSeries {
  key: string;
  name: string;
  color: string;
  /** Owner ids drawn under this series ("Other" holds several). */
  ownerIds: string[];
}

/**
 * The series drawn, in a fixed colour order by owner name so an owner keeps
 * its colour as others come and go. Only owners with a known amount in the
 * window are drawn. Past the categorical slots, the smallest fold into one
 * "Other" series.
 */
export function chartSeries(
  owners: readonly SpendOwner[],
  bars: readonly DailyBar[]
): ChartSeries[] {
  const totals = new Map<string, number>();
  for (const bar of bars) {
    for (const [id, value] of Object.entries(bar.values)) {
      if (value !== null) totals.set(id, (totals.get(id) ?? 0) + value);
    }
  }
  const drawn = owners.filter((o) => totals.has(o.id));
  const slots = chartCategorical.length;
  let kept = drawn;
  let folded: SpendOwner[] = [];
  if (drawn.length > slots) {
    const bySize = [...drawn].sort(
      (a, b) => (totals.get(b.id) ?? 0) - (totals.get(a.id) ?? 0)
    );
    kept = bySize.slice(0, slots - 1);
    folded = bySize.slice(slots - 1);
  }
  const series: ChartSeries[] = [...kept]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((o, i) => ({
      key: o.id,
      name: o.name,
      color: chartCategorical[i] ?? colors.text.tertiary,
      ownerIds: [o.id],
    }));
  if (folded.length > 0) {
    series.push({
      key: OTHER,
      name: `Other (${folded.map((o) => o.name).join(", ")})`,
      color: colors.text.tertiary,
      ownerIds: folded.map((o) => o.id),
    });
  }
  return series;
}

interface Cell {
  /** In currency units; `null` when any owner under the series is unknown
   *  for the day and none is known, or the series has no amount at all. */
  value: number | null;
  /** Why some or all of the cell is not known. */
  gaps: DayGap[];
}

type ChartRow = { day: string; hasData: boolean } & Record<
  string,
  number | null | string | boolean
>;

function cellOf(bar: DailyBar, s: ChartSeries): Cell {
  let sum: number | null = null;
  const gaps: DayGap[] = [];
  for (const id of s.ownerIds) {
    const value = bar.values[id];
    if (value !== null && value !== undefined) sum = (sum ?? 0) + value;
    const gap = bar.gaps[id];
    if (gap && !gaps.includes(gap)) gaps.push(gap);
  }
  return { value: sum, gaps };
}

function toRows(bars: readonly DailyBar[], series: readonly ChartSeries[]) {
  return bars.map((bar) => {
    const row: ChartRow = { day: bar.day, hasData: bar.hasData };
    for (const s of series) {
      // `null`, not 0: recharts draws no segment for it — a gap.
      row[s.key] = cellOf(bar, s).value;
    }
    return row;
  });
}

function money(units: number | null, currency: string): string | null {
  return units === null
    ? null
    : formatMicros(Math.round(units * 1_000_000), currency, {
        maximumFractionDigits: 2,
      });
}

/** "$3.20", "at least $3.20 (a bill awaiting its amount)", or null. */
function cellText(cell: Cell, currency: string): string | null {
  const amount = money(cell.value, currency);
  if (amount === null) return null;
  if (cell.gaps.length === 0) return amount;
  return `at least ${amount} (${cell.gaps.map((g) => GAP_WORDS[g]).join("; ")})`;
}

function ChartTooltip({
  active,
  label,
  bars,
  series,
  currency,
}: {
  active?: boolean;
  label?: string | number;
  bars: Map<string, DailyBar>;
  series: readonly ChartSeries[];
  currency: string;
}) {
  const bar = bars.get(String(label ?? ""));
  if (!active || !bar) return null;
  return (
    <div className="rounded-md border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md">
      <p className="mb-1 font-medium">{formatSpendDay(bar.day)}</p>
      {!bar.hasData ? (
        <p className="text-muted-foreground">No amount known for this day</p>
      ) : null}
      <ul className="space-y-0.5">
        {series.map((s) => {
          const cell = cellOf(bar, s);
          return (
            <li key={s.key} className="flex items-center gap-2">
              <span
                aria-hidden
                className="inline-block h-2 w-2 rounded-sm"
                style={{ background: s.color }}
              />
              <span>{s.name}</span>
              <span className="ml-auto pl-3 tabular-nums">
                {cellText(cell, currency) ??
                  cell.gaps.map((g) => GAP_WORDS[g]).join("; ")}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function DailySpendChart({ summary }: { summary: SpendSummary }) {
  const owners = useMemo(() => spendOwners(summary), [summary]);
  const bars = useMemo(
    () => dailyBars(summary.series, owners, summary.from, summary.to),
    [summary, owners]
  );
  const byDay = useMemo(() => new Map(bars.map((b) => [b.day, b])), [bars]);
  const series = useMemo(() => chartSeries(owners, bars), [owners, bars]);
  const rows = useMemo(() => toRows(bars, series), [bars, series]);
  const gapDays = bars.filter((b) => !b.hasData).length;

  if (series.length === 0) {
    return (
      <p
        className="text-[15px] text-muted-foreground"
        data-ui-bridge-id="overview.costs.spend.daily.empty"
      >
        No daily amount is known between {formatSpendDay(summary.from)} and{" "}
        {formatSpendDay(summary.to)}. That is not a $0 period — the sources
        below say why.
      </p>
    );
  }

  return (
    <div data-ui-bridge-id="overview.costs.spend.daily">
      <div
        className="h-72 w-full"
        role="img"
        aria-label={`Daily spend by provider, ${formatSpendDay(summary.from)} to ${formatSpendDay(summary.to)}`}
      >
        <ResponsiveContainer width="100%" height="100%">
          <BarChart
            data={rows}
            margin={{ top: 8, right: 8, bottom: 0, left: 0 }}
          >
            <CartesianGrid
              vertical={false}
              stroke="var(--border)"
              strokeOpacity={0.5}
            />
            <XAxis
              dataKey="day"
              tickFormatter={formatShortDay}
              tick={{ fontSize: 12, fill: "var(--muted-foreground)" }}
              tickLine={false}
              axisLine={{ stroke: "var(--border)" }}
              minTickGap={24}
            />
            <YAxis
              tickFormatter={(v: number) =>
                money(v, summary.currency) ?? String(v)
              }
              tick={{ fontSize: 12, fill: "var(--muted-foreground)" }}
              tickLine={false}
              axisLine={false}
              width={72}
            />
            <Tooltip
              cursor={{ fill: "var(--muted)", opacity: 0.4 }}
              content={
                <ChartTooltip
                  bars={byDay}
                  series={series}
                  currency={summary.currency}
                />
              }
            />
            <Legend
              wrapperStyle={{ fontSize: 12, color: "var(--foreground)" }}
              iconType="square"
            />
            {series.map((s, i) => (
              <Bar
                key={s.key}
                dataKey={s.key}
                name={s.name}
                stackId="spend"
                fill={s.color}
                stroke="var(--background)"
                strokeWidth={1}
                radius={i === series.length - 1 ? [3, 3, 0, 0] : 0}
                isAnimationActive={false}
              />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
      {gapDays > 0 && (
        <p
          className="mt-2 text-xs text-muted-foreground"
          data-ui-bridge-id="overview.costs.spend.daily.gaps"
        >
          {gapDays === 1 ? "One day has" : `${gapDays} days have`} no known
          amount and {gapDays === 1 ? "is" : "are"} left empty — not counted as
          $0.
        </p>
      )}
      <details
        className="mt-3 text-sm"
        data-ui-bridge-id="overview.costs.spend.daily.table"
      >
        <summary className="inline-block cursor-pointer select-none rounded-sm py-1.5 text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          Show as a table
        </summary>
        <div className="mt-2 max-h-80 overflow-auto">
          <Table className="text-xs">
            <TableHeader>
              <TableRow>
                <TableHead>Day</TableHead>
                {series.map((s) => (
                  <TableHead key={s.key} className="text-right">
                    {s.name}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {bars.map((bar) => (
                <TableRow key={bar.day}>
                  <TableCell>{formatSpendDay(bar.day)}</TableCell>
                  {series.map((s) => {
                    const cell = cellOf(bar, s);
                    const text = cellText(cell, summary.currency);
                    return (
                      <TableCell
                        key={s.key}
                        className="text-right tabular-nums"
                      >
                        {text ?? (
                          <NotAvailable
                            label={cell.gaps
                              .map((g) => GAP_WORDS[g])
                              .join("; ")}
                          />
                        )}
                      </TableCell>
                    );
                  })}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </details>
    </div>
  );
}
