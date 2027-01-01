"use client";

import { useMemo, useState } from "react";
import { useUIElement } from "@qontinui/ui-bridge/react";
import { LensLink, Provenance } from "@/components/presentation";
import { cn } from "@/lib/utils";
import { useAgeLimit } from "../_hooks/useAgeLimit";
import { useProbeRead } from "../_hooks/useProbeRead";
import { useTwinWords } from "../_hooks/useTwinWords";
import {
  LIFECYCLE_STAGES,
  TWIN_PLANTS,
  gradedOf,
  rowsForStage,
  stageSummary,
  twinSummary,
} from "../_lib/lifecycle";
import type { CoverageCounts, LifecycleStageInfo } from "../_lib/lifecycle";
import { probeUnread, type ProbeSilence } from "../_lib/probe-read";
import {
  COUNT_FILLS,
  STATUS_STYLES,
  upperFirst,
} from "../_lib/status-presentation";
import type { ResolvedSubspace } from "../_lib/types";
import type { SegmentKey, TwinWords } from "../_lib/words/types";
import { UnknownBadge } from "./FidelityFigures";
import { SubspaceCell } from "./SubspaceCell";
import { SubspaceDetail } from "./SubspaceDetail";
import {
  CoordUnreachableBanner,
  TwinAccessRestricted,
} from "./TwinProbeNotices";

/**
 * Honesty-bar segments, in order. Only the first is a live verdict; then come
 * reports coord served (an answer, not a verdict), probes coord refused to
 * this operator, probes still in flight (no verdict yet), probes with no
 * reading at all (the probe failed or answered degraded), probes that did
 * not answer, manifest claims, and the roadmap. A served report, a refused
 * sub-space and an unread one are never counted as "not answering". Each
 * one's label is `words.lifecycle.segments`'s.
 */
const SEGMENTS = [
  {
    key: "live",
    className: COUNT_FILLS.live,
  },
  {
    key: "served",
    className: "bg-violet-500",
  },
  {
    key: "restricted",
    className: STATUS_STYLES.restricted.dot,
  },
  {
    key: "pending",
    className: STATUS_STYLES.probing.dot,
  },
  {
    key: "unknown",
    className: STATUS_STYLES.unknown.dot,
  },
  {
    key: "silent",
    className: "bg-sky-500",
  },
  {
    key: "claim",
    className: COUNT_FILLS.claim,
  },
  {
    key: "unbuilt",
    className: STATUS_STYLES["not-built"].dot,
  },
] as const satisfies readonly { key: SegmentKey; className: string }[];

function segmentValues(c: CoverageCounts): Record<SegmentKey, number> {
  return {
    live: c.live,
    served: c.served,
    restricted: c.restricted,
    pending: c.pending,
    unknown: c.unknown,
    silent: c.probed - c.live - c.pending - c.served - c.restricted - c.unknown,
    claim: c.manifestBuilt,
    unbuilt: c.planned + c.notBuilt,
  };
}

/** A proportional bar over every row; the labelled counts carry the meaning. */
function HonestyBar({ counts }: { counts: CoverageCounts }) {
  const { segments } = useTwinWords().lifecycle;
  const values = segmentValues(counts);
  return (
    <div
      aria-hidden
      className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted"
    >
      {counts.total > 0 &&
        SEGMENTS.map(
          (s) =>
            values[s.key] > 0 && (
              <div
                key={s.key}
                className={s.className}
                style={{ width: `${(values[s.key] / counts.total) * 100}%` }}
                title={`${values[s.key]} ${segments[s.key]}`}
              />
            )
        )}
    </div>
  );
}

/**
 * The legend; the probing entry shows only while a probe is in flight, the
 * restricted entry only when coord refused at least one probe, and the
 * unknown entry only while the probe holds no reading.
 */
function HonestyLegend({
  probing,
  restricted,
  unknown,
}: {
  probing: boolean;
  restricted: boolean;
  unknown: boolean;
}) {
  const { segments } = useTwinWords().lifecycle;
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
      {SEGMENTS.filter(
        (s) =>
          (probing || s.key !== "pending") &&
          (restricted || s.key !== "restricted") &&
          (unknown || s.key !== "unknown")
      ).map((s) => (
        <li key={s.key} className="flex items-center gap-1.5">
          <span className={cn("size-2 rounded-full", s.className)} />
          {segments[s.key]}
        </li>
      ))}
    </ul>
  );
}

