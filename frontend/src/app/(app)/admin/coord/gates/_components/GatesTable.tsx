"use client";

/**
 * GatesTable — one row per gate.
 *
 * Columns: Title · Measures · Progress (bar + current/target text) ·
 * Expected finish (eta, confidence-aware) · Verdict (colored) ·
 * Continuation (colored) · Age · Last evaluated (+ stale badge) ·
 * Mute/Snooze badges.
 *
 * Controls: filter by verdict, by progress basis (kind) and by continuation
 * state, sort by age / fraction / eta.
 *
 * The operator's approvals (`view` other than `all`, and a linked approval)
 * are drawn by `<ApprovalList>` instead: the question leads, and none of the
 * columns above help answer it.
 *
 * ## Console style (Phase 3 Wave 4) — D2, on a shadcn `<Table>`
 *
 * Plan `2026-08-16-coord-console-ui-unification-pipeline-style.md` keeps the
 * table: ten columns of gate state are a legitimate dense form and the
 * column comparison is the job this page exists for. `GatesTable` had **zero**
 * tooltips and its only per-record affordance was the Actions column, so the
 * gap D2 fills here is simply *absent detail*.
 *
 * ## The Continuation column (plan
 * `2026-09-09-continuation-dispatch-fails-silently-three-times-in-four`)
 *
 * coord has recorded the whole continuation lifecycle on this very row for
 * months and this table rendered none of it, so a gate whose continuation
 * failed to spawn was indistinguishable from one whose work finished, and a
 * dispatch pushed back 58 times was indistinguishable from one pushed back
 * once. The derivation is `../continuationStatus.ts` (R8, R3-audited); this
 * file only composes it:
 *
 * | surface | shows |
 * |---|---|
 * | Continuation column | the derived badge, plus a muted "after N deferrals" chip once the row has moved past them |
 * | count cluster above the table | needs-attention / outcome-unknown / ever-deferred, each one click to the matching filter |
 * | Continuation filter | the three groups, plus every state present in the page |
 * | `<RecordDetail>` `problems` | the failure or the unknown, in words, with the runner's own detail string |
 * | `<RecordDetail>` `history` | the dispatched/deferred/consumed/cancelled/expired stamps |
 * | `<RecordDetail>` `raw` | coord's verbatim outcome, deferral reason and counts |
 *
 * **What moved off the row and into the expansion** — this is the density
 * work, and it is what took a row from ~4 stacked lines to ~2:
 *
 * | was | now |
 * |---|---|
 * | `GateAnchor` — a third line under the title | `<RecordDetail>` `why` |
 * | `ShadowReapEvidence` — a fourth line under the title | `<RecordDetail>` `problems` |
 * | `ProgressFreshness` — an "as of Xs ago" third line in the Progress cell | `<RecordDetail>` `history` |
 * | `ClearanceProvenanceLine` — a second line under the verdict badge | `<RecordDetail>` `history` |
 * | the gate id, on its own line | inline beside the title (it is the SEARCH HANDLE, so it stays on the collapsed row) plus the full id in `raw` |
 *
 * **The Actions cell stops propagation.** Its buttons open dialogs; a click
 * there must not toggle the row underneath.
 */

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { ChevronDown, ChevronRight, Copy } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type {
  GateOverviewRow,
  ProgressBasis,
} from "@/services/admin-dev-service";
import { summarizeClearanceProvenance } from "@/components/operations/utils";
import { summarizeContinuation } from "@/components/operations/gatesPredicate";
import type { ContinuationSpawn } from "@/components/operations/types";
import type { CoordPolicyRow } from "@/lib/api/operations/coordPolicies";
import {
  clearanceBandIndex,
  lookupClearanceBand,
  type ClearanceRuleBand,
} from "../../_shared/clearanceRuleBand";
import { ShadowReapEvidence } from "./ShadowReap";
import { GateActions } from "./GateActions";
import { ApprovalList } from "./ApprovalList";
import {
  approvalKindOf,
  isOperatorApproval,
  parseApprovalKind,
  type ApprovalKind,
} from "../approvals";
import { SEARCH_MAX_LEN } from "../gatesList";
import {
  GlossaryTerm,
  RecordDetail,
  StatCluster,
  StatusBadge,
  rowAccentProps,
  type Stat,
} from "@/components/console";
import {
  deriveGateStatus,
  GATE_STATUS_PALETTE,
  gateVerdictGroupOf,
  isSweepOverdue,
  isTerminalGateVerdict,
  snoozeState,
} from "../gateStatus";
import {
  CONTINUATION_STATUS_PALETTE,
  CONTINUATION_UNKNOWN_OUTCOME_KINDS,
  deferralHistoryChip,
  deferralProblemNote,
  deriveContinuationStatus,
  heldBySiblingHolders,
  isClearanceHold,
  type ContinuationKind,
  type ContinuationStatus,
} from "../continuationStatus";

// ---- formatting helpers --------------------------------------------------

/** Human-readable duration from seconds (e.g. "3h 12m", "45s", "2d 4h"). */
function formatAge(secs: number): string {
  if (!Number.isFinite(secs) || secs < 0) return "—";
  const s = Math.floor(secs);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  if (h < 24) return remM ? `${h}h ${remM}m` : `${h}h`;
  const d = Math.floor(h / 24);
  const remH = h % 24;
  return remH ? `${d}d ${remH}h` : `${d}d`;
}

/** Relative time from an ISO timestamp to now (past → "ago", future → "in"). */
function formatRelative(iso: string | null): string {
  if (!iso) return "—";
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "—";
  const deltaSecs = (t - Date.now()) / 1000;
  const abs = Math.abs(deltaSecs);
  const mag = formatAge(abs);
  if (mag === "—") return "—";
  return deltaSecs >= 0 ? `in ${mag}` : `${mag} ago`;
}

function formatAbsolute(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString();
}

/** Expected-finish cell text honoring eta_confidence. */
function formatEta(g: GateOverviewRow): string {
  const { eta, eta_confidence } = g.progress;
  if (eta_confidence === "none" || !eta) return "—";
  const rel = formatRelative(eta);
  if (rel === "—") return "—";
  return eta_confidence === "estimate" ? `~${rel}` : rel;
}

// The verdict→tone map MOVED to `../gateStatus.ts` (R8 — status derivation
// lives in a pure, unit-tested module; R3 — one audited kind→attention table
// decides the hue). Two of its readings were wrong and are corrected there:
// `withdrawn` was destructive red (a registrant cancelling its own request
// costs nobody anything), and `stale` was a red ornament beside a calm badge
// rather than part of the verdict.

/**
 * The row's snooze badge, read through the same `snoozeState` the sweep-overdue
 * predicate uses. An ended (or unreadable) snooze is no longer a pause, so it
 * must not read "snoozed" beside a "not re-evaluated" verdict. Its own chip is
 * shown only where coord's sweep actually selects the row — open and unmuted —
 * so its tooltip's claim holds; on a terminal or muted row it would be noise.
 */
