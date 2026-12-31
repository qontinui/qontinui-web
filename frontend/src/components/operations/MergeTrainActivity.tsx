"use client";

// ============================================================================
// MergeTrainActivity — the pipeline's "Train" tab.
// ============================================================================
//
// The other tabs are filters over one row-per-PR list. This one is not: it is
// row-per-REPO, because the question it answers ("what is the merge train
// doing, and why are the gaps between merges so long?") is a property of the
// train, not of any PR. A PR row can say "I am green and unlanded"; only this
// view can say "…because the leader lease lapsed 20 minutes ago", or
// "…because merges are switched off for this repo", or "…because another proposal
// touching the same files is holding the slot".
//
// Reading order is deliberate and top-down by altitude:
//   1. The pause clock — how long since ANYTHING landed, fleet-wide.
//   2. Fleet banners — causes that stall every repo at once. If one is
//      present, the per-repo rows below it are consequences, not causes.
//   3. Per-repo rows — current phase + dwell, then the ranked reasons.
//   4. Inside an opened row, last: the emergency stop for THAT repo. This is
//      the incident surface, so it is where the brake belongs; it defaults to
//      the one repo you opened rather than the whole tenant.
//
// Colour follows the palette rule this file's sibling documents at length:
// **colour encodes who has to do something.** Red = someone must act (coord is
// stalled, CI is red, a PR is stranded). Amber = waiting on something that
// will clear itself. In-flight phases get the calm hues (purple rebasing,
// yellow CI, blue landing) and are never red, because a busy train is not a
// problem.

import { useCallback, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Clock,
  ExternalLink,
  GitMerge,
  Info,
  Pause,
  Power,
  Snowflake,
} from "lucide-react";
import { CoordAdminOnly } from "@/components/admin/coord/CoordAdminOnly";
import {
  AUTHOR_RED,
  INERT,
  WAITING_AMBER,
  rowAccentProps,
  type Attention,
} from "@/components/console";
import { createLogger } from "@/lib/logger";
import { httpBodyOf, httpStatusOf } from "@/components/admin/coord/httpStatus";
import { fireKillSwitch } from "@/lib/api/operations/prMerge";
import { usePresentationMode } from "@/components/presentation";
import { CiRepoStrip } from "./CiRepoStrip";
import { relativeTime } from "./utils";
import type { MergeEnabledResponse } from "./mergeTypes";
import {
  formatChurnValue,
  formatDuration,
  mergeFiguresLine,
  perRepoCapHint,
  slotScopeNote,
  slotsBusy,
  unreadFigure,
  type ChurnReading,
  type MergeFiguresRead,
  type PauseReason,
  type PauseSeverity,
  type RepoTrainRow,
  type TrainActivityKind,
  type TrainBanner,
  type TrainSummary,
} from "./trainActivity";

const log = createLogger("MergeTrainActivity");

// ----------------------------------------------------------------------------
// Visuals
// ----------------------------------------------------------------------------

const ACTIVITY_BADGE: Record<TrainActivityKind, string> = {
  landing: "bg-blue-500/15 text-blue-200 border-blue-500/35",
  "awaiting-ci": "bg-yellow-500/15 text-yellow-200 border-yellow-500/30",
  "speculative-ci": "bg-purple-500/15 text-purple-200 border-purple-500/30",
  "dry-rebasing": "bg-purple-500/15 text-purple-200 border-purple-500/30",
  // Serialized behind another proposal: waiting on something else → amber.
  "blocked-by-overlap": WAITING_AMBER,
  queued: "bg-muted text-muted-foreground border-border",
  conflict: AUTHOR_RED,
  "shadow-landed": "bg-muted text-muted-foreground border-border",
  merged: "bg-green-500/15 text-green-200 border-green-500/30",
  cancelled: "bg-muted text-muted-foreground border-border",
  idle: "bg-transparent text-muted-foreground border-border border-dashed",
};

const SEVERITY_TEXT: Record<PauseSeverity, string> = {
  blocking: "text-red-200",
  waiting: "text-amber-200",
  info: "text-muted-foreground",
};

// Imported, not re-typed: §4.1 says nothing outside `statusRow` may mint a red
// or an amber, and these three were verbatim copies of `AUTHOR_RED`,
// `WAITING_AMBER` and `INERT`. A copy drifts silently — `paletteDisagreements`
// only inspects a kind→class table, and this surface has none.
const SEVERITY_CHIP: Record<PauseSeverity, string> = {
  blocking: AUTHOR_RED,
  waiting: WAITING_AMBER,
  info: INERT,
};

/** This surface's severity vocabulary, in the console's own terms. */
const SEVERITY_ATTENTION: Record<PauseSeverity, Attention> = {
  blocking: "author",
  waiting: "waiting",
  info: "none",
};

/**
 * The row's accent, and the attention it encodes, from one call.
 *
 * The two severity-bearing arms delegate to the shared accent — they were
 * hand-spelled byte-copies of it. The `active` arm is this surface's own: a
 * blue "something is happening here right now" edge that no other console row
 * has and that R3's vocabulary deliberately does not cover, since nobody must
 * act on it. It is therefore NOT an attention, and the row reports `none`.
 */
