"use client";

/**
 * PlanOfAttackPanel — coord's tenant-wide ranked work list, at the top of the
 * pipeline page (D2/D3 of plan
 * `2026-12-21-coord-derives-each-prs-next-step-and-a-plan-of-attack`).
 *
 * It answers the question the per-PR rows cannot: *which red PR do I fix
 * first?* — fleet blockers first, then shared-cause clusters, then single PRs
 * in coord's rank order, then what is already claimed by a live session, and
 * last what needs nobody. coord does the ranking; this panel only reads it.
 *
 * ## Three states, never conflated (R6, `silent-empty-is-unknown`)
 *
 * - **unavailable** — coord (or this web backend) does not serve the route
 *   yet. One muted line says so. It is NOT "nothing to do", and the page's
 *   per-PR derivation below is unaffected.
 * - **unreadable** — the read failed. Said in words, in the ignorance amber.
 * - **loaded** — the plan, even when empty (an empty served list IS a reading).
 *
 * ## Transport
 *
 * The panel owns its read: on mount, then every {@link PLAN_OF_ATTACK_POLL_MS}
 * while the tab is visible, single-flight. It sits ABOVE its
 * `CollapsiblePanel` deliberately — the summary badges (blockers, work items)
 * are the signal R7 says must survive a collapsed panel, and they need the
 * data. One slow poll is the cost of that.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Crosshair, ExternalLink, ShieldQuestion } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  CollapsiblePanel,
  RecordDetail,
  RecordList,
  RecordRow,
} from "@/components/console";
import {
  AUTHOR_RED,
  rowAccentProps,
  UNKNOWN_AMBER,
} from "@/components/console/statusRow";
import { operationsErrorMessage } from "@/lib/api/operations/base";
import {
  fetchPlanOfAttack,
  type PlanOfAttackRead,
} from "@/lib/api/operations/prMerge";
import type { PlanOfAttack, PlanOfAttackWorkItem } from "./mergeTypes";
import { NextStepCell } from "./NextStepView";
import {
  fleetBlockerLabel,
  fleetBlockerReasonLabel,
  fleetBlockers,
  noActionLabel,
  noActionTallies,
  ownerReading,
  parseNextStep,
  parsePrRef,
  rankedWorkItems,
  shortSessionId,
  workItemKey,
  workItemLabel,
} from "./nextStepStatus";

/** coord's ranking moves slowly; once a minute is plenty. */
export const PLAN_OF_ATTACK_POLL_MS = 60_000;

type PanelState =
  | { phase: "loading" }
  | { phase: "read"; read: PlanOfAttackRead }
  | { phase: "error"; message: string };

function usePlanOfAttack(): PanelState {
  const [state, setState] = useState<PanelState>({ phase: "loading" });
  const inFlight = useRef(false);
  const read = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      const r = await fetchPlanOfAttack();
      setState({ phase: "read", read: r });
    } catch (err) {
      setState({
        phase: "error",
        message: operationsErrorMessage(err),
      });
    } finally {
      inFlight.current = false;
    }
  }, []);
  useEffect(() => {
    void read();
    const t = setInterval(() => {
      if (!document.hidden) void read();
    }, PLAN_OF_ATTACK_POLL_MS);
    return () => clearInterval(t);
  }, [read]);
  return state;
}

function PrRefLink({ refValue }: { refValue: unknown }) {
  const ref = parsePrRef(refValue);
  if (!ref) {
    return (
      <span className="font-mono text-xs">
        {typeof refValue === "string" ? refValue : "unreadable PR ref"}
      </span>
    );
  }
  return (
    <a
      href={ref.href}
      target="_blank"
      rel="noopener noreferrer"
      className="font-mono text-xs text-primary hover:underline inline-flex items-center gap-0.5"
      data-testid="plan-of-attack-pr-link"
    >
      {ref.label}
      <ExternalLink className="h-3 w-3" />
    </a>
  );
}

