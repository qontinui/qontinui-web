"use client";

/**
 * One card per provider: whether its figures can be trusted right now, why
 * not when they cannot, when it was last fetched, where its numbers come
 * from, and its prepaid balance where one is known (a balance, never spend).
 *
 * A provider with no billing API is costed from this page's own ledger — a
 * recurring cost or an entry whose vendor names it — so its card points at
 * the "Recurring costs" section rather than carrying a second form.
 */

import { formatMicros } from "@/components/overview/money";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  formatFetched,
  formatSpendDay,
  isOwnerUnknown,
  statusLabel,
  unavailableSentence,
  vendorOwner,
} from "../../_lib/spend";
import type { SpendSummary, SpendVendor } from "../../_lib/spend-api";
import { SpendStatusBadge } from "./SpendStatusBadge";

/** Where main's "Recurring costs" section is on this page. */
export const RECURRING_SECTION_HREF =
  "#overview.costs.section.recurring-heading";

/** What a card says about how this provider's spend gets here. */
function setupNote(vendor: SpendVendor): string | null {
  if (vendor.connector === null || vendor.status === "manual") {
    return "No billing API is read for this provider. Its spend is what this page records under its name — a recurring cost or an entry.";
  }
  if (vendor.status === "not_linked") {
    return vendor.connector === "google_play_earnings"
      ? "Not linked — optional, only needed once the app earns revenue."
      : "Not linked yet, so nothing is read from this provider. Fixed fees can still be recorded as recurring costs.";
  }
  return null;
}

function SourceCard({
  vendor,
  currency,
}: {
  vendor: SpendVendor;
  currency: string;
}) {
  const id = `overview.costs.spend.source.${vendor.id}`;
  const owner = vendorOwner(vendor);
  const status = statusLabel(vendor.status);
  const unknown = isOwnerUnknown(vendor);
  const note = setupNote(vendor);
  const balance = formatMicros(vendor.balance_micros, currency, {
    maximumFractionDigits: 2,
  });
  const fetched = formatFetched(vendor.last_ok_at);
  return (
    <li className="min-w-0" data-ui-bridge-id={id} data-status={vendor.status}>
      <Card className="h-full gap-3 py-4">
        <CardHeader className="grid-cols-[1fr_auto] px-4">
          <div className="min-w-0">
            <CardTitle className="truncate text-[15px] font-medium">
              {vendor.name}
            </CardTitle>
            <CardDescription className="text-xs">
              {vendor.category}
            </CardDescription>
          </div>
          <SpendStatusBadge
            label={status.label}
            tone={status.tone}
            uiBridgeId={`${id}.status`}
          />
        </CardHeader>
        <CardContent className="space-y-2 px-4 text-sm">
          {unknown && (
            <p
              className="text-foreground"
              data-ui-bridge-id={`${id}.unavailable`}
            >
              {unavailableSentence(owner)}
            </p>
          )}
          {!unknown && vendor.status_reason && (
            <p className="text-muted-foreground">{vendor.status_reason}</p>
          )}
          {note && (
            <p className="text-muted-foreground">
              {note}{" "}
              <a
                href={RECURRING_SECTION_HREF}
                className="text-primary underline-offset-4 hover:underline"
                data-ui-bridge-id={`${id}.recurring-link`}
              >
                Recurring costs
              </a>
            </p>
          )}
          <dl className="space-y-1 text-xs text-muted-foreground">
            {vendor.connector !== null && (
              <div>
                <dt className="inline">Last fetched: </dt>
                <dd className="inline text-foreground">{fetched ?? "never"}</dd>
              </div>
            )}
            {vendor.newest_complete_day && (
              <div>
                <dt className="inline">Complete through: </dt>
                <dd className="inline text-foreground">
                  {formatSpendDay(vendor.newest_complete_day)}
                </dd>
              </div>
            )}
            {vendor.provenance && (
              <div data-ui-bridge-id={`${id}.provenance`}>
                <dt className="sr-only">Source</dt>
                <dd>{vendor.provenance}</dd>
              </div>
            )}
            {balance !== null && (
              <div data-ui-bridge-id={`${id}.balance`}>
                <dt className="inline">Prepaid balance: </dt>
                <dd className="inline text-foreground">
                  {balance}{" "}
                  <span className="text-muted-foreground">
                    (a balance, not spend)
                  </span>
                </dd>
              </div>
            )}
          </dl>
        </CardContent>
      </Card>
    </li>
  );
}

export function SourcesStrip({ summary }: { summary: SpendSummary }) {
  const u = summary.unattributed;
  if (summary.vendors.length === 0) {
    return (
      <p
        className="text-[15px] text-muted-foreground"
        data-ui-bridge-id="overview.costs.spend.sources.empty"
      >
        No providers are set up for this project yet, so nothing is read from
        one — which is not the same as nothing spent.
      </p>
    );
  }
  return (
    <div data-ui-bridge-id="overview.costs.spend.sources">
      <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {summary.vendors.map((v) => (
          <SourceCard key={v.id} vendor={v} currency={summary.currency} />
        ))}
      </ul>
      {u?.status_reason && (
        <p
          className="mt-3 text-sm text-muted-foreground"
          data-ui-bridge-id="overview.costs.spend.sources.unattributed"
        >
          Costs on this page that name no provider: {u.status_reason}.
        </p>
      )}
    </div>
  );
}
