"use client";

/**
 * NextStepView — how a pipeline row shows coord's `next_step` (D1 of plan
 * `2026-12-21-coord-derives-each-prs-next-step-and-a-plan-of-attack`).
 *
 * Two pieces, by the R2/R5 split: `NextStepCell` is the row-line form (the
 * action badge plus a few short chips), `NextStepDetail` is the expanded form
 * (everything coord said, in words). Both are presentation over
 * `nextStepStatus.ts`, which owns every label and the colour table (R3, R8).
 *
 * Neither is rendered for a row whose `next_step` is absent: that row keeps
 * the page's own derived status unchanged (`MergePipeline`), because absence
 * is UNKNOWN and must not read as "nothing to do".
 */

import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import {
  AUTHOR_RED,
  CI_YELLOW,
  INERT,
  STATUS_BADGE_CLASS,
  StatusBadge,
  UNKNOWN_AMBER,
  WAITING_AMBER,
  type StatusPalette,
} from "@/components/console/statusRow";
import type { NextStep } from "./mergeTypes";
import {
  NEXT_STEP_AUTHOR_GLYPH_ACTORS,
  actorLabel,
  blockerKindLabel,
  etaBasisLabel,
  stepBlockers,
  attemptsCount,
  evidenceLabel,
  nextStepRowStatus,
  ownerReading,
  parsePrRef,
  queueLabel,
  sessionKindLabel,
  shortSessionId,
  type NextStepActorKind,
} from "./nextStepStatus";

/**
 * Actor → badge class, built only from `statusRow`'s families (§4.1). The
 * attention table it must agree with is `NEXT_STEP_ATTENTION_BY_ACTOR` in
 * `nextStepStatus.ts`; `consoleSurfaces.ts` audits the pair.
 */
export const NEXT_STEP_ACTOR_CLASS: Readonly<
  Record<NextStepActorKind, string>
> = {
  author: AUTHOR_RED,
  agent_session: AUTHOR_RED,
  operator: AUTHOR_RED,
  coord: WAITING_AMBER,
  coord_train: STATUS_BADGE_CLASS.landing,
  ci: CI_YELLOW,
  nobody: INERT,
  unknown: UNKNOWN_AMBER,
};

/** The next-step badge palette — audited in `consoleSurfaces.ts`. */
export const NEXT_STEP_PALETTE: StatusPalette<NextStepActorKind> = {
  badgeClass: NEXT_STEP_ACTOR_CLASS,
  authorGlyphKinds: NEXT_STEP_AUTHOR_GLYPH_ACTORS,
};

const CHIP = "text-[11px] font-normal shrink-0";

/** The row-line form: action badge, actor, session kind, and short facts. */
export function NextStepCell({ step }: { step: NextStep }) {
  const status = nextStepRowStatus(step);
  const kind = sessionKindLabel(step);
  const attempts = attemptsCount(step);
  const evidence = evidenceLabel(step);
  const queue = queueLabel(step);
  const owner = ownerReading(step);
  return (
    <span
      className="flex items-center gap-1 shrink-0 min-w-0"
      data-testid="next-step-cell"
      data-next-step-action={step.action}
      data-next-step-actor={step.actor}
    >
      <StatusBadge status={status} palette={NEXT_STEP_PALETTE} />
      <Badge variant="outline" className={CHIP} data-testid="next-step-actor">
        {actorLabel(step.actor)}
      </Badge>
      {kind && (
        <Badge
          variant="secondary"
          className={`${CHIP} font-mono`}
          data-testid="next-step-session-kind"
        >
          {kind}
        </Badge>
      )}
      {owner.state === "unknown" && (
        // Unknown is said on the row, so it never looks like "nobody holds it"
        // (which renders no chip at all).
        <Badge
          variant="outline"
          className={`${CHIP} border-dashed text-muted-foreground`}
          data-testid="next-step-owner-unknown-chip"
        >
          owner unknown
        </Badge>
      )}
      {owner.state === "held" && (
        <Badge
          variant="outline"
          className={`${CHIP} font-mono`}
          title={owner.owner.session_id}
          data-testid="next-step-owner"
        >
          held by {shortSessionId(owner.owner.session_id)}
        </Badge>
      )}
      {attempts !== null && attempts > 0 && (
        <Badge
          variant="outline"
          className={CHIP}
          data-testid="next-step-attempts"
          title={`${attempts} earlier attempt${attempts === 1 ? "" : "s"} at this PR`}
        >
          {attempts}× tried
        </Badge>
      )}
      {queue && (
        <Badge variant="outline" className={CHIP} data-testid="next-step-queue">
          {queue}
        </Badge>
      )}
      {evidence && (
        <Badge
          variant="outline"
          className={`${CHIP} border-dashed text-muted-foreground`}
          data-testid="next-step-evidence"
        >
          {evidence}
        </Badge>
      )}
    </span>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-2 text-xs">
      <dt className="text-muted-foreground shrink-0 w-28">{label}</dt>
      <dd className="m-0 min-w-0 break-words">{children}</dd>
    </div>
  );
}

