"use client";

/** The plans of a session group, and what waits there for the operator. */

import { RecordList } from "@/components/console";
import { CoordAdminOnly } from "@/components/admin/coord/CoordAdminOnly";
import { AskEntry } from "@/components/admin/coord/plan-progress/NeedsYou";
import { PlanListLine } from "@/components/admin/coord/plan-progress/PlanListLine";
import {
  SectionHead,
  TextButton,
  useShown,
} from "@/components/admin/coord/plan-progress/planPageParts";
import type {
  GroupAsk,
  GroupPlan,
} from "@/components/admin/coord/subprojects/groupPlans";
import type { MemberPreset } from "@/components/admin/coord/subprojects/SubprojectDialogs";

const FIRST_ASKS = 3;
const FIRST_PLANS = 12;

/** What only the operator can do, the longest wait first. */
export function GroupAsks({
  asks,
  now,
}: {
  asks: readonly GroupAsk[];
  now: number;
}) {
  const { shown, more } = useShown(asks, FIRST_ASKS, "waiting for you");
  if (asks.length === 0) return null;
  return (
    <div className="max-w-5xl space-y-2" data-testid="coord-subproject-asks">
      <ul className="divide-y divide-border rounded-md border border-border">
        {shown.map(({ key, plan, title, ask, more: others }) => (
          <AskEntry
            key={key}
            plan={plan === null ? null : { slug: plan, title: title ?? plan }}
            ask={ask}
            more={others}
            now={now}
          />
        ))}
      </ul>
      {more}
    </div>
  );
}

/** The plan that the group is named after, when it belongs to another one. */
export function PlanOutside({ plan }: { plan: GroupPlan }) {
  return (
    <div
      className="max-w-5xl space-y-1"
      data-testid="coord-subproject-outside-plan"
    >
      <p className="text-xs text-muted-foreground">
        Its first session was named after a plan that does not belong to it:
      </p>
      <RecordList
        items={[plan]}
        itemKey={({ line }) => line.slug}
        renderRow={({ line }, { expanded, onToggle, rowKey }) => (
          <PlanListLine
            line={line}
            expanded={expanded}
            onToggle={onToggle}
            rowKey={rowKey}
          />
        )}
      />
    </div>
  );
}

export function GroupPlans({
  plans,
  onMove,
}: {
  plans: readonly GroupPlan[];
  onMove: (preset: MemberPreset) => void;
}) {
  const { shown, more } = useShown(plans, FIRST_PLANS, "plans");
  return (
    <section
      className="min-w-0 space-y-2"
      aria-labelledby="group-plans"
      data-testid="coord-subproject-plans"
    >
      <SectionHead id="group-plans" title="Plans" />
      <RecordList
        items={shown}
        itemKey={({ line }) => line.slug}
        renderRow={({ line, unit }, { expanded, onToggle, rowKey }) => (
          <PlanListLine
            line={line}
            expanded={expanded}
            onToggle={onToggle}
            rowKey={rowKey}
            action={
              unit !== null && (
                <CoordAdminOnly>
                  <TextButton
                    onClick={() =>
                      onMove({
                        kind: "work_unit",
                        id: unit.work_unit_id,
                        label: `“${line.title}”`,
                      })
                    }
                    data-testid="coord-subproject-unit-move"
                  >
                    Move or remove…
                  </TextButton>
                </CoordAdminOnly>
              )
            }
            data-testid="coord-subproject-unit-row"
          />
        )}
      />
      {more}
    </section>
  );
}