function rowAccentFor(
  severity: PauseSeverity,
  active: boolean,
  extra: string
): { className: string; "data-attention": Attention } {
  const attention = SEVERITY_ATTENTION[severity];
  if (attention !== "none") return rowAccentProps({ attention }, extra);
  return {
    className: `${extra} ${
      active
        ? "border-l-2 border-l-blue-500/60"
        : "border-l-2 border-l-transparent"
    }`,
    "data-attention": "none",
  };
}

/**
 * The pause clock's own colour ramp. Deliberately generous: merges are minutes
 * apart at best, so a 20-minute gap is normal and only an hour-plus gap is
 * worth alarming about.
 */
function pauseTone(secs: number | null): string {
  if (secs === null) return "text-muted-foreground";
  if (secs > 3 * 3600) return "text-red-200";
  if (secs > 3600) return "text-amber-200";
  return "text-foreground";
}

// ----------------------------------------------------------------------------
// Fleet header
// ----------------------------------------------------------------------------

function BannerIcon({ severity }: { severity: PauseSeverity }) {
  const cls = `h-3.5 w-3.5 shrink-0 ${SEVERITY_TEXT[severity]}`;
  if (severity === "blocking") return <AlertTriangle className={cls} />;
  if (severity === "waiting") return <Clock className={cls} />;
  return <Info className={cls} />;
}

function BannerRow({ banner }: { banner: TrainBanner }) {
  const { presenting } = usePresentationMode();
  return (
    <div
      className="flex items-start gap-2 rounded-md border border-border bg-card/50 px-2.5 py-2"
      data-testid={`train-banner-${banner.code}`}
      data-severity={banner.severity}
    >
      <div className="mt-0.5">
        <BannerIcon severity={banner.severity} />
      </div>
      <div className="min-w-0">
        <p
          className={`text-xs font-semibold ${SEVERITY_TEXT[banner.severity]}`}
        >
          {banner.label}
        </p>
        <p className="text-xs text-muted-foreground">{banner.detail}</p>
        {banner.coordReason && !presenting && (
          <p className="text-xs text-muted-foreground">
            Reason from coord: {banner.coordReason}
          </p>
        )}
      </div>
    </div>
  );
}