function PrLink({ refText }: { refText: string }) {
  const ref = parsePrRef(refText);
  if (!ref) return <span className="font-mono">{refText}</span>;
  return (
    <a
      href={ref.href}
      target="_blank"
      rel="noopener noreferrer"
      className="font-mono text-primary hover:underline"
    >
      {ref.label}
    </a>
  );
}

/**
 * The expanded form: what coord decided, who does it, and every input it
 * served. `derivedLabel` is the page's own status for the same PR, shown so an
 * operator can see where the client derivation and coord disagree.
 */
export function NextStepDetail({
  step,
  derivedLabel,
}: {
  step: NextStep;
  derivedLabel: string;
}) {
  const owner = ownerReading(step);
  const kind = sessionKindLabel(step);
  const attempts = step.attempts;
  const sig = step.failure_signature;
  const blockers = stepBlockers(step);
  const unblocks = Array.isArray(step.unblocks)
    ? step.unblocks.filter((u): u is string => typeof u === "string")
    : [];
  const eta = step.eta;
  const basis = etaBasisLabel(eta?.basis);
  return (
    <div className="space-y-1.5" data-testid="next-step-detail">
      <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider m-0">
        Next step (from coord)
      </p>
      {step.summary && (
        <p className="text-[13px] text-foreground/85 m-0">{step.summary}</p>
      )}
      <dl className="m-0 space-y-0.5">
        <Fact label="Who acts">{actorLabel(step.actor)}</Fact>
        {kind && <Fact label="Session">{kind}</Fact>}
        <Fact label="Held by">
          {owner.state === "held" ? (
            <span className="font-mono">
              {owner.owner.session_id}
              {owner.owner.via ? ` (${owner.owner.via})` : ""}
            </span>
          ) : owner.state === "none" ? (
            "nobody"
          ) : (
            <span data-testid="next-step-owner-unknown">unknown</span>
          )}
        </Fact>
        {attempts && typeof attempts.count === "number" && (
          <Fact label="Attempts">
            {attempts.count}
            {attempts.scope === "chain" ? " across the supersession chain" : ""}
          </Fact>
        )}
        <Fact label="Evidence">{evidenceLabel(step) ?? "fresh verdict"}</Fact>
        {step.action === "land_in_train" && (
          <Fact label="Merge train">
            <span title={eta?.expected_land_at ?? undefined}>
              {queueLabel(step)}
              {basis ? ` (${basis})` : ""}
            </span>
          </Fact>
        )}
        {sig && Array.isArray(sig.checks) && sig.checks.length > 0 && (
          <Fact label="Failing checks">
            {sig.checks.join(", ")}
            {typeof sig.cluster_size === "number" && sig.cluster_size > 1
              ? ` · shared by ${sig.cluster_size} open PRs`
              : ""}
            {sig.red_on_default_branch === true
              ? " · also red on the default branch"
              : sig.red_on_default_branch === false
                ? " · green on the default branch"
                : ""}
          </Fact>
        )}
        {blockers.length > 0 && (
          <Fact label="Blocked by">
            {blockers.map((b, i) => (
              <span key={`${String(b.kind)}:${b.ref ?? i}`}>
                {i > 0 && ", "}
                {b.kind === "pr" && typeof b.ref === "string" ? (
                  <PrLink refText={b.ref} />
                ) : (
                  `${blockerKindLabel(b.kind)}${typeof b.ref === "string" ? ` ${b.ref}` : ""}`
                )}
              </span>
            ))}
          </Fact>
        )}
        {unblocks.length > 0 && (
          <Fact label="Unblocks">
            {unblocks.map((u, i) => (
              <span key={u}>
                {i > 0 && ", "}
                <PrLink refText={u} />
              </span>
            ))}
          </Fact>
        )}
        <Fact label="Page's own read">{derivedLabel}</Fact>
      </dl>
      {step.reason_code && (
        <p className="text-[11px] font-mono text-muted-foreground m-0">
          decided by: {step.reason_code}
        </p>
      )}
    </div>
  );
}