function SnoozeBadge({ gate }: { gate: GateOverviewRow }) {
  const until = gate.snoozed_until ?? null;
  const state = snoozeState(until);
  if (state === "none") return null;
  if (state === "active")
    return (
      <Badge
        variant="outline"
        title={`until ${formatAbsolute(until)}`}
        data-testid="gates-snoozed"
      >
        snoozed
      </Badge>
    );
  if (gate.muted || isTerminalGateVerdict(gate.verdict)) return null;
  return (
    <Badge
      variant="outline"
      className="text-muted-foreground"
      title={
        state === "ended"
          ? `snooze ended ${formatAbsolute(until)} — no longer a pause; coord's sweep evaluates this gate again`
          : `snooze timestamp "${until}" could not be read — not treated as a pause`
      }
      data-testid="gates-snooze-inactive"
    >
      {state === "ended" ? "snooze ended" : "snooze ?"}
    </Badge>
  );
}

function progressVariant(
  g: GateOverviewRow
): "default" | "success" | "warning" | "error" {
  if (gateVerdictGroupOf(g.verdict) === "failed") return "error";
  const f = g.progress.fraction;
  if (f !== null && f >= 1) return "success";
  if (isSweepOverdue(g)) return "warning";
  return "default";
}

// ---- progress cell -------------------------------------------------------

function ProgressCell({ gate }: { gate: GateOverviewRow }) {
  const { fraction, current, target, unit, basis } = gate.progress;

  const detail =
    current !== null && target !== null
      ? `${current}/${target}${unit ? ` ${unit}` : ""}`
      : current !== null
        ? `${current}${unit ? ` ${unit}` : ""}`
        : null;

  // `<ProgressFreshness>` used to render a THIRD line here on every row. It is
  // support material — "when did coord last compute this?" — so it moved into
  // the expansion (R5's `history` slot). Dropping it is what lets the Progress
  // cell stop being the tallest thing in the table.
  if (fraction === null) {
    return (
      <div className="min-w-[8rem]">
        <div className="text-sm text-muted-foreground">—</div>
        <div className="text-[11px] text-muted-foreground/70">
          {basis === "indeterminate" ? "indeterminate" : (detail ?? basis)}
        </div>
      </div>
    );
  }

  const pct = Math.min(Math.max(fraction * 100, 0), 100);
  return (
    <div className="min-w-[8rem]">
      <Progress
        value={pct}
        variant={progressVariant(gate)}
        className="h-2"
        aria-label={`progress ${Math.round(pct)}%`}
      />
      <div className="text-[11px] text-muted-foreground mt-1 flex justify-between gap-2">
        <span>{Math.round(pct)}%</span>
        {detail && <span className="truncate">{detail}</span>}
      </div>
    </div>
  );
}

// ---- anchor ---------------------------------------------------------------
//
// `GateAnchor` (the work-anchor sub-line, generic over plan vs work-unit) is
// gone as a component: its content is now the second line of `<GateDetail>`'s
// `why` slot, which is where R5 puts "what is this row about". It stayed
// generic over both anchor kinds — a gate may anchor to a plan
// (`plan_slug`/`plan_id`) or to a generic work unit (`work_unit_id`, plan
// fields null) — and still never assumes a plan-specific field exists.

// ---- gate-id cell --------------------------------------------------------

/**
 * The gate's id on a muted sub-line under the title/anchor: short form (first 8
 * chars, `tabular-nums`) with the full id on hover, plus a copy-to-clipboard
 * affordance. The short form is exactly what the search box's prefix match keys
 * on, so pasting an 8-char id (e.g. `2aeadf7c`) lands on this gate's row.
 */
function GateIdCell({ gate }: { gate: GateOverviewRow }) {
  const short = gate.gate_id.slice(0, 8);
  const copy = async (e: React.MouseEvent) => {
    // The copy button lives inside a clickable row: copying must not also
    // toggle the expansion under the operator's cursor.
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(gate.gate_id);
      toast.success("Gate id copied");
    } catch {
      toast.error("Failed to copy — select and copy manually");
    }
  };
  return (
    <div
      className="flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground/70"
      data-testid="gates-gate-id"
    >
      <span className="tabular-nums" title={gate.gate_id}>
        {short}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-4 text-muted-foreground/70 hover:text-foreground"
        onClick={copy}
        aria-label={`Copy gate id ${gate.gate_id}`}
        data-testid="gates-gate-id-copy"
      >
        <Copy className="size-3" />
      </Button>
    </div>
  );
}

// ---- clearance provenance cell -------------------------------------------

/**
 * Sub-line under the verdict badge: who moved the gate to a terminal verdict,
 * via which door, under which rule — e.g. "attested by agent <id> on <device>
 * under tenant rule <id>" (plan
 * `2026-07-27-configurable-gate-clearance-authority` Phase 6; the BAND half is
 * plan `2026-08-10-agent-gate-management-must-ship-in-the-product` P3).
 * Renders nothing when coord doesn't emit the provenance columns yet
 * (pre-deploy), so the cell stays byte-identical to today.
 *
 * The band is NOT on the gates wire — coord returns the deciding rule's id and
 * nothing else about it — so it is derived by looking that id up in the
 * workspace's current `gate_clearance` rule set (`bandIndex`). When the set was
 * READ and no longer carries the id, the line says "band unknown"; when the set
 * was never read the line simply names no band. Neither ever picks the likely
 * answer.
 */
function ClearanceProvenanceLine({
  gate,
  bandIndex,
}: {
  gate: GateOverviewRow;
  bandIndex: ReadonlyMap<string, ClearanceRuleBand> | null;
}) {
  const summary = summarizeClearanceProvenance(gate, {
    ruleBand: lookupClearanceBand(gate.cleared_under_rule, bandIndex),
    noteAudienceDefault: true,
  });
  if (!summary) return null;
  return (
    <div
      className="text-[11px] text-muted-foreground/70 mt-1 max-w-[14rem] truncate"
      title={summary}
      data-testid="gates-clearance-provenance"
    >
      {summary}
    </div>
  );
}

// ---- continuation cell ---------------------------------------------------

/**
 * The Continuation column — what actually happened to the session this gate
 * was supposed to start.
 *
 * It is a COLUMN and not a chip in the Flags cell on purpose. Both failure
 * modes plan
 * `2026-09-09-continuation-dispatch-fails-silently-three-times-in-four`
 * describes were recorded by coord and read by nobody, and the second-order
 * version of that mistake is rendering them somewhere the eye does not go.
 *
 * `null` (the gate has no continuation at all) renders an explicit *none*
 * rather than a blank cell: "nothing is attached" and "we did not look" must
 * not share a rendering.
 */