function TrainHeader({
  summary,
  healthLoaded,
  figures,
}: {
  summary: TrainSummary;
  healthLoaded: boolean;
  figures: MergeFiguresRead;
}) {
  return (
    <div className="space-y-2" data-testid="train-header">
      <div className="flex flex-wrap items-baseline gap-x-6 gap-y-2 rounded-md border border-border bg-card/50 px-3 py-2.5">
        {/* The hero number: the gap this tab exists to explain. */}
        <div>
          <p className="text-[11px] uppercase tracking-wide text-muted-foreground">
            Since last land
          </p>
          <p
            className={`text-lg font-semibold tabular-nums ${pauseTone(
              summary.sinceLastMergeSecs
            )}`}
            title={
              summary.lastMergedAt
                ? `Last land ${new Date(summary.lastMergedAt).toLocaleString()}`
                : "coord reported no land time"
            }
            data-testid="train-pause-clock"
          >
            {summary.sinceLastMergeSecs === null
              ? "—"
              : formatDuration(summary.sinceLastMergeSecs)}
          </p>
        </div>

        <Stat
          label="In flight"
          value={String(summary.inFlightCount)}
          // Scope is called out because the stats beside this one are NOT
          // fleet-wide: coord tenant-scopes /pr-merge/health's ready-unmerged
          // and per-repo slot sections, while /merge/queue is fleet-wide. Two
          // differently-scoped numbers sitting side by side invite the reading
          // that one explains the other.
          hint={`Fleet-wide, from the merge train — ${summary.activeRepoCount} repo${
            summary.activeRepoCount === 1 ? "" : "s"
          } actively being worked`}
        />
        <Stat
          label="Ready, unlanded"
          // "—", not "0", when health is unavailable: this is the stat most
          // likely to be misread as "nothing is stuck", and a hard zero from a
          // failed read is a false all-clear.
          value={
            summary.healthMissing ? "—" : String(summary.readyUnmergedCount)
          }
          // Colour by AGE, not by count. A PR that went green ten seconds ago
          // is legitimately "ready, unlanded"; painting that red would make the
          // tab red during normal operation, which is exactly the alarm-by-
          // count habit this file's palette rule exists to prevent.
          tone={
            (summary.readyUnmergedMaxAgeSecs ?? 0) > 30 * 60
              ? "text-red-200"
              : undefined
          }
          hint={
            "PRs coord judges landable that have not landed. Scoped to YOUR " +
            "tenant's repos (unlike In flight, which is fleet-wide)" +
            (summary.readyUnmergedMaxAgeSecs != null
              ? ` — oldest ready ${formatDuration(summary.readyUnmergedMaxAgeSecs)} ago`
              : "")
          }
        />
        {/* Capacity. Rendered as occupied/cap so a full train is legible at a
            glance, with the queue depth beside it — saturation only matters
            when something is actually waiting. */}
        {summary.slots && (
          <>
            <Stat
              label="Slots"
              value={`${summary.slots.occupied}/${summary.slots.effective_cap}`}
              tone={
                summary.slots.saturated && summary.slots.queued_depth > 0
                  ? SEVERITY_TEXT[slotsBusy(summary.slots).severity]
                  : undefined
              }
              hint={
                `${summary.slots.occupied} of ${summary.slots.effective_cap} merge slots are taken.` +
                (summary.slots.saturated
                  ? ` ${slotsBusy(summary.slots).meaning}`
                  : "") +
                // Through `perRepoCapHint`, so this stat does not assert the
                // configured cap while the dequeue enforces a narrower one for
                // some repo in the breakdown below.
                ` In force beside it: ${perRepoCapHint(summary.slots)}` +
                // The scope sentence used to be hardcoded "occupancy and cap
                // are fleet-wide", which is half true: coord observes this
                // endpoint under a tenant ALWAYS, so the cap is the tenant's
                // while only the occupancy is fleet-wide. `slotScopeNote` says
                // which is which, and says "unknown" against a coord too old to
                // report the scope rather than picking one.
                `. ${slotScopeNote(summary.slots)}`
              }
            />
            <Stat
              label="In line for the merge train"
              value={String(summary.slots.queued_depth)}
              tone={
                summary.slots.queued_depth > 0 ? "text-amber-200" : undefined
              }
              hint={
                summary.slots.oldest_queued_wait_seconds != null
                  ? `oldest has waited ${formatDuration(summary.slots.oldest_queued_wait_seconds)}`
                  : "nothing waiting on capacity"
              }
            />
          </>
        )}
        <Stat
          label="Leader lease"
          value={
            summary.leaseFresh === null
              ? "—"
              : summary.leaseFresh
                ? "fresh"
                : "STALE"
          }
          tone={summary.leaseFresh === false ? "text-red-200" : undefined}
          hint={
            summary.leaseAgeSecs != null
              ? `heartbeat ${formatDuration(Math.floor(summary.leaseAgeSecs))} old`
              : "no lease row"
          }
        />
        <Stat
          label="Last eval"
          value={
            summary.lastPredicateEvalAt
              ? relativeTime(summary.lastPredicateEvalAt)
              : "—"
          }
          hint="engine liveness — advancing while nothing lands means the train is suppressed"
        />
        {/* Candidate-CI waste, fleet-wide. "—" when coord answered and NO repo measured it —
            coord's counter is Option<u64> and null is unknown, never 0. The
            unknown-repo count is stated inline so a partial sum is never
            mistaken for the whole fleet. Same reading as the health strip's
            badge. */}
        <ChurnTotal
          label="Green CI discarded"
          total={summary.churn.greenDiscarded}
          unknownRepos={summary.churn.greenDiscardedUnknownRepos}
          meaning="Merge candidates whose CI reached green and were then discarded without landing."
          basis={summary.churn.basis}
          alarming
          figures={figures}
          data-testid="train-green-discarded"
        />
        <ChurnTotal
          label="Base-move discards"
          total={summary.churn.baseMoveDiscards}
          unknownRepos={summary.churn.baseMoveDiscardsUnknownRepos}
          meaning="Merge candidates discarded because main moved underneath them."
          figures={figures}
          data-testid="train-base-move-discards"
        />
      </div>

      {summary.healthMissing && !healthLoaded ? (
        <div
          className="flex items-start gap-2 rounded-md border border-dashed border-border px-2.5 py-2"
          data-testid="train-health-pending"
        >
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <p className="text-xs text-muted-foreground">
            Reading coord&apos;s merge-train health…
          </p>
        </div>
      ) : summary.healthMissing ? (
        <div
          className="flex items-start gap-2 rounded-md border border-dashed border-border px-2.5 py-2"
          data-testid="train-health-missing"
        >
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <p className="text-xs text-muted-foreground">
            coord&apos;s <code>/pr-merge/health</code> read is unavailable, so
            every fleet-level signal above is missing, not zero — the pause
            clock, leader lease, merge suppression, slot saturation and the
            ready-but-unlanded backlog all read &ldquo;—&rdquo;. Per-repo
            activity below is still derived from the merge train and PR list.
          </p>
        </div>
      ) : (
        summary.banners.map((b) => <BannerRow key={b.code} banner={b} />)
      )}
    </div>
  );
}

/**
 * A fleet total with its unknown-repo count: `15`, `15 (2 repos unknown)`,
 * or `—` when no repo measured it at all. Until coord first answers it says
 * that instead: nobody has declined to measure anything yet.
 */
function ChurnTotal({
  label,
  total,
  unknownRepos,
  meaning,
  basis = null,
  alarming = false,
  figures,
  "data-testid": testId,
}: {
  label: string;
  total: number | null;
  unknownRepos: number;
  meaning: string;
  /** Coord's own statement of what it counted. */
  basis?: string | null;
  /** Amber above zero. */
  alarming?: boolean;
  figures: MergeFiguresRead;
  "data-testid": string;
}) {
  if (figures.readAt === null) {
    return (
      <Stat
        label={label}
        value={figures.missed === 0 ? "still reading" : "could not be read"}
        tone="text-muted-foreground"
        hint={`${meaning} ${unreadFigure(label, figures).detail}`}
        data-testid={testId}
      />
    );
  }
  const unknown =
    unknownRepos === 0
      ? ""
      : ` (${unknownRepos} repo${unknownRepos === 1 ? "" : "s"} unknown)`;
  return (
    <Stat
      label={label}
      value={total === null ? "—" : `${total}${unknown}`}
      tone={alarming && (total ?? 0) > 0 ? "text-amber-200" : undefined}
      hint={
        basis ??
        meaning +
          (total === null
            ? " Unknown: coord did not measure it for any repo."
            : "")
      }
      data-testid={testId}
    />
  );
}

