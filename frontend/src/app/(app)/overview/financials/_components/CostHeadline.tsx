"use client";

/**
 * The facts a reader opens the Costs page for: what the project has spent,
 * what it spent this month, what is paid for and not yet here, and which
 * bills still need their amount.
 *
 * Every figure is the server's (`GET /overview/costs/summary`), one line per
 * currency — currencies are never added together. Below them, and never in
 * their place, one total in the base currency at the rates the project
 * entered. A total that leaves something out (a bill whose amount is not
 * known, a currency with no rate) says so, rather than reading as complete.
 */

import { formatDecimal, formatMicros } from "@/components/overview/money";
import type { CostSummary, CurrencyTotals } from "../../_lib/costs-api";
import { rateText } from "../../_lib/fx";
import { formatDay } from "../../_lib/timeline";

function Fact({
  label,
  lines,
  detail,
  uiBridgeId,
}: {
  label: string;
  lines: string[];
  detail?: string | null;
  uiBridgeId: string;
}) {
  return (
    <div data-ui-bridge-id={uiBridgeId}>
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="mt-1 font-[family-name:var(--font-overview-serif)] text-xl leading-tight text-foreground sm:text-2xl">
        {lines.map((line) => (
          <div key={line}>{line}</div>
        ))}
      </dd>
      {detail && (
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          {detail}
        </p>
      )}
    </div>
  );
}

function amounts(
  currencies: CurrencyTotals[],
  pick: (t: CurrencyTotals) => number,
  none: string
): string[] {
  const lines = currencies
    .filter((t) => pick(t) !== 0)
    .map(
      (t) => formatMicros(pick(t), t.currency, { maximumFractionDigits: 2 })!
    );
  return lines.length > 0 ? lines : [none];
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

const WHOLE_CENTS = { maximumFractionDigits: 2 };

/** Why each currency is left out: none entered, or one that can't be read. */
function noRate(missing: NonNullable<CostSummary["missing_rates"]>): string {
  const of = (unreadable: boolean) =>
    missing
      .filter((m) => (m.reason === "unreadable_rate") === unreadable)
      .map((m) => m.currency)
      .join(", ");
  const none = of(false);
  const unreadable = of(true);
  return [
    none && `there is no exchange rate for ${none} yet`,
    unreadable && `the exchange rate for ${unreadable} can’t be read`,
  ]
    .filter(Boolean)
    .join(" and ");
}

/** One total across currencies and logged time. Absent when it would only
 *  repeat the figure above it. */
function converted(summary: CostSummary): string | null {
  const { base, base_currency: code, missing_rates: missing = [] } = summary;
  if (base === undefined) return null;
  const why = noRate(missing);
  if (base === null)
    return why
      ? `${why[0]!.toUpperCase()}${why.slice(1)}, so there is no total in ${code}.`
      : null;
  if (base.rates.length === 0 && missing.length === 0 && !base.labour_micros)
    return null;
  const total = formatMicros(base.total_micros, code, WHOLE_CENTS);
  const rates = base.rates
    .map((r) =>
      rateText(
        { currency: r.currency, rate: r.rate, asOf: r.as_of },
        code,
        formatDay
      )
    )
    .join(", ");
  return [
    `${total} in all${base.labour_micros ? ", with logged time" : ""}${
      rates ? `, at your exchange rates: ${rates}` : ""
    }.`,
    why && `Leaves out ${missing.map((m) => m.currency).join(", ")}: ${why}.`,
  ]
    .filter(Boolean)
    .join(" ");
}

function logged(labour: CostSummary["labour"]): string | null {
  if (!labour || Number(labour.hours) === 0) return null;
  const costs = labour.costs
    .map((c) => formatMicros(c.amount_micros, c.currency, WHOLE_CENTS))
    .join(" + ");
  const unpriced = labour.unpriced_entries;
  return [
    `Time logged: ${formatDecimal(labour.hours)} hours, ${formatDecimal(labour.person_days, 1)} days of one person${
      costs ? `, costing ${costs}` : ""
    }.`,
    unpriced > 0 &&
      `Leaves out the cost of ${plural(unpriced, "entry", "entries")} with no day rate.`,
  ]
    .filter(Boolean)
    .join(" ");
}

export function CostHeadline({ summary }: { summary: CostSummary }) {
  const scheduled = summary.currencies.some((t) => t.scheduled_micros !== 0);
  const missing = summary.awaiting_amount_count;
  const spentDetail = [
    scheduled
      ? "Includes subscriptions that fell due and were not entered separately."
      : null,
    missing > 0
      ? `Leaves out ${plural(missing, "bill", "bills")} whose amount is not entered yet.`
      : null,
  ]
    .filter(Boolean)
    .join(" ");

  const inBase = converted(summary);
  const time = logged(summary.labour);

  return (
    <section data-ui-bridge-id="overview.costs.header">
      <dl className="grid gap-8 sm:grid-cols-2 lg:grid-cols-4">
        <Fact
          label="Spent to date"
          lines={amounts(
            summary.currencies,
            (t) => t.spent_to_date_micros,
            "Nothing yet"
          )}
          detail={spentDetail || null}
          uiBridgeId="overview.costs.header.spent"
        />
        <Fact
          label="This month"
          lines={amounts(
            summary.currencies,
            (t) => t.this_month_micros,
            "Nothing yet"
          )}
          uiBridgeId="overview.costs.header.month"
        />
        <Fact
          label="Still to arrive"
          lines={[
            summary.awaiting_delivery_count === 0
              ? "Nothing"
              : plural(summary.awaiting_delivery_count, "item", "items"),
          ]}
          detail={
            summary.awaiting_delivery_count > 0
              ? `Paid: ${amounts(summary.currencies, (t) => t.awaiting_delivery_micros, "—").join(" + ")}`
              : null
          }
          uiBridgeId="overview.costs.header.delivery"
        />
        <Fact
          label="Bills to enter"
          lines={[missing === 0 ? "None" : plural(missing, "bill", "bills")]}
          detail={
            missing > 0
              ? "Recurring costs that vary — enter each period's amount below."
              : null
          }
          uiBridgeId="overview.costs.header.bills"
        />
      </dl>
      {(inBase || time) && (
        <div className="mt-6 space-y-1 text-sm leading-relaxed text-foreground">
          {inBase && (
            <p data-ui-bridge-id="overview.costs.header.converted">{inBase}</p>
          )}
          {time && <p data-ui-bridge-id="overview.costs.header.time">{time}</p>}
        </div>
      )}
    </section>
  );
}