function ContinuationCell({ status }: { status: ContinuationStatus | null }) {
  if (!status) {
    return (
      <span
        className="text-xs italic text-muted-foreground/60"
        title="No continuation is attached to this gate — clearing it spawns nothing."
        data-testid="gates-continuation-none"
      >
        none
      </span>
    );
  }
  const { deferral } = status;
  // When the badge IS the deferral, its label already carries the count; this
  // chip is for a continuation that was pushed back and then moved on — "it
  // eventually ran, after 58 refusals" is the pressure signal that otherwise
  // vanishes the moment the state advances.
  //
  // The predicate is the derivation's own `deferralRendered` flag, NOT a list
  // of kinds. A hand-maintained `kind !== "deferred" && kind !== …` list is
  // what let `deferral_abandoned` ship rendering the deferral twice, with a
  // "pushed back BEFORE this state" tooltip contradicting the badge it sat
  // under; and no list keyed on kind could have been complete anyway, because
  // one of the deferral readings is `unknown`, a kind three unrelated branches
  // also produce.
  const historic = deferral && !status.deferralRendered;
  return (
    <div
      className="flex flex-col items-start gap-1"
      data-testid="gates-continuation"
      data-continuation-kind={status.status.kind}
    >
      <StatusBadge
        status={status.status}
        palette={CONTINUATION_STATUS_PALETTE}
      />
      {historic && deferral && (
        <span
          // Muted, deliberately: a deferral the row has already moved past is
          // EVIDENCE, not a call to action, and R3 does not spend amber on
          // history.
          className="text-[11px] text-muted-foreground/70 tabular-nums"
          title={deferralHistoryChip(deferral).title}
          data-testid="gates-continuation-deferral-chip"
        >
          {deferralHistoryChip(deferral).text}
        </span>
      )}
    </div>
  );
}

/**
 * R5 `problems`: the continuation half of "what went wrong here", rendered only
 * when the derived status says somebody must act or that we cannot tell.
 *
 * A `work_completed` / `armed` / `dispatched` continuation is not a problem and
 * contributes nothing here — the timeline in `history` still records it.
 */
function ContinuationProblem({
  status,
}: {
  status: ContinuationStatus | null;
}) {
  if (!status || status.status.attention === "none") return null;
  const { status: s, deferral, outcomeDetail } = status;
  const deferralNote = deferralProblemNote(
    status,
    deferral?.at ? formatRelative(deferral.at) : null
  );
  const tone = s.attention === "author" ? "text-red-200" : "text-amber-200";
  return (
    <div className="space-y-1" data-testid="gates-continuation-problem">
      <p className={`text-xs ${tone}`}>
        Continuation {s.label}
        {s.reason ? ` — ${s.reason}` : ""}
      </p>
      {outcomeDetail && (
        <p className="text-[11px] break-words text-muted-foreground">
          Reported detail: “{outcomeDetail}”
        </p>
      )}
      {deferralNote && (
        <p
          className="text-[11px] text-muted-foreground"
          data-testid="gates-continuation-deferral-note"
        >
          {deferralNote}
        </p>
      )}
    </div>
  );
}

/** R5 `history`: the continuation's stamps, in the order coord wrote them. */
function ContinuationTimeline({ gate }: { gate: GateOverviewRow }) {
  const stamps: [string, string | null][] = [
    ["dispatched", gate.continuation_dispatched_at],
    // coord's clearance hold shares the deferral columns; name it as a hold.
    [
      isClearanceHold(gate.continuation_deferred_reason)
        ? "last held"
        : "last deferred",
      gate.continuation_deferred_at,
    ],
    ["consumed", gate.continuation_consumed_at],
    ["cancelled", gate.continuation_cancelled_at],
    ["expired", gate.continuation_expired_at],
  ];
  const present = stamps.filter((s): s is [string, string] => Boolean(s[1]));
  if (present.length === 0) return null;
  return (
    <p
      className="text-[11px] text-muted-foreground/70"
      data-testid="gates-continuation-timeline"
    >
      Continuation:{" "}
      {present.map(([label, at], i) => (
        <span key={label} title={formatAbsolute(at)}>
          {i > 0 ? " · " : ""}
          {label} {formatRelative(at)}
        </span>
      ))}
    </p>
  );
}

// ---- table ---------------------------------------------------------------

/** The kinds of approval, in the order of their buttons. */
const KINDS: readonly ApprovalKind[] = [
  "decision",
  "by-hand",
  "branch-cleanup",
];
const KIND_LABEL: Readonly<Record<ApprovalKind, string>> = {
  decision: "Decisions",
  "by-hand": "To do by hand",
  "branch-cleanup": "Branch clean-up",
};
const KIND_NOUN: Readonly<Record<ApprovalKind, string>> = {
  decision: "decisions",
  "by-hand": "jobs to do by hand",
  "branch-cleanup": "branch clean-up questions",
};

/** Keep the chosen kind in the address, so it can be linked and reloaded.
 *  Next's router syncs `useSearchParams` with `history.replaceState`. */
function setKindParam(kind: ApprovalKind) {
  const url = new URL(window.location.href);
  if (kind === "decision") url.searchParams.delete("kind");
  else url.searchParams.set("kind", kind);
  window.history.replaceState(window.history.state, "", url.toString());
}

/** An empty kind of approval while another kind has some: what is known. */
function emptyKindText({
  kind,
  muted,
  searching,
  complete,
}: {
  kind: ApprovalKind;
  muted: boolean;
  searching: boolean;
  /** Every approval of the view is loaded. */
  complete: boolean;
}): string {
  const what = `${muted ? "muted " : ""}${KIND_NOUN[kind]}`;
  const verb = searching ? " match this search" : muted ? "" : " wait for you";
  return complete
    ? `No ${what}${verb}.`
    : `No ${what}${searching ? verb : ""} among the approvals loaded. Not every approval is loaded.`;
}

type SortKey = "newest" | "age" | "fraction" | "eta";

const ALL = "__all__";

/**
 * The Continuation filter's three DERIVED groups, alongside the per-kind
 * options. Each is the answer to a question an operator actually arrives with,
 * and each is one click from the count cluster above the table.
 *
 * - `attention` — every `author` kind: a spawn that failed, a dispatch nobody
 *   picked up, an expired or abandoned continuation, a wedged deferral.
 * - `unknown` — {@link CONTINUATION_UNKNOWN_OUTCOME_KINDS}: the rows where
 *   whether the work happened is genuinely not known.
 * - `deferred` — every row that was EVER pushed back, whatever state it is in
 *   now.
 * - `none` — gates carrying no continuation at all.
 */
const CONTINUATION_GROUPS = {
  attention: "Needs attention",
  unknown: "Outcome unknown",
  deferred: "Ever deferred",
  none: "No continuation",
} as const;

