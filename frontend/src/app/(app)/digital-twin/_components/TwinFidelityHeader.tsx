"use client";

import { Gauge, Lock } from "lucide-react";
import { Provenance, usePresentationMode } from "@/components/presentation";
import { useSubspaceRaw } from "../_hooks/useSubspaceRaw";
import { formatRatio } from "../_lib/status-presentation";
import {
  FIDELITY_SOURCE,
  SELF_CHECK_INTERNAL_REASON,
  partName,
} from "../_lib/twin-aspects";
import {
  FIDELITY_SUBSPACE,
  fidelityReadAt,
  formatCount,
  honestyViolators,
  readFidelity,
  reportAgeText,
  reportComputedAt,
  selfCheckBlind,
} from "../_lib/twin-fidelity";

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col">
      {/* dt before dd in the DOM (a valid <dl>); the number reads first. */}
      <dt className="order-2 text-[11px] leading-tight text-muted-foreground">
        {label}
      </dt>
      <dd className="order-1 text-base font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

/**
 * "Twin self-fidelity" — how much of itself the twin is actually seeing, and
 * how honestly: coord's twin-fidelity report (observability rate, blind
 * sub-spaces, honesty violations and their stale-evidence and
 * stale-at-decision classes), with the report's age.
 *
 * It reads `/api/v1/digital-twin/subspace/twin_fidelity/raw`. Until coord
 * serves that read (plan `2026-10-11-twin-honesty-and-reachability` Phase 4b
 * caches the report so the probe can answer inside the page's budget), the
 * header says UNKNOWN rather than showing zeros; for a tenant that is not
 * Qontinui's own, it says the report is Qontinui-internal.
 *
 * It names the parts behind the honesty-violations count and, for an operator,
 * behind the blind count, and says what the blind count covers: the
 * self-check's sub-spaces, which are not the rows the strip below calls Blind
 * from the live probe's answer. The two stale figures count violations, not
 * old readings, and say so: a confident answer from old evidence, and a
 * decision made on a reading past its age limit. A cell may show an old
 * reading while both are 0.
 *
 * In presentation mode (plan `2026-10-23-console-presentation-spaces`) the
 * numbers carry their source and as-of time, and a report this workspace may
 * not read is a labelled UNKNOWN naming why — never the Qontinui-internal
 * notice, which an outsider would read as a fact about the product.
 */
export function TwinFidelityHeader() {
  const query = useSubspaceRaw(FIDELITY_SUBSPACE, true);
  const { presenting } = usePresentationMode();
  // The read's own time: a served `age_seconds` is the report's age when
  // coord answered, so an age computed from `computed_at` is taken against
  // the same moment rather than against this render.
  const readAt = fidelityReadAt(query, Date.now());
  const read = readFidelity(query, readAt);
  const asOf =
    read.kind === "report"
      ? reportComputedAt(query.data, readAt)
      : query.errorUpdatedAt > 0
        ? query.errorUpdatedAt
        : null;
  const violators =
    read.kind === "report"
      ? honestyViolators(query.data, read.report.honestyViolations)
      : null;
  // Named for the operator only: on a shared screen the first row of cells
  // needs the height the names take.
  const blind =
    read.kind === "report" && !presenting
      ? selfCheckBlind(query.data, read.report.blindCount)
      : null;
  const blindLabel =
    read.kind === "report" && read.report.total !== null
      ? `blind, of ${read.report.total} self-checked`
      : "blind in the self-check";

  return (
    <section
      data-testid="digital-twin-fidelity-header"
      aria-labelledby="digital-twin-fidelity-heading"
      className="space-y-2 rounded-lg border border-border bg-card px-4 py-3"
    >
      <div className="flex items-center gap-2">
        <Gauge className="size-4 text-muted-foreground" aria-hidden />
        <h2
          id="digital-twin-fidelity-heading"
          className="text-sm font-semibold"
        >
          Twin self-fidelity
        </h2>
        {read.kind === "report" && (
          <span
            data-testid="digital-twin-fidelity-age"
            data-age-source={read.report.ageSource ?? "unknown"}
            className="text-xs text-muted-foreground"
          >
            {reportAgeText(read.report)}
          </span>
        )}
        {read.kind !== "loading" && (
          <Provenance source={FIDELITY_SOURCE.selfCheck} asOf={asOf} />
        )}
      </div>

      {read.kind === "loading" && (
        <p className="text-xs text-muted-foreground">Reading the report…</p>
      )}

      {read.kind === "internal" && presenting && (
        <p className="text-xs text-muted-foreground">
          <span className="font-semibold">UNKNOWN</span> —{" "}
          {SELF_CHECK_INTERNAL_REASON}.
        </p>
      )}

      {read.kind === "internal" && !presenting && (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Lock className="size-3.5" aria-hidden />
          Qontinui-internal — the twin&apos;s fidelity report covers
          Qontinui&apos;s own infrastructure and is readable only by
          Qontinui&apos;s operators.
        </p>
      )}

      {read.kind === "unknown" && (
        <p className="text-xs text-muted-foreground">
          <span className="font-semibold">UNKNOWN</span> — {read.reason}. No
          number is shown rather than a zero that was never measured.
        </p>
      )}

      {read.kind === "report" && (
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <Stat
            label="observability rate"
            value={
              read.report.observabilityRate === null
                ? "UNKNOWN"
                : formatRatio(read.report.observabilityRate)
            }
          />
          <Stat
            label={
              blind === null
                ? blindLabel
                : `${blindLabel}: ${blind.map(partName).join(", ")}`
            }
            value={formatCount(read.report.blindCount)}
          />
          <Stat
            label={
              violators === null
                ? "honesty violations"
                : `honesty violations: ${violators.map(partName).join(", ")}`
            }
            value={formatCount(read.report.honestyViolations)}
          />
          <Stat
            label="stale-evidence violations"
            value={formatCount(read.report.staleEvidenceViolations)}
          />
          <Stat
            label="stale-at-decision violations"
            value={formatCount(read.report.staleAtDecisionViolations)}
          />
        </dl>
      )}
    </section>
  );
}