function CountItem({
  label,
  value,
  of,
  reason,
}: {
  label: string;
  /**
   * `"probing"` while the count has no verdict yet; `"none"` when there is no
   * count to show at all (every probe was refused), rendered as an em dash so
   * it never reads as a 0 that looks like "nothing answered"; `"unknown"`
   * when the probe holds no reading, rendered as UNKNOWN with `reason`.
   */
  value: number | "probing" | "none" | "unknown";
  of?: number;
  /** Why an `"unknown"` count has no reading (its title). */
  reason?: string;
}) {
  const { lifecycle: words } = useTwinWords();
  return (
    <div className="flex flex-col">
      {/* dt before dd in the DOM (a valid <dl>); the number reads first. */}
      <dt className="order-2 text-[11px] leading-tight text-muted-foreground">
        {label}
      </dt>
      <dd className="order-1 text-base font-semibold tabular-nums">
        {value === "unknown" ? (
          <UnknownBadge title={reason ? `${upperFirst(reason)}.` : undefined} />
        ) : value === "probing" ? (
          <span className="text-xs font-normal text-muted-foreground">
            {words.probing}
          </span>
        ) : value === "none" ? (
          <span className="font-normal text-muted-foreground">—</span>
        ) : (
          <>
            {value}
            {of !== undefined && (
              <span className="text-xs font-normal text-muted-foreground">
                /{of}
              </span>
            )}
          </>
        )}
      </dd>
    </div>
  );
}

/**
 * The three labelled counts every stage shows: live vs claim vs roadmap.
 * While a probe is in flight the live count has no verdict, so it reads
 * "probing…" rather than a "0/N" that would look like silence; while the
 * probe holds no reading at all it is UNKNOWN, for the same reason.
 */
function StageCounts({
  counts,
  silence,
}: {
  counts: CoverageCounts;
  silence: ProbeSilence | null;
}) {
  const { lifecycle: words } = useTwinWords();
  const claims = (
    <>
      <CountItem label={words.segments.claim} value={counts.manifestBuilt} />
      <CountItem
        label={words.segments.unbuilt}
        value={counts.planned + counts.notBuilt}
      />
    </>
  );
  // A stage nothing probes has a live count of 0 whatever the probe did:
  // that zero is the declaration's, not a reading.
  if (silence !== null && counts.probed > 0) {
    return (
      <dl className="grid grid-cols-3 gap-2">
        <CountItem
          label={words.liveCount}
          value="unknown"
          reason={silence.reason}
        />
        {claims}
      </dl>
    );
  }
  const probing = counts.pending > 0;
  return (
    <dl className="grid grid-cols-3 gap-2">
      <CountItem
        label={words.liveCount}
        value={probing ? "probing" : counts.live}
        of={!probing && gradedOf(counts) > 0 ? gradedOf(counts) : undefined}
      />
      {claims}
    </dl>
  );
}

/** Say in words when nothing at a stage is live-verified. */
function liveProbeNote(
  counts: CoverageCounts,
  silence: ProbeSilence | null,
  { lifecycle: words }: TwinWords
): string | null {
  if (counts.probed === 0) return words.stageNoneProbed;
  // No reading: why, never "no live probe answering" — none was asked.
  if (silence !== null) return `${upperFirst(silence.reason)}.`;
  // While a probe is in flight the live-probed count itself reads "probing…".
  if (counts.pending > 0 || counts.live > 0) return null;
  // A served report beside it does not make a silent verdict probe answer.
  if (gradedOf(counts) > 0) return words.stageNoneAnswering;
  return counts.served === 0 ? words.stageRestricted : null;
}

/** A twin card's live-probe count — in words while it has no verdict yet. */
function liveProbeSummary(
  counts: CoverageCounts,
  { lifecycle: words }: TwinWords
): string {
  if (counts.pending > 0) return words.probing;
  if (counts.probed === 0) return words.twinNoneProbed;
  // Nothing here can answer this operator with a verdict: say why, never "0/0".
  if (gradedOf(counts) === 0) {
    return counts.served > 0
      ? words.twinServed(counts.served)
      : words.twinRestricted;
  }
  return words.twinLive(counts.live, gradedOf(counts));
}

/**
 * One twin's counts on its intro card. While the probe holds no reading, a
 * twin with live probes has no live count: UNKNOWN, and why — never the
 * "0/N live-probed" its stand-in cells would add up to.
 */
