"use client";

/**
 * The provider-reported headline figures — this month so far, today so far,
 * yesterday, last month — and, for each vendor with a ceiling, a
 * month-to-date meter against it.
 *
 * Each figure adds the owners' amounts: every vendor's, plus the Costs-page
 * money that names no vendor. One whose figure is not available adds nothing
 * and the figure says so: "at least $X (GitHub not available)", never a bare
 * total. Each figure names where its numbers came from.
 */

import { formatMicros } from "@/components/overview/money";
import { Progress } from "@/components/ui/progress";
import {
  GAP_WORDS,
  combineFigure,
  combinedText,
  isOwnerUnknown,
  meterTone,
  monthKey,
  provenanceLine,
  spendOwners,
  unavailableSentence,
  type OwnerFigure,
  type SpendOwner,
} from "../../_lib/spend";
import type { SpendSummary, SpendVendor } from "../../_lib/spend-api";

const FIGURES: { figure: OwnerFigure; label: string; id: string }[] = [
  { figure: "month_to_date_micros", label: "This month so far", id: "mtd" },
  { figure: "today_micros", label: "Today so far", id: "today" },
  { figure: "yesterday_micros", label: "Yesterday", id: "yesterday" },
  { figure: "last_month_micros", label: "Last month", id: "last-month" },
];

function missingReason(owner: SpendOwner): string {
  if (isOwnerUnknown(owner) || owner.status === "not_linked")
    return `${owner.name}: ${unavailableSentence(owner)}`;
  if (owner.status_reason) return `${owner.name}: ${owner.status_reason}`;
  if (owner.awaiting_amount_days.length > 0)
    return `${owner.name}: ${GAP_WORDS.awaiting_amount} on the Costs page`;
  return `${owner.name}: no figure reported for this period`;
}

function Figure({
  summary,
  owners,
  figure,
  label,
  uiBridgeId,
}: {
  summary: SpendSummary;
  owners: SpendOwner[];
  figure: OwnerFigure;
  label: string;
  uiBridgeId: string;
}) {
  const combined = combineFigure(owners, figure);
  const { text, partial } = combinedText(combined, summary.currency);
  const provenance = provenanceLine(combined);
  return (
    <div data-ui-bridge-id={uiBridgeId} data-partial={partial || undefined}>
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd
        className="mt-1 font-[family-name:var(--font-overview-serif)] text-xl leading-tight text-foreground sm:text-2xl"
        data-ui-bridge-id={`${uiBridgeId}.value`}
      >
        {text ?? (
          <span className="text-lg text-muted-foreground">Not available</span>
        )}
      </dd>
      {/* A <dl> group holds only <dt>/<dd>: the notes are a second <dd>. */}
      <dd className="mt-1 space-y-1 text-xs leading-relaxed text-muted-foreground">
        {provenance && (
          <p data-ui-bridge-id={`${uiBridgeId}.provenance`}>{provenance}</p>
        )}
        {combined.missing.length > 0 && (
          <ul
            className="space-y-0.5"
            data-ui-bridge-id={`${uiBridgeId}.missing`}
          >
            {combined.missing.map((o) => (
              <li key={o.id}>{missingReason(o)}</li>
            ))}
          </ul>
        )}
      </dd>
    </div>
  );
}

const METER_VARIANT = {
  normal: "default",
  warning: "warning",
  over: "error",
} as const;

const METER_WORD = {
  normal: "Within the ceiling",
  warning: "Past a warning threshold",
  over: "At or over the ceiling",
} as const;

function CeilingMeter({
  vendor,
  owner,
  summary,
}: {
  vendor: SpendVendor;
  owner: SpendOwner;
  summary: SpendSummary;
}) {
  const id = `overview.costs.meter.${vendor.id}`;
  const ceiling = formatMicros(vendor.ceiling_micros, summary.currency);
  // The server's basis is the rule's own filtered, connector-reported month
  // to date; it is `null` exactly when the percentage is (an unknown month
  // to date). Nothing is substituted for it.
  const spent = formatMicros(vendor.ceiling_basis_micros, summary.currency, {
    maximumFractionDigits: 2,
  });
  const pct = vendor.ceiling_pct;
  if (spent === null || pct === null) {
    const mtd = formatMicros(vendor.month_to_date_micros, summary.currency, {
      maximumFractionDigits: 2,
    });
    if (mtd !== null) {
      // The month to date is known; only its share of the ceiling was not
      // reported. That is not "not available" — say what is known.
      return (
        <div data-ui-bridge-id={id}>
          <p
            className="text-sm text-foreground"
            data-ui-bridge-id={`${id}.text`}
          >
            {vendor.name}: {mtd} this month — ceiling {ceiling}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            The share of the ceiling was not reported, so no meter is drawn.
          </p>
        </div>
      );
    }
    return (
      <div data-ui-bridge-id={id}>
        <p className="text-sm text-foreground">
          {vendor.name} — ceiling {ceiling}
        </p>
        <p
          className="mt-1 text-xs text-muted-foreground"
          data-ui-bridge-id={`${id}.unavailable`}
        >
          {unavailableSentence(owner)}. No meter is drawn while the month to
          date is not known.
        </p>
      </div>
    );
  }
  const tone = meterTone(vendor, summary.alerts, monthKey(summary.to));
  return (
    <div data-ui-bridge-id={id} data-tone={tone}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-sm text-foreground" data-ui-bridge-id={`${id}.text`}>
          {vendor.name}: {spent} counted against the {ceiling} ceiling this
          month
        </p>
        <p className="text-sm tabular-nums text-foreground">
          {Math.round(pct)}%
        </p>
      </div>
      <Progress
        role="meter"
        aria-label={`${vendor.name} month to date against its ceiling`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.min(pct, 100)}
        aria-valuetext={`${Math.round(pct)}% of the ceiling — ${METER_WORD[tone]}`}
        value={pct}
        variant={METER_VARIANT[tone]}
        className="mt-1.5 h-2"
      />
      <p className="mt-1 text-xs text-muted-foreground">
        {[
          `${METER_WORD[tone]}.`,
          vendor.provenance,
          isOwnerUnknown(owner) ? `${unavailableSentence(owner)}.` : null,
        ]
          .filter(Boolean)
          .join(" ")}
      </p>
    </div>
  );
}

export function SpendFigures({ summary }: { summary: SpendSummary }) {
  const owners = spendOwners(summary);
  const withCeiling = summary.vendors.filter((v) => v.ceiling_micros !== null);
  return (
    <div className="space-y-8">
      <dl className="grid gap-8 sm:grid-cols-2 lg:grid-cols-4">
        {FIGURES.map((f) => (
          <Figure
            key={f.id}
            summary={summary}
            owners={owners}
            figure={f.figure}
            label={f.label}
            uiBridgeId={`overview.costs.spend.figure.${f.id}`}
          />
        ))}
      </dl>
      {withCeiling.length > 0 && (
        <div
          className="space-y-5"
          data-ui-bridge-id="overview.costs.spend.meters"
        >
          {withCeiling.map((v) => (
            <CeilingMeter
              key={v.id}
              vendor={v}
              owner={owners.find((o) => o.id === v.id)!}
              summary={summary}
            />
          ))}
        </div>
      )}
    </div>
  );
}