function Stat({
  label,
  value,
  hint,
  tone,
  "data-testid": testId,
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: string;
  "data-testid"?: string;
}) {
  return (
    <div title={hint} data-testid={testId}>
      <p className="text-[11px] uppercase tracking-wide text-muted-foreground">
        {label}
      </p>
      <p
        className={`text-sm font-semibold tabular-nums ${tone ?? "text-foreground"}`}
      >
        {value}
      </p>
    </div>
  );
}

// ----------------------------------------------------------------------------
// Per-repo row
// ----------------------------------------------------------------------------

function ReasonChip({ reason }: { reason: PauseReason }) {
  return (
    <Badge
      variant="outline"
      className={`text-[11px] font-medium whitespace-nowrap ${SEVERITY_CHIP[reason.severity]}`}
      title={reason.detail}
      data-testid={`reason-chip-${reason.code}`}
    >
      {reason.label}
      {reason.prCount > 0 && (
        <span className="ml-1 opacity-70">{reason.prCount}</span>
      )}
      {reason.oldestSecs != null && (
        <span className="ml-1 opacity-70 tabular-nums">
          {formatDuration(reason.oldestSecs)}
        </span>
      )}
    </Badge>
  );
}

// ----------------------------------------------------------------------------
// Emergency stop
// ----------------------------------------------------------------------------

/**
 * The merge brake, in the place you are already standing when you need it.
 *
 * It used to be a red tenant-wide button at the top of the calibration page
 * (`MergeOrchestrationSettings`), which got both things wrong: nobody opens a
 * page about dwell thresholds during an incident, and the ONLY scope it
 * offered was every repo the tenant owns. It lives here instead — the view
 * that answers "what is the train doing and why" — scoped by default to the
 * one repo whose row you opened, which is the repo you were already reading
 * about.
 *
 * Tenant-wide is still reachable (a bad calibration can fire across the whole
 * fleet, and "uninstall the GitHub App" is not an acceptable brake), but it is
 * a deliberate second choice with its own blunt confirmation naming the blast
 * radius. Both scopes are audited coord-side and both are reversible from the
 * merge-settings page.
 */