function TwinCounts({
  plantId,
  counts,
  silence,
}: {
  plantId: string;
  counts: CoverageCounts;
  silence: ProbeSilence | null;
}) {
  const words = useTwinWords();
  const claims = words.lifecycle.claims(
    counts.manifestBuilt,
    counts.planned + counts.notBuilt
  );
  const testId = `digital-twin-lifecycle-twin-${plantId}-counts`;
  if (silence !== null && counts.probed > 0) {
    return (
      <div data-testid={testId} data-reading="unknown" className="space-y-1">
        <p className="flex flex-wrap items-center gap-1.5 text-[11px] tabular-nums text-muted-foreground">
          <UnknownBadge />
          <span>
            {words.lifecycle.liveCountUnknown} · {claims}
          </span>
        </p>
        <p className="text-[11px] text-muted-foreground">
          {upperFirst(silence.reason)}.
        </p>
      </div>
    );
  }
  return (
    <p
      data-testid={testId}
      className="text-[11px] tabular-nums text-muted-foreground"
    >
      {liveProbeSummary(counts, words)} · {claims}
    </p>
  );
}

interface StageSectionProps {
  stage: LifecycleStageInfo;
  /** 1-based position in the lifecycle. */
  position: number;
  rows: ResolvedSubspace[];
  counts: CoverageCounts;
  /** Why the probe holds no reading (`probeUnread`), or `null`. */
  silence: ProbeSilence | null;
  onSelect: (row: ResolvedSubspace) => void;
  /** The age past which a reading is marked as old (`useAgeLimit`). */
  ageLimit: number | null;
}

function StageSection({
  stage,
  position,
  rows,
  counts,
  silence,
  onSelect,
  ageLimit,
}: StageSectionProps) {
  const uiId = `digital-twin-stage-${stage.id}`;
  // UI Bridge: one stable id per stage (e.g. `digital-twin-stage-verify`) so
  // automation can wait for the pipeline and address a single stage.
  const { ref } = useUIElement({
    id: uiId,
    label: `Digital Twin lifecycle stage: ${stage.label}`,
    type: "custom",
  });
  const headingId = `${uiId}-heading`;
  const words = useTwinWords();
  const note = liveProbeNote(counts, silence, words);

  return (
    <li>
      <section
        ref={ref}
        data-testid={uiId}
        aria-labelledby={headingId}
        className="grid grid-cols-1 gap-4 rounded-lg border border-border bg-card p-4 lg:grid-cols-[17rem_minmax(0,1fr)]"
      >
        <div className="space-y-3">
          <div className="space-y-1">
            <h3
              id={headingId}
              className="flex items-baseline gap-2 text-sm font-semibold"
            >
              <span
                aria-hidden
                className="font-mono text-xs text-muted-foreground"
              >
                {position}
              </span>
              {stage.label}
            </h3>
            <p className="text-xs text-muted-foreground">{stage.description}</p>
          </div>

          <div className="space-y-1.5">
            <HonestyBar counts={counts} />
            <StageCounts counts={counts} silence={silence} />
            {note && (
              <p
                data-testid={`${uiId}-note`}
                className="text-[11px] text-muted-foreground"
              >
                {note}
              </p>
            )}
          </div>

          <p className="text-xs">
            <span className="font-medium">
              {words.lifecycle.touchpointHeading}{" "}
            </span>
            <span className="text-muted-foreground">
              {words.lifecycle.touchpoints[stage.id]}
            </span>
          </p>

          {stage.consoleLinks.length > 0 && (
            <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
              <span className="text-muted-foreground">
                {words.lifecycle.consoleHeading}
              </span>
              {stage.consoleLinks.map((link) => (
                // Plain text while presenting unless the page can be
                // presented (LensLink): no click leaves the lens.
                <LensLink
                  key={link.href}
                  href={link.href}
                  className="font-medium text-primary underline-offset-4 hover:underline"
                  textClassName="font-medium"
                >
                  {words.lifecycle.consoleLink(link.label)}
                </LensLink>
              ))}
            </p>
          )}
        </div>

        {/* A row shows under every stage it observes, so its cell id is
            scoped by stage — UI Bridge ids must be unique among mounted
            elements (the matrix's `digital-twin-cell-<id>` is unmounted
            while this tab is open). The label names the stage too, so
            label-based targeting is as unambiguous as the id. */}
        <div className="grid grid-cols-1 content-start gap-2 sm:grid-cols-2 2xl:grid-cols-3">
          {rows.map((row) => (
            <SubspaceCell
              key={row.id}
              row={row}
              onSelect={onSelect}
              ageLimit={ageLimit}
              uiId={`${uiId}-cell-${row.id}`}
              uiLabel={`Digital Twin sub-space cell: ${row.id} (${stage.label} stage)`}
            />
          ))}
        </div>
      </section>
    </li>
  );
}

