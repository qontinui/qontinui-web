"use client";

import { useId, useMemo, useRef, useState } from "react";
import {
  NAVIGATION_ONLY_PROPS,
  Provenance,
  usePresentationMode,
} from "@/components/presentation";
import { useUIElement } from "@qontinui/ui-bridge/react";
import { cn } from "@/lib/utils";
import { useAgeLimit } from "../_hooks/useAgeLimit";
import { useProbeRead } from "../_hooks/useProbeRead";
import { useTwinCatalog } from "../_hooks/useTwinCatalog";
import { useTwinWords } from "../_hooks/useTwinWords";
import { probeUnread } from "../_lib/probe-read";
import { summarize, unlistedDeclaredProbes } from "../_lib/resolve";
import {
  COUNT_FILLS,
  presentStatus,
  upperFirst,
} from "../_lib/status-presentation";
import type { ResolvedSubspace } from "../_lib/types";
import { UnknownBadge } from "./FidelityFigures";
import { SubspaceCell } from "./SubspaceCell";
import { SubspaceDetail } from "./SubspaceDetail";
import { SubspaceNameStatus } from "./SubspaceNameStatus";
import {
  CoordUnreachableBanner,
  TwinAccessRestricted,
} from "./TwinProbeNotices";

function Gauge({
  value,
  total,
  label,
  labelClassName,
  barClassName,
  pending = false,
  unknown = null,
  testId,
}: {
  value: number;
  total: number;
  label: string;
  /** Lets a long label wrap rather than take a row of the strip for itself. */
  labelClassName?: string;
  /** The fill: `COUNT_FILLS.live` for probe answers, `.claim` for claims. */
  barClassName: string;
  /** The count has no verdict yet (its probe is in flight). */
  pending?: boolean;
  /**
   * Why the count has no reading at all (`probeUnread`), or `null`. Then it
   * is a labelled UNKNOWN with the reason, and no bar: an empty bar would
   * read as a measured zero.
   */
  unknown?: string | null;
  testId: string;
}) {
  const words = useTwinWords();
  if (unknown !== null) {
    return (
      <div
        data-testid={testId}
        data-reading="unknown"
        className="flex max-w-sm flex-col gap-1"
      >
        <div className="flex flex-wrap items-baseline gap-2">
          <UnknownBadge />
          <span className="text-sm text-muted-foreground">{label}</span>
        </div>
        <p className="text-xs text-muted-foreground">{upperFirst(unknown)}.</p>
      </div>
    );
  }
  const pct = !pending && total > 0 ? Math.round((value / total) * 100) : 0;
  return (
    <div data-testid={testId} className="flex flex-col gap-1">
      <div className="flex items-baseline gap-2">
        {pending ? (
          <span className="text-base text-muted-foreground">
            {words.matrix.probing}
          </span>
        ) : (
          <span className="text-2xl font-semibold tabular-nums">
            {value}
            <span className="text-base text-muted-foreground">/{total}</span>
          </span>
        )}
        <span className={cn("text-sm text-muted-foreground", labelClassName)}>
          {label}
        </span>
      </div>
      <div className="h-1.5 w-48 overflow-hidden rounded-full bg-muted">
        <div
          data-slot="gauge-fill"
          className={cn("h-full rounded-full transition-all", barClassName)}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

/** One part the live count leaves out; a press opens its reading. */
function NotRespondingButton({
  row,
  onSelect,
}: {
  row: ResolvedSubspace;
  onSelect: (row: ResolvedSubspace) => void;
}) {
  const words = useTwinWords();
  const id = `digital-twin-not-responding-${row.id}`;
  const { ref } = useUIElement({
    id,
    label: `Digital Twin part not responding: ${row.id}`,
    type: "button",
  });
  return (
    <button
      ref={ref}
      type="button"
      {...NAVIGATION_ONLY_PROPS}
      data-testid={id}
      title={presentStatus(row, words).meaning}
      onClick={() => onSelect(row)}
      className="flex max-w-full items-center gap-1.5 rounded px-1 text-left text-sm hover:bg-accent/50"
    >
      <SubspaceNameStatus row={row} />
    </button>
  );
}

/**
 * The parts the live gauge's count leaves out, by name and status, from the
 * function that counts them (`summarize`). Nothing when none is left out: the
 * gauge's two numbers are then equal.
 */
function NotResponding({
  rows,
  pending,
  onSelect,
}: {
  rows: readonly ResolvedSubspace[];
  /** The probe is in flight, so no part has a verdict yet. */
  pending: boolean;
  onSelect: (row: ResolvedSubspace) => void;
}) {
  const labelId = useId();
  const { matrix: words } = useTwinWords();
  if (!pending && rows.length === 0) return null;
  return (
    <div
      role="group"
      aria-labelledby={labelId}
      data-testid="digital-twin-gauge-not-responding"
      className="flex max-w-full flex-wrap items-center gap-x-3 text-sm"
    >
      <span id={labelId} className="text-muted-foreground">
        {words.notResponding}
        {pending && ` ${words.probing}`}
      </span>
      {!pending &&
        rows.map((row) => (
          <NotRespondingButton key={row.id} row={row} onSelect={onSelect} />
        ))}
    </div>
  );
}

/**
 * The Completeness tab's matrix: the gauge strip, then every sub-space as a
 * cell, by tier. The strip answers "is anything not responding, and what?"
 * without a press: it names each part its live count leaves out, and dates
 * the answer it counts. Most cells lie below the first screen; the page's
 * "All parts" index (`SubspaceIndex`) reaches every one of them by name.
 */
export function CoverageMatrix() {
  const { presenting } = usePresentationMode();
  const words = useTwinWords();
  // The probe joined with coord's declaration of what the twin probes (a row
  // coord declares is live and one it does not is not), with the one rule
  // for when it holds no reading that the Twin map and Lifecycle apply too.
  const probe = useProbeRead();
  const { rows } = probe;
  const { data: catalog } = useTwinCatalog();
  const ageLimit = useAgeLimit();
  // The open drawer's sub-space, kept by id so the drawer is handed the
  // probe's CURRENT row for it and moves when the probe does. The row object
  // as it was clicked would keep the status it had then: "Probing…" after the
  // probe has answered, UNKNOWN after coord has recovered.
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected =
    selectedId === null
      ? null
      : (rows.find((r) => r.id === selectedId) ?? null);
  const select = (row: ResolvedSubspace) => setSelectedId(row.id);
  // Takes the focus when a drawer closes whose opener has gone: a part named
  // under "Not responding" may answer again while its drawer is open.
  const stripRef = useRef<HTMLDivElement>(null);

  const summary = useMemo(() => summarize(rows), [rows]);
  const unlisted = useMemo(() => unlistedDeclaredProbes(catalog), [catalog]);
  // No reading at all: the live gauge is UNKNOWN, never a count of stand-ins.
  const silence = probeUnread(probe, words);
  // An outsider reads the live count as the whole twin's, so their words say
  // how many parts it leaves out by design.
  const notLive =
    silence === null && summary.pending === 0
      ? words.matrix.notReadLive(
          summary.total - summary.snapshotTotal,
          summary.total
        )
      : "";
  // The presented labels are longer: wrapped, the strip keeps its one row.
  const labelClassName = presenting ? "max-w-xs leading-4" : undefined;
  const unlistedLine = words.matrix.unlisted(unlisted);

  const tiers: (1 | 2 | 3)[] = [1, 2, 3];

  // The whole-view notice only when EVERY probe was refused; a single refused
  // sub-space renders as its own `restricted` cell. Handed the probe so a
  // refusal kept after a failed refresh names that failure and its read date.
  if (probe.restricted) return <TwinAccessRestricted probe={probe} />;

  return (
    <div className="space-y-4">
      {/* Above the gauges and the cells: "below" in its words covers both. */}
      <CoordUnreachableBanner probe={probe} />

      <div
        ref={stripRef}
        role="group"
        aria-label={words.matrix.countsLabel}
        tabIndex={-1}
        data-testid="digital-twin-gauges"
        className="flex flex-wrap items-end gap-x-8 gap-y-2 rounded-lg border border-border bg-card px-4 py-3"
      >
        <Gauge
          testId="digital-twin-gauge-live"
          value={summary.responding}
          total={summary.graded}
          pending={summary.pending > 0}
          unknown={silence?.reason ?? null}
          label={`${words.matrix.live}${notLive}`}
          labelClassName={labelClassName}
          barClassName={COUNT_FILLS.live}
        />
        {/* A static count over the checked-in manifest — never a probe, so
            it fills with the claim colour, not the live green. */}
        <Gauge
          testId="digital-twin-gauge-built"
          value={summary.built}
          total={summary.total}
          label={words.matrix.built}
          labelClassName={labelClassName}
          barClassName={COUNT_FILLS.claim}
        />
        {/* No row is served or restricted while the probe holds no
            reading (every live row is `unknown`), so these never count
            stand-ins. */}
        {(summary.served > 0 || summary.restricted > 0) && (
          <p
            data-testid="digital-twin-gauge-notes"
            // The refusal's meaning only beside a refusal: with none counted
            // it would explain a number that is not there.
            title={
              summary.restricted > 0
                ? words.matrix.restrictedMeaning
                : undefined
            }
            className="text-xs text-muted-foreground"
          >
            {words.matrix.outsideCount(summary.served, summary.restricted)}
          </p>
        )}
        {/* The live gauge's source and age: when the answer shown was read,
            or, for an UNKNOWN one, the attempt that left it so. The built
            gauge is the checked-in manifest, so it has no as-of to show. */}
        <Provenance
          source={words.sources.probe}
          asOf={silence ? silence.asOf : probe.asOf}
          persistent={silence !== null || probe.asOf !== null}
        />
        {silence === null && (
          <NotResponding
            rows={summary.notResponding}
            pending={summary.pending > 0}
            onSelect={select}
          />
        )}
      </div>

      {unlisted.length > 0 && (
        <p
          data-testid="digital-twin-unlisted-probes"
          className="rounded-md border border-dashed border-border p-3 text-xs text-muted-foreground"
        >
          {unlistedLine.before}
          {unlistedLine.code && <code>{unlistedLine.code}</code>}
          {unlistedLine.after}
        </p>
      )}

      {tiers.map((tier) => {
        const tierRows = rows.filter((r) => r.tier === tier);
        if (tierRows.length === 0) return null;
        return (
          <section key={tier} className="space-y-2">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              {words.matrix.tiers[tier]}
            </h2>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {tierRows.map((row) => (
                <SubspaceCell
                  key={row.id}
                  row={row}
                  onSelect={select}
                  ageLimit={ageLimit}
                  descriptionClassName="line-clamp-3 2xl:line-clamp-2"
                />
              ))}
            </div>
          </section>
        );
      })}

      <SubspaceDetail
        row={selected}
        probe={probe}
        onOpenChange={(open) => {
          if (!open) setSelectedId(null);
        }}
        fallbackFocusRef={stripRef}
      />
    </div>
  );
}