function WorkItemDetail({ item }: { item: PlanOfAttackWorkItem }) {
  const step = parseNextStep(item.next_step);
  const prs = Array.isArray(item.prs) ? item.prs : [];
  return (
    <RecordDetail
      why={
        <>
          {item.why && (
            <p className="m-0 text-xs text-foreground/85">{item.why}</p>
          )}
          {step?.summary && (
            <p className="m-0 text-xs text-muted-foreground">{step.summary}</p>
          )}
        </>
      }
      problems={
        <>
          {item.kind === "pr" && item.pr && (
            <p className="m-0">
              <PrRefLink refValue={item.pr} />
            </p>
          )}
          {prs.length > 0 && (
            <div data-testid="plan-of-attack-cluster-prs">
              <p className="m-0 text-xs text-muted-foreground">
                {prs.length} PR{prs.length === 1 ? "" : "s"} share this cause:
              </p>
              <ul className="m-0 pl-4 flex flex-wrap gap-x-3 gap-y-0.5">
                {prs.map((p, i) => (
                  <li key={typeof p === "string" ? p : i}>
                    <PrRefLink refValue={p} />
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      }
    />
  );
}

function WorkItemRow({
  item,
  expanded,
  onToggle,
  claimed,
}: {
  item: PlanOfAttackWorkItem;
  expanded: boolean;
  onToggle: () => void;
  claimed: boolean;
}) {
  const step = parseNextStep(item.next_step);
  const owner = step ? ownerReading(step) : null;
  const kind = item.session_kind ?? step?.session_kind ?? null;
  return (
    <RecordRow
      data-testid={
        claimed ? "plan-of-attack-claimed-item" : "plan-of-attack-item"
      }
      expanded={expanded}
      onToggle={onToggle}
      identity={typeof item.rank === "number" ? `#${item.rank}` : "–"}
      label={workItemLabel(item)}
      status={
        step ? (
          <NextStepCell step={step} />
        ) : kind ? (
          <Badge variant="secondary" className="text-[11px] font-mono shrink-0">
            {kind}
          </Badge>
        ) : undefined
      }
      reason={
        claimed && owner?.state === "held"
          ? `claimed by ${shortSessionId(owner.owner.session_id)}`
          : (item.why ?? undefined)
      }
    >
      <WorkItemDetail item={item} />
    </RecordRow>
  );
}

function WorkItemList({
  items,
  claimed,
}: {
  items: PlanOfAttackWorkItem[];
  claimed: boolean;
}) {
  return (
    <RecordList
      items={items}
      itemKey={(item, i) => workItemKey(item, i)}
      renderRow={(item, ctx) => (
        <WorkItemRow
          item={item}
          expanded={ctx.expanded}
          onToggle={ctx.onToggle}
          claimed={claimed}
        />
      )}
      empty={
        <p className="text-xs text-muted-foreground m-0">
          {claimed
            ? "No work item is claimed by a live session."
            : "coord ranked no work items."}
        </p>
      }
    />
  );
}

function PlanBody({ plan }: { plan: PlanOfAttack }) {
  const blockers = fleetBlockers(plan);
  const items = rankedWorkItems(plan.work_items);
  const claimed = rankedWorkItems(plan.claimed);
  const tallies = noActionTallies(plan);
  const talliesServed =
    typeof plan.no_action === "object" && plan.no_action !== null;
  return (
    <div className="space-y-3" data-testid="plan-of-attack-body">
      <section className="space-y-1">
        <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider m-0">
          Fleet blockers
        </h3>
        {blockers === null ? (
          <p className="text-xs text-muted-foreground m-0">
            coord did not say whether anything blocks the whole fleet.
          </p>
        ) : blockers.length === 0 ? (
          <p className="text-xs text-muted-foreground m-0">
            Nothing blocks the whole fleet.
          </p>
        ) : (
          <ul className="m-0 p-0 list-none space-y-1">
            {blockers.map((b, i) => (
              <li
                key={`${String(b.kind)}:${i}`}
                data-testid="plan-of-attack-blocker"
                // coord's raw reason token stays reachable for a maintainer,
                // off the primary surface (R8).
                title={typeof b.reason === "string" ? b.reason : undefined}
                {...rowAccentProps(
                  { attention: "author" },
                  "pl-2 py-0.5 text-xs"
                )}
              >
                <span className="font-semibold">
                  {fleetBlockerLabel(b.kind)}
                </span>
                {typeof b.affected_prs === "number" && (
                  <span className="text-muted-foreground">
                    {" "}
                    · {b.affected_prs} PR{b.affected_prs === 1 ? "" : "s"}
                  </span>
                )}
                {fleetBlockerReasonLabel(b.reason) && (
                  <span className="text-muted-foreground">
                    {" "}
                    — {fleetBlockerReasonLabel(b.reason)}
                  </span>
                )}
                {typeof b.remedy === "string" && b.remedy && (
                  <span className="block text-foreground/80">{b.remedy}</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-1">
        <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider m-0">
          Work, in order
        </h3>
        <WorkItemList items={items} claimed={false} />
      </section>

      {claimed.length > 0 && (
        <section className="space-y-1" data-testid="plan-of-attack-claimed">
          <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider m-0">
            Claimed by a live session
          </h3>
          <WorkItemList items={claimed} claimed />
        </section>
      )}

      <section className="space-y-1" data-testid="plan-of-attack-no-action">
        <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider m-0">
          Needs no one
        </h3>
        {!talliesServed ? (
          <p className="text-xs text-muted-foreground m-0">–</p>
        ) : tallies.length === 0 ? (
          <p className="text-xs text-muted-foreground m-0">None.</p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {tallies.map(([action, n]) => (
              <Badge
                key={action}
                variant="outline"
                className="text-[11px] font-normal"
              >
                {n} {noActionLabel(action)}
              </Badge>
            ))}
          </div>
        )}
      </section>

      {plan.generated_at && (
        <p className="text-[11px] text-muted-foreground m-0">
          ranked by coord at {plan.generated_at}
        </p>
      )}
    </div>
  );
}

export function PlanOfAttackPanel() {
  const state = usePlanOfAttack();

  if (state.phase === "read" && !state.read.available) {
    return (
      <p
        className="text-xs text-muted-foreground m-0"
        data-testid="plan-of-attack-unavailable"
        data-reason={state.read.reason}
      >
        Plan of attack: coord does not serve a plan of attack yet. Each PR below
        shows the page&apos;s own reading of its status instead.
      </p>
    );
  }

  const plan =
    state.phase === "read" && state.read.available ? state.read.plan : null;
  const blockerCount = plan ? (fleetBlockers(plan)?.length ?? null) : null;
  const itemCount = plan ? rankedWorkItems(plan.work_items).length : null;

  const summary = (
    <span className="flex items-center gap-1.5">
      {state.phase === "error" ? (
        <Badge variant="outline" className={`text-[11px] ${UNKNOWN_AMBER}`}>
          unreadable
        </Badge>
      ) : (
        <>
          {blockerCount !== null && blockerCount > 0 && (
            <Badge variant="outline" className={`text-[11px] ${AUTHOR_RED}`}>
              ✕ {blockerCount} fleet blocker{blockerCount === 1 ? "" : "s"}
            </Badge>
          )}
          <Badge variant="outline" className="text-[11px] font-normal">
            {itemCount === null ? "–" : itemCount} work item
            {itemCount === 1 ? "" : "s"}
          </Badge>
        </>
      )}
    </span>
  );

  return (
    <CollapsiblePanel
      data-testid="plan-of-attack"
      storageKey="pipeline:plan-of-attack"
      defaultOpen
      icon={<Crosshair className="h-4 w-4" />}
      title="Plan of attack"
      summary={summary}
    >
      {state.phase === "loading" ? (
        <p className="text-xs text-muted-foreground m-0">
          Reading coord&apos;s plan…
        </p>
      ) : state.phase === "error" ? (
        <p
          className="text-xs text-muted-foreground m-0 flex items-start gap-1"
          data-testid="plan-of-attack-error"
        >
          <ShieldQuestion className="h-3 w-3 shrink-0 mt-0.5" />
          The plan of attack could not be read, so what to do first is unknown
          here: {state.message}
        </p>
      ) : plan ? (
        <PlanBody plan={plan} />
      ) : null}
    </CollapsiblePanel>
  );
}