/**
 * Lifecycle view — the twin of the software-development process: the
 * environment, process and intent twins laid over the lifecycle stages
 * (intent → plan → implement → verify → integrate → release → operate →
 * learn). Same data as the Completeness matrix (the manifest joined with the
 * live snapshot probe), organized by stage, and explicit at every stage about
 * what is live-probed versus only claimed by the manifest.
 */
export function LifecycleView() {
  // The probe joined with coord's declaration of what the twin probes, with
  // the one rule for when it holds no reading that the Twin map and the
  // Completeness matrix apply too.
  const probe = useProbeRead();
  const { rows } = probe;
  const ageLimit = useAgeLimit();
  const words = useTwinWords();
  // The open drawer's sub-space, kept by id so the drawer is handed the
  // probe's CURRENT row for it and moves when the probe does (as in the
  // Completeness matrix): the row object as it was clicked would keep the
  // status it had then.
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected =
    selectedId === null
      ? null
      : (rows.find((r) => r.id === selectedId) ?? null);
  const select = (row: ResolvedSubspace) => setSelectedId(row.id);

  const byStage = useMemo(() => stageSummary(rows), [rows]);
  const byTwin = useMemo(() => twinSummary(rows), [rows]);
  const probing = rows.some((r) => r.cellStatus === "probing");
  const anyRestricted = rows.some((r) => r.cellStatus === "restricted");
  const anyUnknown = rows.some((r) => r.cellStatus === "unknown");
  // No reading at all: every live count below is UNKNOWN, with why.
  const silence = probeUnread(probe, words);

  // The whole-view notice only when EVERY probe was refused; a single refused
  // sub-space renders as its own `restricted` cell. Handed the probe so a
  // refusal kept after a failed refresh names that failure and its read date.
  if (probe.restricted) return <TwinAccessRestricted probe={probe} />;

  return (
    <div className="space-y-6">
      {/* Above the twin counts and the stages: "below" covers them all. */}
      <CoordUnreachableBanner probe={probe} />

      <section
        aria-labelledby="digital-twin-lifecycle-intro"
        className="space-y-4 rounded-lg border border-border bg-card p-4"
      >
        <div className="space-y-1">
          <h2
            id="digital-twin-lifecycle-intro"
            className="text-sm font-semibold"
          >
            The twin of the software-development process
          </h2>
          <p className="text-xs text-muted-foreground">
            {words.lifecycle.intro}
          </p>
          {/* The live counts' source and age, in presentation mode — UNKNOWN
              ones dated by the attempt that left them so. */}
          <Provenance
            source={words.sources.probe}
            asOf={silence ? silence.asOf : probe.asOf}
          />
        </div>

        <ul className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {TWIN_PLANTS.map((plant) => {
            const counts = byTwin[plant.id];
            return (
              <li
                key={plant.id}
                className="space-y-2 rounded-md border border-border p-3"
              >
                <div className="space-y-0.5">
                  <span className="text-sm font-medium">{plant.label}</span>
                  <p className="text-xs text-muted-foreground">
                    {words.lifecycle.twins[plant.id]}
                  </p>
                </div>
                <HonestyBar counts={counts} />
                <TwinCounts
                  plantId={plant.id}
                  counts={counts}
                  silence={silence}
                />
              </li>
            );
          })}
        </ul>

        <HonestyLegend
          probing={probing}
          restricted={anyRestricted}
          unknown={anyUnknown}
        />
      </section>

      <ol className="space-y-4">
        {LIFECYCLE_STAGES.map((stage, index) => (
          <StageSection
            key={stage.id}
            stage={stage}
            position={index + 1}
            rows={rowsForStage(rows, stage.id)}
            counts={byStage[stage.id]}
            silence={silence}
            onSelect={select}
            ageLimit={ageLimit}
          />
        ))}
      </ol>

      <SubspaceDetail
        row={selected}
        probe={probe}
        onOpenChange={(open) => {
          if (!open) setSelectedId(null);
        }}
      />
    </div>
  );
}