type ContinuationGroup = keyof typeof CONTINUATION_GROUPS;

function matchesContinuationFilter(
  filter: string,
  status: ContinuationStatus | null
): boolean {
  switch (filter) {
    case ALL:
      return true;
    case "attention":
      return status?.status.attention === "author";
    case "unknown":
      return status
        ? CONTINUATION_UNKNOWN_OUTCOME_KINDS.has(status.status.kind)
        : false;
    case "deferred":
      // A runner's push-back only: coord's own clearance hold shares the
      // deferral columns but is its own `held` kind (filterable by kind).
      return status?.deferral != null && !status.deferral.hold;
    case "none":
      return status === null;
    default:
      return status?.status.kind === (filter as ContinuationKind);
  }
}

/**
 * The fixed verdict choices. Never derived from the loaded rows: under the
 * page's `open` default the loaded rows are all open, and a select built from
 * them would offer no way to the others.
 */
const VERDICT_SELECT_CHOICES = [
  "open",
  "cleared",
  "failed",
  "misconfigured",
  "withdrawn",
] as const;

export function GatesTable({
  gates,
  onActed,
  clearanceRules = null,
  search: searchProp,
  onSearchChange,
  verdict: verdictProp,
  onVerdictChange,
  serverFiltered = false,
  serverSearched,
  clientSearch = false,
  oldestFirstComplete = true,
  view = "all",
  mode = "list",
  countNote,
  notices,
  emptyMessage,
  footer,
  loadedLabel,
  actionsDisabledReason,
  rowActionsDisabledReason,
  hideTableWhenEmpty = false,
}: {
  gates: GateOverviewRow[];
  /** Re-read after a successful gate action (coord is the source of truth —
   *  the page re-reads the acted gate rather than optimistically mutating). */
  onActed: (gateId: string) => void;
  /**
   * The workspace's `gate_clearance` rules, used ONLY to name the band of a
   * gate's deciding rule. `null` — the default — means "not loaded", and the
   * provenance line then names no band at all, exactly as before bands
   * existed.
   */
  clearanceRules?: readonly CoordPolicyRow[] | null;
  /** Controlled search text (the page sends it to the server). Uncontrolled
   *  when absent. */
  search?: string;
  onSearchChange?: (text: string) => void;
  /** Controlled verdict choice (`all` or a verdict); uncontrolled when absent. */
  verdict?: string;
  onVerdictChange?: (verdict: string) => void;
  /**
   * True when the server applied the search text and the verdict: the table
   * then narrows NOTHING by them (re-applying a client haystack to a server
   * answer would drop, e.g., a resource-key match). False — the default, and
   * the skew fallback against an older coord — narrows the loaded rows here.
   */
  serverFiltered?: boolean;
  /**
   * Whether the server applied the search text, when that differs from
   * `serverFiltered`: under version skew that left another filter unconfirmed
   * coord may still have applied `q`, and its answer then stands (no client
   * haystack on top of it). Defaults to `serverFiltered`.
   */
  serverSearched?: boolean;
  /**
   * True when the search text was NOT sent to the server and this table
   * searches the loaded rows itself, with its full haystack (title and
   * `measures` included), even though the server applied the other filters.
   * The chip views load their whole set, so searching it here sees every row
   * the view holds and costs no read per keystroke.
   */
  clientSearch?: boolean;
  /**
   * In the decision view, whether the loaded rows are the WHOLE set. False in
   * the skew fallback (the newest page only) or when the walk stopped or was
   * capped, and while no read has answered: a count is then a floor or a
   * dash, and an empty group claims only what was loaded.
   */
  oldestFirstComplete?: boolean;
  /** `needs-operator` and `muted-approvals`: the operator's approvals, drawn
   *  as `<ApprovalList>`, oldest first, decisions apart from jobs to do
   *  by hand and from branch clean-up. */
  view?: "all" | "needs-operator" | "muted-approvals";
  /** `pinned`: the Linked gate above the page — no filter bar, every row's
   *  detail open. */
  mode?: "list" | "pinned";
  /** Replaces the "N of M gates" line (the page's "shown of matching" note).
   *  A function receives the rows left after this table's own narrowing. */
  countNote?: ReactNode | ((shown: number) => ReactNode);
  /** Rendered between the filter bar and the table (skew notices). */
  notices?: ReactNode;
  /** Replaces the "No gates match the current filters." row. */
  emptyMessage?: ReactNode;
  /** Rendered under the table ("Load more"). */
  footer?: ReactNode;
  /** How the page-derived continuation counts name their population. */
  loadedLabel?: string;
  /** When set, decisions are withheld and this says why. */
  actionsDisabledReason?: string;
  /** Per row: when it returns a reason, that row's decisions are withheld
   *  and the reason says why (a gate acted on whose re-read is not fresh). */
  rowActionsDisabledReason?: (gateId: string) => string | undefined;
  /** The server answered no rows: the page renders its own empty state, so
   *  the table (and its "No gates match" row) is not drawn at all. */
  hideTableWhenEmpty?: boolean;
}) {
  const withheldReason = (gateId: string): string | undefined =>
    actionsDisabledReason ?? rowActionsDisabledReason?.(gateId);
  const [searchState, setSearchState] = useState("");
  const search = searchProp ?? searchState;
  const setSearch = onSearchChange ?? setSearchState;
  const pinned = mode === "pinned";
  const decisionView = view === "needs-operator" || view === "muted-approvals";
  // A linked approval is read the same way as one in the operator's list.
  const asApprovals =
    decisionView ||
    (pinned && gates.length > 0 && gates.every(isOperatorApproval));
  const urlKind = parseApprovalKind(useSearchParams()?.get("kind") ?? null);
  const [approvalKind, setKindState] = useState<ApprovalKind>(urlKind);
  useEffect(() => setKindState(urlKind), [urlKind]);
  const setApprovalKind = (kind: ApprovalKind) => {
    setKindState(kind);
    setKindParam(kind);
  };
  // R5 — one row open at a time, the same model `<RecordList>` holds for a row
  // list, spelled out here because a `<TableBody>` cannot host that primitive.
  // A pinned (Linked) gate opens with its detail showing.
  const [openGate, setOpenGate] = useState<string | null>(
    pinned && gates.length === 1 ? (gates[0]?.gate_id ?? null) : null
  );
  const [verdictState, setVerdictState] = useState<string>(ALL);
  const verdictFilter =
    verdictProp === undefined
      ? verdictState
      : verdictProp === "all"
        ? ALL
        : verdictProp;
  const setVerdictFilter = (v: string) => {
    if (onVerdictChange) onVerdictChange(v === ALL ? "all" : v);
    else setVerdictState(v);
  };
  const [basisFilter, setBasisFilter] = useState<string>(ALL);
  const [continuationFilter, setContinuationFilter] = useState<string>(ALL);
  // The default keeps the order the rows were loaded in: newest first, as coord
  // pages them, so a "Load more" page lands BELOW the rows already shown. An
  // oldest-first default over a partial set would jump each new page to the
  // top and present the oldest LOADED row as the oldest gate.
  const [sortKey, setSortKey] = useState<SortKey>("newest");
  // The decision view is always oldest first: it is the whole set, loaded, so
  // that order is complete.
  const effectiveSort: SortKey = decisionView ? "age" : sortKey;

  // A pinned gate takes focus when it arrives, so a followed link lands on it.
  const pinnedRef = useRef<HTMLDivElement | null>(null);
  const pinnedFirstId = pinned ? (gates[0]?.gate_id ?? null) : null;
  useEffect(() => {
    if (!pinned || pinnedFirstId === null) return;
    if (gates.length === 1) setOpenGate(pinnedFirstId);
    pinnedRef.current?.focus();
    // Re-run only when a different gate is pinned.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pinned, pinnedFirstId]);

  // `policy_id -> band` for the provenance sub-line. Stays `null` (= no band
  // claim) when the caller did not supply a rule set.
  const bandIndex = useMemo(
    () => clearanceBandIndex(clearanceRules),
    [clearanceRules]
  );

  /**
   * `gate_id -> continuation status`, derived ONCE per fetched page.
   *
   * The clock is captured inside the memo rather than read per row so every
   * badge in one render agrees about whether a dispatch has crossed the
   * 15-minute stale line — two rows dispatched in the same second must not
   * disagree because one was formatted a millisecond later. It recomputes on
   * every poll, which is what advances the ages.
   */
  const continuationByGate = useMemo(() => {
    const now = Date.now();
    return new Map<string, ContinuationStatus | null>(
      gates.map((g) => [g.gate_id, deriveContinuationStatus(g, now)])
    );
  }, [gates]);

  const verdictOptions: readonly string[] = VERDICT_SELECT_CHOICES;

  /** The continuation kinds actually present, so the filter offers no dead options. */
  const continuationKindOptions = useMemo(() => {
    const kinds = new Set<ContinuationKind>();
    for (const status of continuationByGate.values()) {
      if (status) kinds.add(status.status.kind);
    }
    return Array.from(kinds).sort();
  }, [continuationByGate]);

  /**
   * R1's opening, scoped to the continuation question and derived from the
   * rows already on this page — never a second fetch.
   *
   * It counts THIS PAGE, and says so, because `/admin-dev/overview` returns an
   * OPEN-first capped page: a page-derived total presented as a tenant total is
   * the undercount `SummaryCards` documents and refuses to make.
   */
  const continuationStats = useMemo((): Stat[] => {
    let attention = 0;
    let unknown = 0;
    let deferred = 0;
    for (const status of continuationByGate.values()) {
      if (!status) continue;
      if (status.status.attention === "author") attention += 1;
      if (CONTINUATION_UNKNOWN_OUTCOME_KINDS.has(status.status.kind))
        unknown += 1;
      if (status.deferral && !status.deferral.hold) deferred += 1;
    }
    if (attention === 0 && unknown === 0 && deferred === 0) return [];
    return [
      {
        key: "continuation-attention",
        label: "continuations needing attention ",
        value: attention,
        tone: attention > 0 ? "attention" : "muted",
        title:
          "Spawn failures, abandoned work, expired continuations, dispatches nobody picked up, and deferrals the retry loop is not getting through. Click to filter.",
        onClick: () => setContinuationFilter("attention"),
        "data-testid": "continuation-attention-value",
      },
      {
        key: "continuation-unknown",
        label: "outcome unknown ",
        value: unknown,
        // Amber's ignorance reading, not its waiting one: these rows are not
        // waiting on anything nameable, we simply do not know what happened.
        tone: unknown > 0 ? "warning" : "muted",
        title:
          "A process started or was claimed and nothing ever reported whether the work happened. Not success and not failure. Click to filter.",
        onClick: () => setContinuationFilter("unknown"),
        "data-testid": "continuation-unknown-value",
      },
      {
        key: "continuation-deferred",
        label: "ever deferred ",
        value: deferred,
        tone: deferred > 0 ? "warning" : "muted",
        title:
          "Gates whose continuation dispatch a runner pushed back at least once, whatever state it reached afterwards. Click to filter.",
        onClick: () => setContinuationFilter("deferred"),
        "data-testid": "continuation-deferred-value",
      },
    ];
  }, [continuationByGate]);
  const basisOptions = useMemo(
    () => Array.from(new Set(gates.map((g) => g.progress.basis))).sort(),
    [gates]
  );

  const searchOnServer = serverSearched ?? serverFiltered;
  const narrowed = useMemo(() => {
    let r = gates;
    if (pinned) return r;

    // Free-text search — first narrowing step so it composes with the
    // verdict/basis dropdowns and the sort below. Case-insensitive substring
    // match across the gate's identifying fields; `gate_id` matches on both its
    // full value and its 8-char short form (what the table renders), so pasting
    // a short id lands on its row. Each field is guarded for null/undefined.
    // Skipped when the server applied the search: its answer IS the result.
    const q =
      searchOnServer && !clientSearch ? "" : search.trim().toLowerCase();
    if (q) {
      r = r.filter((g) => {
        const haystacks = [
          g.title,
          g.gate_id,
          g.gate_id ? g.gate_id.slice(0, 8) : null,
          g.plan_slug,
          g.work_unit_slug,
          g.work_unit_id,
          g.phase_name,
          g.resource_key,
          // An approval's row shows a claim-anchored gate's claim kind.
          g.claim_kind,
          g.measures,
          g.verdict,
          // The continuation's recorded outcome and deferral reason, verbatim:
          // pasting `spawn_failed` or `thread_pressure` finds the rows that
          // carry it, which is how an operator gets from an incident to the
          // gates it happened on.
          g.continuation_consumed_outcome,
          g.continuation_deferred_reason,
          g.continuation_expired_reason,
        ];
        return haystacks.some((h) => h != null && h.toLowerCase().includes(q));
      });
    }

    if (verdictFilter !== ALL && !serverFiltered)
      r = r.filter((g) => g.verdict === verdictFilter);
    // The approvals have no Kind or Continuation select: one left set in the
    // All view must not narrow them unseen.
    if (!decisionView && basisFilter !== ALL)
      r = r.filter((g) => g.progress.basis === (basisFilter as ProgressBasis));
    if (!decisionView && continuationFilter !== ALL)
      r = r.filter((g) =>
        matchesContinuationFilter(
          continuationFilter,
          continuationByGate.get(g.gate_id) ?? null
        )
      );

    const sorted = [...r];
    sorted.sort((a, b) => {
      // Stable sort: "newest" keeps the loaded (server) order.
      if (effectiveSort === "newest") return 0;
      if (effectiveSort === "age") return b.age_secs - a.age_secs;
      if (effectiveSort === "fraction") {
        const fa = a.progress.fraction ?? -1;
        const fb = b.progress.fraction ?? -1;
        return fb - fa;
      }
      // eta — soonest first; nulls / "none" confidence sort last.
      const ea = etaSortValue(a);
      const eb = etaSortValue(b);
      return ea - eb;
    });
    return sorted;
  }, [
    gates,
    search,
    verdictFilter,
    basisFilter,
    continuationFilter,
    continuationByGate,
    effectiveSort,
    pinned,
    decisionView,
    serverFiltered,
    searchOnServer,
    clientSearch,
  ]);

  // The kinds of approval, split after the search, so a search whose matches
  // are all of another kind shows where they are. Every row is in one kind.
  const byKind = useMemo(() => {
    const kinds: Record<ApprovalKind, GateOverviewRow[]> = {
      decision: [],
      "by-hand": [],
      "branch-cleanup": [],
    };
    if (decisionView)
      for (const g of narrowed) kinds[approvalKindOf(g)].push(g);
    return kinds;
  }, [decisionView, narrowed]);
  const rows = decisionView ? byKind[approvalKind] : narrowed;
  const searching = search.trim() !== "";
  const otherKinds = KINDS.filter(
    (kind) => kind !== approvalKind && byKind[kind].length > 0
  );

  const colCount = 10;
  return (
    <div
      className="space-y-3"
      data-testid={pinned ? "gates-linked-table" : "gates-table"}
      data-view={view}
    >
      {decisionView && !pinned && (
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="Kind of approval"
            className="flex flex-wrap gap-1"
          >
            {KINDS.filter(
              // No job to do by hand: no button for it, once that is known.
              (kind) =>
                kind !== "by-hand" ||
                approvalKind === kind ||
                byKind[kind].length > 0 ||
                searching ||
                !oldestFirstComplete
            ).map((kind) => (
              <Button
                key={kind}
                variant={approvalKind === kind ? "secondary" : "ghost"}
                size="sm"
                aria-pressed={approvalKind === kind}
                onClick={() => setApprovalKind(kind)}
                data-testid={`gates-kind-${kind}`}
              >
                {KIND_LABEL[kind]}
                <span className="font-mono tabular-nums">
                  {gates.length === 0 && !oldestFirstComplete ? (
                    <>
                      <span aria-hidden="true">–</span>
                      <span className="sr-only">, count unknown</span>
                    </>
                  ) : (
                    byKind[kind].length
                  )}
                  {/* Not every approval is loaded: the count is a floor. */}
                  {gates.length > 0 && !oldestFirstComplete && "+"}
                </span>
              </Button>
            ))}
          </div>
          <input
            type="search"
            aria-label="Search these approvals"
            className="h-8 w-full rounded-md border border-input bg-background px-2 text-sm text-foreground sm:w-72"
            placeholder="Search question, plan or gate id"
            maxLength={SEARCH_MAX_LEN}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            data-testid="gates-search"
          />
          <div
            // The pressed button above already shows this count on a phone.
            className="sr-only text-xs text-muted-foreground sm:not-sr-only sm:ml-auto"
            data-testid="gates-count-note"
          >
            {typeof countNote === "function"
              ? countNote(rows.length)
              : countNote}
          </div>
        </div>
      )}
      {!decisionView && !pinned && (
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            Search
            <input
              type="text"
              className="h-8 w-72 rounded-md border border-input bg-background px-2 text-sm text-foreground"
              placeholder={
                searchOnServer && !clientSearch
                  ? "Search id, plan, phase, resource, claim, approval question, continuation text"
                  : "title, prompt, gate id, anchor…"
              }
              // The web backend refuses a longer search with a 422.
              maxLength={SEARCH_MAX_LEN}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              data-testid="gates-search"
            />
          </label>

          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            Verdict
            <select
              className="h-8 rounded-md border border-input bg-background px-2 text-sm text-foreground"
              value={verdictFilter}
              onChange={(e) => setVerdictFilter(e.target.value)}
              data-testid="gates-filter-verdict"
              title="All verdicts is a single ranked read, open first; it does not page"
            >
              <option value={ALL}>All</option>
              {verdictOptions.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            Kind (basis)
            <select
              className="h-8 rounded-md border border-input bg-background px-2 text-sm text-foreground"
              value={basisFilter}
              onChange={(e) => setBasisFilter(e.target.value)}
              data-testid="gates-filter-basis"
            >
              <option value={ALL}>All</option>
              {basisOptions.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            Continuation
            <select
              className="h-8 rounded-md border border-input bg-background px-2 text-sm text-foreground"
              value={continuationFilter}
              onChange={(e) => setContinuationFilter(e.target.value)}
              data-testid="gates-filter-continuation"
            >
              <option value={ALL}>All</option>
              <optgroup label="Groups">
                {(
                  Object.entries(CONTINUATION_GROUPS) as [
                    ContinuationGroup,
                    string,
                  ][]
                ).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </optgroup>
              {continuationKindOptions.length > 0 && (
                <optgroup label="State">
                  {continuationKindOptions.map((k) => (
                    <option key={k} value={k}>
                      {k}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </label>

          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            Sort by
            <select
              className="h-8 rounded-md border border-input bg-background px-2 text-sm text-foreground"
              value={effectiveSort}
              onChange={(e) => setSortKey(e.target.value as SortKey)}
              data-testid="gates-sort"
            >
              <option value="newest">Newest first (as loaded)</option>
              <option value="age">Age (oldest loaded first)</option>
              <option value="fraction">Progress (most first)</option>
              <option value="eta">Expected finish (soonest first)</option>
            </select>
          </label>

          <div
            className="ml-auto text-xs text-muted-foreground self-center"
            data-testid="gates-count-note"
          >
            {typeof countNote === "function"
              ? countNote(rows.length)
              : (countNote ?? (
                  <>
                    {rows.length} of {gates.length} gates
                  </>
                ))}
          </div>
        </div>
      )}

      {notices}

      {/* R1, scoped: the continuation signal, derived from the rows already
          fetched, and rendered ONLY when there is something to say — a strip of
          three zeroes is clutter, and this page already opens with
          `<SummaryCards>`. Each count sets the Continuation filter. */}
      {!pinned && !decisionView && continuationStats.length > 0 && (
        <div
          className="flex flex-wrap items-center gap-2"
          data-testid="gates-continuation-summary"
        >
          <StatCluster stats={continuationStats} />
          <span className="text-[11px] text-muted-foreground/70">
            {loadedLabel ??
              `across the ${gates.length} gates on this page — the overview is open-first and capped, so this is not a tenant total`}
          </span>
        </div>
      )}

      {decisionView && approvalKind === "branch-cleanup" && rows.length > 0 && (
        <p
          className="text-xs text-muted-foreground"
          data-testid="gates-cleanup-note"
        >
          Coord asks this when it will not delete a finished branch by itself.
          Your answer closes the question; it does not delete the branch.
        </p>
      )}

      {asApprovals && !(hideTableWhenEmpty && gates.length === 0) && (
        <div
          ref={pinned ? pinnedRef : undefined}
          tabIndex={pinned ? -1 : undefined}
          className="rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ApprovalList
            gates={rows}
            openGate={openGate}
            onToggle={(id) => setOpenGate(openGate === id ? null : id)}
            onActed={onActed}
            withheldReason={withheldReason}
            waited={formatAge}
            snoozeBadge={(g) => <SnoozeBadge gate={g} />}
            renderDetail={(g) => (
              <GateDetail
                gate={g}
                bandIndex={bandIndex}
                continuation={continuationByGate.get(g.gate_id) ?? null}
              />
            )}
            empty={
              otherKinds.length > 0 ? (
                <>
                  {emptyKindText({
                    kind: approvalKind,
                    muted: view === "muted-approvals",
                    searching,
                    complete: oldestFirstComplete,
                  })}
                  {otherKinds.map((kind) => (
                    <Fragment key={kind}>
                      {" "}
                      <Button
                        variant="link"
                        size="sm"
                        className="h-auto p-0"
                        onClick={() => setApprovalKind(kind)}
                      >
                        Show {byKind[kind].length} under {KIND_LABEL[kind]}
                      </Button>
                    </Fragment>
                  ))}
                </>
              ) : (
                (emptyMessage ?? "No approval matches this search.")
              )
            }
          />
        </div>
      )}

      {!asApprovals && !(hideTableWhenEmpty && gates.length === 0) && (
        <div
          className="overflow-x-auto rounded-md border border-border focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          ref={pinned ? pinnedRef : undefined}
          tabIndex={pinned ? -1 : undefined}
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>
                  <GlossaryTerm id="gate">Gate</GlossaryTerm>
                </TableHead>
                <TableHead>Measures</TableHead>
                <TableHead>Progress</TableHead>
                <TableHead>Expected finish</TableHead>
                <TableHead>Verdict</TableHead>
                <TableHead>
                  <GlossaryTerm id="continuation">Continuation</GlossaryTerm>
                </TableHead>
                <TableHead>Age</TableHead>
                <TableHead>Last evaluated</TableHead>
                <TableHead>Flags</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length === 0 ? (
                <TableRow>
                  <TableCell
                    colSpan={colCount}
                    className="text-center text-sm text-muted-foreground italic py-6"
                    data-testid="gates-table-empty-row"
                  >
                    {emptyMessage ?? (
                      <>
                        No <GlossaryTerm id="gate">gates</GlossaryTerm> match
                        the current filters.
                      </>
                    )}
                  </TableCell>
                </TableRow>
              ) : (
                rows.map((g) => {
                  const expanded = openGate === g.gate_id;
                  const status = deriveGateStatus(g);
                  const continuation =
                    continuationByGate.get(g.gate_id) ?? null;
                  const Chevron = expanded ? ChevronDown : ChevronRight;
                  const gateCell = (
                    <TableCell className="max-w-[18rem]">
                      <div className="flex items-center gap-1.5">
                        <Chevron
                          className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
                          aria-hidden
                        />
                        <span
                          className="truncate text-sm font-medium"
                          title={g.title}
                        >
                          {g.title}
                        </span>
                        {/* The short gate id stays on the COLLAPSED row: it
                      is the handle the search box prefix-matches on,
                      so folding it away would hide the thing a
                      deep-linked operator pastes. It rides inline
                      rather than on a line of its own. */}
                        <GateIdCell gate={g} />
                      </div>
                    </TableCell>
                  );
                  const verdictCell = (
                    <TableCell>
                      {/* R3 — one audited badge where there used to be a
                    verdict badge PLUS a separate red "stale" word in
                    the next column. */}
                      <StatusBadge
                        status={status}
                        palette={GATE_STATUS_PALETTE}
                      />
                    </TableCell>
                  );
                  const flagsCell = (
                    <TableCell>
                      <div className="flex flex-wrap gap-1">
                        {/* Archived chip — with "Show archived gates" on,
                      the page mixes live gates with retention-archived
                      history; this says which row is which. */}
                        {g.archived_at && (
                          <Badge
                            variant="outline"
                            title={`archived ${formatAbsolute(g.archived_at)}`}
                            data-testid="gates-archived"
                          >
                            archived
                          </Badge>
                        )}
                        {g.muted && <Badge variant="secondary">muted</Badge>}
                        <SnoozeBadge gate={g} />
                        {/* Gate-class chip — registrant self-classification
                      (free vocabulary; NULL/absent = unclassified → no
                      chip, identical to today). */}
                        {g.gate_class && (
                          <Badge
                            variant="outline"
                            className="font-mono"
                            data-testid="gates-gate-class"
                          >
                            {g.gate_class}
                          </Badge>
                        )}
                      </div>
                    </TableCell>
                  );
                  const actionsCell = (
                    <TableCell
                      className="text-right"
                      // The action buttons open dialogs; a click here must
                      // not toggle the row underneath them.
                      onClick={(e) => e.stopPropagation()}
                    >
                      {withheldReason(g.gate_id) ? (
                        <span
                          className="text-xs text-muted-foreground"
                          data-testid="gates-actions-withheld"
                        >
                          {withheldReason(g.gate_id)}
                        </span>
                      ) : (
                        <GateActions
                          gate={g}
                          onActed={() => onActed(g.gate_id)}
                        />
                      )}
                    </TableCell>
                  );
                  return (
                    <Fragment key={g.gate_id}>
                      <TableRow
                        data-testid="gates-table-row"
                        data-expanded={expanded ? "true" : "false"}
                        onClick={() => setOpenGate(expanded ? null : g.gate_id)}
                        // R4 — a 2px left border, not a coloured row: the body
                        // stays neutral so 40 rows read when 6 are red.
                        {...rowAccentProps(status, "cursor-pointer")}
                      >
                        {gateCell}
                        <TableCell className="max-w-[16rem]">
                          <div
                            className="truncate text-xs text-muted-foreground"
                            title={g.measures}
                          >
                            {g.measures}
                          </div>
                        </TableCell>
                        <TableCell>
                          <ProgressCell gate={g} />
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-sm">
                          {formatEta(g)}
                        </TableCell>
                        {verdictCell}
                        <TableCell>
                          <ContinuationCell status={continuation} />
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-sm tabular-nums">
                          {formatAge(g.age_secs)}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          {g.evaluated_at ? (
                            <span
                              className="text-sm text-muted-foreground"
                              title={formatAbsolute(g.evaluated_at)}
                            >
                              {formatRelative(g.evaluated_at)}
                            </span>
                          ) : (
                            <span className="text-sm text-muted-foreground">
                              never
                            </span>
                          )}
                        </TableCell>
                        {flagsCell}
                        {actionsCell}
                      </TableRow>
                      {expanded && (
                        // D2 — a full-width cell spanning all nine columns.
                        <TableRow
                          data-testid="gates-table-row-detail"
                          className="hover:bg-transparent"
                        >
                          <TableCell colSpan={colCount} className="p-0">
                            <GateDetail
                              gate={g}
                              bandIndex={bandIndex}
                              continuation={continuation}
                            />
                          </TableCell>
                        </TableRow>
                      )}
                    </Fragment>
                  );
                })
              )}
            </TableBody>
          </Table>
        </div>
      )}
      {footer}
    </div>
  );
}

/**
 * R5's detail, in the shared host and the fixed slot order.
 *
 * Every slot here previously rendered as an extra stacked line on the
 * collapsed row (see the table in this file's header). `raw` carries the full
 * gate id, the anchor ids and the audience — R8's rule that raw ids appear in
 * the expansion and nowhere else.
 */
function GateDetail({
  gate,
  bandIndex,
  continuation,
}: {
  gate: GateOverviewRow;
  bandIndex: ReadonlyMap<string, ClearanceRuleBand> | null;
  /** The row's derived continuation status, hoisted so the collapsed cell and
   *  this panel can never disagree about the same gate. `null` = no
   *  continuation is attached. */
  continuation: ContinuationStatus | null;
}) {
  const status = deriveGateStatus(gate);
  const anchorId =
    gate.plan_slug ?? gate.work_unit_slug ?? gate.work_unit_id ?? null;
  const computedAt = gate.progress.computed_at ?? null;
  // The register-time INTENT — "clearing this opens a terminal on <device>" —
  // is only worth saying while it is still a prediction. Once anything has
  // dispatched, been cancelled or expired, what actually happened (the
  // `problems`/`history` slots below) is the answer, and repeating the
  // intention beside it invites reading the plan as the outcome. A drain
  // expiry on a continuation coord reports HELD is not an outcome — the
  // fanout still dispatches it — so the intent stays true there.
  const intent =
    !gate.continuation_dispatched_at &&
    !gate.continuation_cancelled_at &&
    (!gate.continuation_expired_at || heldBySiblingHolders(gate).length > 0)
      ? summarizeContinuation(
          // `GateOverviewRow` types the payload as opaque JSON (coord returns
          // it verbatim); `summarizeContinuation` reads two optional string
          // fields off it and tolerates every other shape, so the narrowing is
          // safe and no runtime claim rides on it.
          gate.continuation_spawn as ContinuationSpawn | null
        )
      : null;
  const hasShadowReap = Boolean(gate.shadow_reap_signal);
  const hasContinuationProblem =
    continuation != null && continuation.status.attention !== "none";
  return (
    <RecordDetail
      className="rounded-none border-x-0 border-b-0"
      data-testid="gates-row-detail"
      why={
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground">
            {status.reason ?? gate.measures}
          </p>
          {(anchorId || gate.phase_name) && (
            <p className="text-xs text-muted-foreground/80">
              Anchored to{" "}
              <span className="font-medium text-foreground">
                {anchorId ?? "an unnamed unit"}
              </span>
              {gate.phase_name ? ` · ${gate.phase_name}` : ""}
            </p>
          )}
          {intent && (
            <p
              className="text-xs text-muted-foreground/80"
              data-testid="gates-continuation-intent"
            >
              {intent}
            </p>
          )}
        </div>
      }
      problems={
        // Wrapped ONLY when at least one child renders. `<RecordDetail>`
        // promises an absent slot leaves no gap, and it enforces that for
        // `raw` alone — an always-present wrapper here would draw a 12px gap
        // at the head of every panel whose gate is neither would-reaped nor
        // carrying a continuation problem, which is most of them.
        hasShadowReap || hasContinuationProblem ? (
          <div className="space-y-2">
            {hasShadowReap && <ShadowReapEvidence gate={gate} />}
            {hasContinuationProblem && (
              <ContinuationProblem status={continuation} />
            )}
          </div>
        ) : null
      }
      history={
        <div className="space-y-1">
          {computedAt && (
            <p
              className={`text-[11px] ${isSweepOverdue(gate) ? "text-red-200" : "text-muted-foreground/70"}`}
              title={`progress computed ${formatAbsolute(computedAt)}`}
              data-testid="gates-progress-freshness"
            >
              Progress computed {formatRelative(computedAt)}
              {isSweepOverdue(gate)
                ? " — coord's sweep is overdue on this gate."
                : "."}
            </p>
          )}
          <ContinuationTimeline gate={gate} />
          <ClearanceProvenanceLine gate={gate} bandIndex={bandIndex} />
        </div>
      }
      raw={
        <div className="break-all font-mono text-[10px] text-muted-foreground/60">
          gate_id: {gate.gate_id} · verdict: {gate.verdict} · audience:{" "}
          {gate.clearance_audience}
          {gate.gate_class ? ` · class: ${gate.gate_class}` : ""}
          {gate.claim_kind ? ` · claim: ${gate.claim_kind}` : ""}
          {gate.resource_key ? `:${gate.resource_key}` : ""}
          {gate.plan_id ? ` · plan_id: ${gate.plan_id}` : ""}
          {gate.work_unit_id ? ` · work_unit_id: ${gate.work_unit_id}` : ""}
          {continuation ? ` · continuation: ${continuation.status.kind}` : ""}
          {gate.continuation_action
            ? ` · action: ${gate.continuation_action}`
            : ""}
          {continuation?.rawOutcome
            ? ` · consumed_outcome: ${continuation.rawOutcome}`
            : ""}
          {continuation?.deferral
            ? ` · deferred_count: ${
                continuation.deferral.countKnown
                  ? continuation.deferral.count
                  : "unknown"
              }`
            : ""}
          {continuation?.deferral?.rawReason
            ? ` · deferred_reason: ${continuation.deferral.rawReason}`
            : ""}
          {gate.continuation_expired_reason
            ? ` · expired_reason: ${gate.continuation_expired_reason}`
            : ""}
        </div>
      }
    />
  );
}

/** Sort weight for ETA: soonest future first; missing/none → +Infinity. */
function etaSortValue(g: GateOverviewRow): number {
  if (g.progress.eta_confidence === "none" || !g.progress.eta)
    return Number.POSITIVE_INFINITY;
  const t = new Date(g.progress.eta).getTime();
  return Number.isNaN(t) ? Number.POSITIVE_INFINITY : t;
}