function EmergencyStopControl({
  repo,
  onActed,
}: {
  repo: string;
  onActed?: () => void;
}) {
  const [reason, setReason] = useState("");
  const [tenantWide, setTenantWide] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<MergeEnabledResponse | null>(null);
  /** The stop landed (2xx) but its body did not parse — no echo to show. */
  const [stoppedNoEcho, setStoppedNoEcho] = useState(false);

  const fire = useCallback(async () => {
    setError(null);
    const trimmed = reason.trim();
    // coord requires a non-blank reason and the audit row is the whole point
    // of having a brake, so refuse locally rather than surfacing a 400.
    if (trimmed.length === 0) {
      setError("Reason is required.");
      return;
    }
    const scope = tenantWide ? "tenant" : `repo:${repo}`;
    const ok = window.confirm(
      tenantWide
        ? "Pause merges for EVERY repo this tenant owns. This latch " +
            "overrides every per-repo setting, so nothing lands anywhere " +
            "until it is lifted. In-flight merges drain; nothing new is " +
            "pushed. Proceed?"
        : `Pause merges for ${repo}. In-flight merges drain; coord keeps ` +
            "evaluating PRs but pushes nothing to this repo. Proceed?"
    );
    if (!ok) return;
    setSubmitting(true);
    try {
      // A 2xx whose body does not parse resolves `null`: the stop LANDED, so
      // the form resets and `onActed` fires, and the panel says it stopped
      // without the echo it could not read.
      const data = await fireKillSwitch({ scope, reason: trimmed });
      setResult(data);
      setStoppedNoEcho(data === null);
      setReason("");
      setTenantWide(false);
      onActed?.();
    } catch (err) {
      log.warn("emergency stop failed", err);
      // The wording this panel has always shown for a refusal:
      // `HTTP <status>: <body>`.
      const status = httpStatusOf(err);
      if (status !== null) {
        const body = httpBodyOf(err) ?? "";
        setError(`HTTP ${status}${body ? `: ${body}` : ""}`);
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setSubmitting(false);
    }
  }, [reason, tenantWide, repo, onActed]);

  return (
    <div
      className="space-y-2 rounded-md border border-red-500/40 px-2.5 py-2"
      data-testid={`emergency-stop-${repo}`}
    >
      <div className="flex items-center gap-1.5">
        <Power className="h-3.5 w-3.5 shrink-0 text-red-200" />
        <h5 className="text-[11px] font-semibold uppercase tracking-wide text-red-200">
          Emergency stop
        </h5>
      </div>
      {/* This paragraph tracks the checkbox below it. It is the sentence a
          hurried operator actually reads, so leaving it repo-scoped while the
          button and the confirm had gone tenant-wide would put the reassuring
          copy and the real blast radius on the same screen, disagreeing. */}
      <p
        className="text-xs text-muted-foreground"
        data-testid={`emergency-stop-blurb-${repo}`}
      >
        {tenantWide ? (
          <>
            Pauses merges for <strong>every repo this tenant owns</strong>,
            including repos pinned on — the tenant pause overrides every
            per-repo setting. Audited and reversible — lift it from Merge
            settings.
          </>
        ) : (
          <>
            Pauses merges for <span className="font-mono">{repo}</span> only.
            Audited and reversible — re-enable from Merge settings.
          </>
        )}
      </p>
      <div className="space-y-1">
        <Label htmlFor={`emergency-stop-reason-${repo}`} className="text-xs">
          Reason (required)
        </Label>
        <Input
          id={`emergency-stop-reason-${repo}`}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="e.g. bad rebase landing on main; investigating"
          data-testid={`emergency-stop-reason-${repo}`}
        />
      </div>
      <label className="flex items-center gap-2 text-xs text-muted-foreground">
        <input
          type="checkbox"
          checked={tenantWide}
          onChange={(e) => setTenantWide(e.target.checked)}
          data-testid={`emergency-stop-tenant-wide-${repo}`}
        />
        Stop every repo in this tenant instead (overrides all per-repo settings)
      </label>
      {error && (
        <p className="flex items-center gap-1 text-xs text-red-200">
          <AlertTriangle className="h-3 w-3" />
          {error}
        </p>
      )}
      {result && (
        <p
          className="text-xs text-amber-200"
          data-testid={`emergency-stop-result-${repo}`}
        >
          Stopped <code>{result.scope}</code> — merge_enabled{" "}
          <code>{String(result.previous_merge_enabled)}</code> →{" "}
          <code>{String(result.merge_enabled)}</code>,{" "}
          {result.affected_repos.length} repo(s) affected.
        </p>
      )}
      {stoppedNoEcho && (
        <p
          className="text-xs text-amber-200"
          data-testid={`emergency-stop-no-echo-${repo}`}
        >
          Stopped (no echo returned).
        </p>
      )}
      <Button
        variant="destructive"
        size="sm"
        disabled={submitting}
        onClick={() => void fire()}
        data-testid={`emergency-stop-fire-${repo}`}
      >
        {submitting
          ? "Stopping…"
          : tenantWide
            ? "Stop merges tenant-wide"
            : "Stop merges for this repo"}
      </Button>
    </div>
  );
}

function RepoDetail({
  row,
  staleFigures,
  onActed,
}: {
  row: RepoTrainRow;
  /** Since when the merge figures are old, `null` while they are not. */
  staleFigures: string | null;
  onActed?: () => void;
}) {
  const a = row.activity;
  return (
    <div
      className="mt-2 space-y-3 border-t border-border pt-2 pl-6"
      data-testid={`train-detail-${row.repo}`}
    >
      {/* What the train is doing, in full. */}
      {a.kind !== "idle" && (
        <Section title="Current phase">
          <dl className="space-y-1 text-xs">
            <Field label="Phase">
              {a.label} — {a.detail}
            </Field>
            {a.dwellSecs != null && (
              <Field label="In this phase">
                {formatDuration(a.dwellSecs)}{" "}
                <span className="text-muted-foreground">
                  (since {relativeTime(a.since)})
                </span>
              </Field>
            )}
            {a.branch && <Field label="Branch">{a.branch}</Field>}
            {a.behind > 0 && (
              <Field label="Behind it">
                {a.behind} more proposal{a.behind === 1 ? "" : "s"} for this
                repo waiting on this one
              </Field>
            )}
            {a.requeueCount > 0 && (
              <Field label="Requeues">
                <span className="text-amber-200">
                  {a.requeueCount} leader-takeover requeue
                  {a.requeueCount === 1 ? "" : "s"} — this proposal is being
                  churned, which is its own source of delay
                </span>
              </Field>
            )}
            {a.overlapPaths.length > 0 && (
              <Field label="Overlapping files">
                <span className="font-mono text-[11px]">
                  {a.overlapPaths.slice(0, 8).join(", ")}
                  {a.overlapPaths.length > 8 &&
                    ` +${a.overlapPaths.length - 8} more`}
                </span>
              </Field>
            )}
            {a.ciRunUrl && (
              <Field label="Candidate CI">
                <a
                  href={a.ciRunUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-blue-300 hover:underline"
                >
                  view run <ExternalLink className="h-3 w-3" />
                </a>
              </Field>
            )}
            {a.proposalId && (
              <Field label="Proposal">
                <span className="font-mono text-[11px] text-muted-foreground">
                  {a.proposalId}
                </span>
              </Field>
            )}
          </dl>
        </Section>
      )}

      <Section title="Backlog and merge pace">
        {staleFigures && (
          <p
            className="mb-1 text-xs text-amber-200"
            data-testid={`train-stale-figures-${row.repo}`}
          >
            {staleFigures}
          </p>
        )}
        {row.queueTime && (
          <p
            className="mb-1 text-xs text-muted-foreground"
            data-testid={`train-backlog-detail-${row.repo}`}
          >
            <span className={row.queueTime.over ? "text-amber-200" : undefined}>
              {row.queueTime.text}.
            </span>{" "}
            {row.queueTime.detail}
          </p>
        )}
        <p
          className="text-xs text-muted-foreground"
          data-testid={`train-pace-detail-${row.repo}`}
        >
          {row.pace.text}. {row.pace.detail}
        </p>
      </Section>

      {/* The line's churn group drops out below a 128rem row; this is where
          the four readings stay readable at every width. */}
      <Section title="Candidate-CI churn">
        <div
          className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-muted-foreground"
          data-testid={`train-churn-detail-${row.repo}`}
        >
          <ChurnCells churn={row.churn} testIdPrefix="churn-detail-" />
        </div>
        <p
          className="mt-1 text-[11px] text-muted-foreground"
          data-testid={`train-ci-minutes-${row.repo}`}
        >
          {row.churn.ciMinutesPerLand.note}
        </p>
      </Section>

      {/* Why it is paused — the ranked reasons, in full prose. */}
      {row.reasons.length > 0 && (
        <Section title="Why it is waiting">
          <ul className="space-y-1.5">
            {row.reasons.map((r) => (
              <li key={r.code} className="text-xs">
                <span className={`font-semibold ${SEVERITY_TEXT[r.severity]}`}>
                  {r.label}
                </span>
                <span className="text-muted-foreground"> — {r.detail}</span>
                {r.prNumbers.length > 0 && (
                  <span className="ml-1 font-mono text-[11px] text-muted-foreground/80">
                    (
                    {r.prNumbers
                      .slice(0, 10)
                      .map((n) => `#${n}`)
                      .join(" ")}
                    {r.prNumbers.length > 10 && ` +${r.prNumbers.length - 10}`})
                  </span>
                )}
              </li>
            ))}
          </ul>
        </Section>
      )}

      {/* Green-but-unlanded backlog, oldest first — coord's own readiness clock. */}
      {row.readyUnmerged.length > 0 && (
        <Section title="Ready but unlanded">
          <ul className="space-y-1">
            {row.readyUnmerged.slice(0, 10).map((p) => (
              <li key={p.pr_number} className="text-xs">
                <a
                  href={`https://github.com/${row.repo}/pull/${p.pr_number}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-mono text-blue-300 hover:underline"
                >
                  #{p.pr_number}
                </a>
                <span className="text-muted-foreground">
                  {" "}
                  ready {formatDuration(p.age_seconds ?? null)}
                  {p.latest_proposal_status
                    ? ` · latest proposal: ${p.latest_proposal_status}`
                    : " · no proposal cut at this head"}
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {/* The rawest signal: coord's own error text for this repo. */}
      {row.lastError && (
        <Section title="Latest proposal error">
          <p className="whitespace-pre-wrap break-words font-mono text-[11px] text-red-200/90">
            {row.lastError}
          </p>
        </Section>
      )}

      <p className="text-[11px] text-muted-foreground">
        {row.openPrCount} open PR{row.openPrCount === 1 ? "" : "s"} ·{" "}
        {row.inFlightCount} in flight · {row.conflictCount} parked in conflict ·
        last train activity{" "}
        {row.lastActivityAt ? relativeTime(row.lastActivityAt) : "unknown"}
      </p>

      {/* Last, and only inside the opened row: the brake is for the repo you
          are reading about, and a destructive control has no business
          competing with the diagnosis above it. */}
      <CoordAdminOnly>
        <EmergencyStopControl repo={row.repo} onActed={onActed} />
      </CoordAdminOnly>
    </div>
  );
}

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <h5 className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        {title}
      </h5>
      {children}
    </div>
  );
}

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex gap-2">
      <dt className="w-32 shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-foreground">{children}</dd>
    </div>
  );
}

/**
 * The four per-repo churn readings, in one order. Rendered on the collapsed
 * line (`churn-…` testids) and again in the detail (`churn-detail-…`), so a
 * row too narrow for the line's group still reads them.
 */
function ChurnCells({
  churn,
  testIdPrefix,
}: {
  churn: RepoTrainRow["churn"];
  testIdPrefix: string;
}) {
  return (
    <>
      <ChurnCell
        label="green discarded"
        reading={churn.greenDiscarded}
        testId={`${testIdPrefix}green-discarded`}
      />
      <ChurnCell
        label="base-move discards"
        reading={churn.baseMoveDiscards}
        testId={`${testIdPrefix}base-move-discards`}
      />
      <ChurnCell
        label="train CI min / land"
        reading={churn.ciMinutesPerLand}
        testId={`${testIdPrefix}ci-minutes-per-land`}
      />
      <ChurnCell
        label="proposal→land p90"
        reading={churn.proposalAgeAtLandP90}
        testId={`${testIdPrefix}proposal-age-at-land-p90`}
        format={formatDuration}
      />
    </>
  );
}

function ChurnCell({
  label,
  reading,
  testId,
  format = formatChurnValue,
}: {
  label: string;
  reading: ChurnReading;
  testId: string;
  /** Renders a measured value; `null` must render as `—`. */
  format?: (value: number | null) => string;
}) {
  const unknown = reading.value === null;
  return (
    <span
      className="whitespace-nowrap"
      title={
        reading.note ??
        (unknown ? "coord did not measure this for the repo" : undefined)
      }
      data-testid={testId}
      data-unknown={unknown ? "true" : undefined}
    >
      {label}{" "}
      <span
        className={
          unknown
            ? "opacity-70"
            : (reading.value ?? 0) > 0
              ? "text-foreground"
              : undefined
        }
      >
        {format(reading.value)}
      </span>
    </span>
  );
}

function RepoRow({
  row,
  staleFigures,
  expanded,
  onToggle,
  onActed,
}: {
  row: RepoTrainRow;
  staleFigures: string | null;
  expanded: boolean;
  onToggle: () => void;
  onActed?: () => void;
}) {
  const active = row.activity.kind !== "idle";
  return (
    <div
      {...rowAccentFor(
        row.severity,
        active,
        "rounded-md border border-border bg-card px-2.5 py-2"
      )}
      // NO `data-console-row` here, deliberately — and the reason is the same
      // one that makes the marker worth having.
      //
      // Its contract is "the element that owns the row's padding, font size
      // and accent" (`RecordRow`), because that is what a density or
      // font-size rule is about. This `<div>` owns the padding and the accent
      // but declares no font size, and — unlike `<RecordRow>` and
      // `agent-registry`, which keep the detail as a SIBLING — it also
      // contains the expanded `<RepoDetail>`, so with a row open the marked
      // box is the whole panel.
      //
      // Marking it would raise the selector's count and lower its meaning:
      // a rule asserting `font-size: .875rem` would report drift on a surface
      // whose ambient size is 16px, and one asserting a row's box would be
      // measuring a detail panel. A selector that matches the wrong element is
      // the same defect class as one that matches nothing — it just fails
      // loudly instead of silently. `data-attention` above IS emitted: that
      // one is about severity, which this row does carry.
      //
      // The fix is to migrate this row onto `<RecordRow>`, which is Phase 3
      // shaped work rather than Phase 4's precondition; it inherits the marker
      // for free at that point. Recorded in the plan's Phase 4 section so the
      // gap is a measurement rather than an oversight.
      data-testid={`train-row-${row.repo}`}
      data-activity={row.activity.kind}
      data-severity={row.severity}
    >
      <button
        type="button"
        onClick={onToggle}
        // `@container/train-row`: the line is its own NAMED query container,
        // so the figures below answer to the ROW's width, not the
        // viewport's. On the button, not the root: the root also holds the
        // expanded detail. It wraps, because the badges beside the sentence
        // are as long as coord makes them.
        className="@container/train-row flex w-full flex-wrap items-center gap-x-2 gap-y-1 text-left"
        aria-expanded={expanded}
      >
        {expanded ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        )}

        <span
          className="min-w-0 shrink-0 truncate text-sm font-medium text-foreground"
          title={row.repo}
        >
          {row.repoShort}
        </span>

        {row.frozenDryRun && (
          <Snowflake
            className="h-3.5 w-3.5 shrink-0 text-red-200"
            aria-label="merges suppressed"
          />
        )}

        <Badge
          variant="outline"
          className={`shrink-0 text-[11px] font-semibold whitespace-nowrap ${
            // `?? INERT`: coord owns this enum, and an unmapped status must
            // render inertly rather than emit `class="… undefined"`.
            ACTIVITY_BADGE[row.activity.kind] ??
            "bg-muted text-muted-foreground border-border"
          }`}
          title={row.activity.detail}
        >
          {active ? (
            <GitMerge className="mr-1 h-3 w-3" />
          ) : (
            <Pause className="mr-1 h-3 w-3" />
          )}
          {row.activity.label}
          {row.activity.dwellSecs != null && (
            <span className="ml-1 tabular-nums opacity-80">
              {formatDuration(row.activity.dwellSecs)}
            </span>
          )}
        </Badge>

        {/* The row's own sentence: it never gives up its place to a figure. */}
        <span
          className="min-w-[12.5rem] flex-1 truncate text-xs text-muted-foreground"
          title={
            row.activity.kind !== "idle" ? row.activity.detail : row.headline
          }
          data-testid={`train-sentence-${row.repo}`}
        >
          {row.activity.kind !== "idle" ? row.activity.detail : row.headline}
        </span>

        {/* A second line, under the repo name, on every row too narrow to
            hold these two beside the sentence, the churn group and three
            reason chips: that takes a row of about 128rem. */}
        <span
          className="order-last flex basis-full flex-wrap items-center gap-x-4 pl-[1.375rem] text-[11px] text-muted-foreground @min-[128rem]/train-row:order-none @min-[128rem]/train-row:basis-auto @min-[128rem]/train-row:gap-x-2 @min-[128rem]/train-row:pl-0"
          data-testid={`train-figures-${row.repo}`}
        >
          {row.queueTime && (
            <span
              className={row.queueTime.over ? "text-amber-200" : undefined}
              title={row.queueTime.detail}
              data-testid={`train-backlog-${row.repo}`}
            >
              {row.queueTime.text}
            </span>
          )}
          <span
            title={`${row.pace.text}. ${row.pace.detail}`}
            data-testid={`train-pace-${row.repo}`}
          >
            {row.pace.text}
          </span>
        </span>

        {/* Candidate-CI churn for THIS repo, from coord's economics row. Four
            mono readings on the line. They drop out below a 128rem ROW — the
            button's `@container/train-row` — never by the viewport: they are
            ~530 px of 11px mono, and the sentence comes first. The detail's "Candidate-CI churn"
            section repeats them at every width. `—` is UNKNOWN, never 0, and
            carries coord's basis / coverage note as its title so the dash
            explains itself. */}
        <span
          className="hidden @min-[128rem]/train-row:flex shrink-0 items-center gap-2 font-mono text-[11px] text-muted-foreground"
          data-testid={`train-churn-${row.repo}`}
        >
          <ChurnCells churn={row.churn} testIdPrefix="churn-" />
        </span>

        <span className="flex min-w-0 flex-wrap items-center gap-1">
          {row.reasons
            .filter((r) => r.code !== "no-candidates")
            .slice(0, 3)
            .map((r) => (
              <ReasonChip key={r.code} reason={r} />
            ))}
        </span>
      </button>

      {expanded && (
        <RepoDetail row={row} staleFigures={staleFigures} onActed={onActed} />
      )}
    </div>
  );
}

// ----------------------------------------------------------------------------
// The tab
// ----------------------------------------------------------------------------

export interface MergeTrainActivityProps {
  summary: TrainSummary;
  rows: RepoTrainRow[];
  /** False while the first queue/PR fetch is in flight. */
  loaded: boolean;
  /**
   * Whether the health read has actually COMPLETED (successfully or not).
   *
   * Distinguishes "coord is unavailable" from "we have not asked yet" — the
   * hook does not fetch while the document is hidden, so opening this tab in a
   * background window would otherwise assert a coord outage that was never
   * observed. False here renders a neutral "not read yet" instead.
   */
  healthLoaded?: boolean;
  /** Dates the merge figures (backlog, pace, churn), which are read on their own. */
  figures?: MergeFiguresRead;
  /** Free-text filter shared with the other tabs (matches repo name). */
  query?: string;
  /**
   * Refetch hook fired after an operator mutation (the per-repo emergency
   * stop). Optional: the tab renders read-only without it.
   */
  onActed?: () => void;
}

export function MergeTrainActivity({
  summary,
  rows,
  loaded,
  healthLoaded = true,
  figures = { readAt: null, missed: 0 },
  query = "",
  onActed,
}: MergeTrainActivityProps) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const figuresLine = mergeFiguresLine(figures);
  const staleFigures =
    figures.readAt !== null && figuresLine.waiting ? figuresLine.text : null;

  const q = query.trim().toLowerCase();
  const visible = q
    ? rows.filter((r) => r.repo.toLowerCase().includes(q))
    : rows;

  return (
    // ONE return, not an early one, and `<CiRepoStrip />` appears exactly
    // once. It owns a WebSocket, and React reconciles children by INDEX within
    // a same-type parent: with the strip at index 0 of a loading branch and
    // index 1 of a loaded branch, the `loaded` flip put a different component
    // type at both positions, so the strip UNMOUNTED and remounted — tearing
    // down the socket and re-running the REST seed, every time an operator
    // opened this tab before the proposal batch resolved. One instance
    // spanning both states makes that impossible rather than merely unlikely.
    <div
      className="space-y-3"
      data-testid={loaded ? "merge-train-activity" : undefined}
    >
      <p
        className={`m-0 text-xs ${
          figuresLine.waiting ? "text-amber-200" : "text-muted-foreground"
        }`}
        data-testid="train-figures-read"
      >
        {figuresLine.text}
      </p>

      {loaded ? (
        <TrainHeader
          summary={summary}
          healthLoaded={healthLoaded}
          figures={figures}
        />
      ) : (
        <Skeleton className="h-16 w-full" />
      )}

      {/* Per-repo CI, on the repo axis this tab already establishes. It moved
          here from a standalone panel on the page — see CiRepoStrip's header
          for the three reasons, of which "it polled while collapsed" was a
          live bug. Above the train rows rather than below them because "can
          this repo land anything at all?" precedes "what is it doing".

          Deliberately NOT gated on `loaded`: it has an independent transport,
          and a repo's main going red is exactly what is worth seeing while the
          slower proposal/PR batch is still in flight. */}
      <CiRepoStrip />

      {!loaded ? (
        <div className="space-y-2" data-testid="train-loading">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : visible.length === 0 ? (
        <p
          className="py-4 text-center text-sm italic text-muted-foreground"
          data-testid="train-empty"
        >
          {rows.length === 0
            ? "No repo has any merge-train activity, open PR, or ready backlog."
            : "No repo matches this filter."}
        </p>
      ) : (
        <div className="space-y-1.5">
          {visible.map((row) => (
            <RepoRow
              key={row.repo}
              row={row}
              staleFigures={staleFigures}
              expanded={expanded === row.repo}
              onToggle={() =>
                setExpanded((k) => (k === row.repo ? null : row.repo))
              }
              onActed={onActed}
            />
          ))}
        </div>
      )}
    </div>
  );
}
