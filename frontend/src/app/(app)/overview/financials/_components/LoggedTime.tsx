"use client";

/**
 * Logged time: who worked, when, on what. Anyone on the team adds and changes
 * their own; whoever may edit the project's costs may also do it for others.
 * The server says which entries the viewer may change (`editable`), and the
 * others carry no controls.
 *
 * Roles and phases come from the baseline estimate, the one that prices time
 * and that "Estimate against actual" compares with.
 */

import { useCallback, useMemo } from "react";
import { LoadFailure } from "@/components/overview/LoadFailure";
import { Skeleton } from "@/components/ui/skeleton";
import { deleteEffortEntry } from "@/components/overview/editing/api";
import { useCanEdit } from "@/components/overview/editing/permissions";
import { useResourceList } from "@/components/overview/editing/useResource";
import { useOverviewPin } from "@/components/overview/view-context";
import { COST_ENTRIES, type CostSummary } from "../../_lib/costs-api";
import { arrangeNewestFirst } from "../../_lib/costs";
import {
  byDayWorked,
  effortBody,
  effortTable,
  effortToRow,
  effortWritable,
  type EffortRow,
} from "../../_lib/effort";
import {
  EFFORT_ENTRIES,
  EFFORT_ENTRIES_PATH,
  type EffortEntry,
  type TimeChoices,
} from "../../_lib/effort-api";
import { formatDay } from "../../_lib/timeline";
import { RecordSection } from "./RecordSection";

const NO_ENTRIES: EffortEntry[] = [];
const NO_CHOICES: TimeChoices = { roles: [], phases: [] };

export function LoggedTime({
  projectId,
  hold,
  billing,
  choices,
  onWritten,
}: {
  projectId: string | null;
  hold: boolean;
  /** How the project bills labour; null while the totals load. */
  billing: NonNullable<CostSummary["labour"]>["billing"] | null;
  /** The baseline estimate's roles and phases; null until they are known. */
  choices: TimeChoices | null;
  onWritten: () => void;
}) {
  const pin = useOverviewPin();
  const canLog = useCanEdit(EFFORT_ENTRIES);
  // Other people's time follows the same rule as the costs themselves.
  const canEditCosts = useCanEdit(COST_ENTRIES);
  const forOthers = canLog && canEditCosts;
  const { list, create, update, drop, replace } = useResourceList<EffortEntry>(
    EFFORT_ENTRIES_PATH,
    { hold, reloadKey: projectId }
  );
  const entries = list.state === "ready" ? list.items : NO_ENTRIES;
  const dayRates = billing === "day_rates";
  const { roles, phases } = choices ?? NO_CHOICES;
  const table = useMemo(
    () => effortTable({ roles, phases, forOthers, dayRates }, entries),
    [roles, phases, forOthers, dayRates, entries]
  );
  const arrange = useCallback(
    (items: EffortEntry[], added: readonly string[][]) =>
      arrangeNewestFirst(items, added, byDayWorked),
    []
  );

  if (list.state === "loading")
    return (
      <Skeleton
        className="h-24 w-full"
        data-ui-bridge-id="overview.costs.time.loading"
      />
    );
  if (list.state === "error")
    return (
      <LoadFailure
        what="the logged time"
        message={list.message}
        uiBridgeId="overview.costs.time.error"
        announce={false}
      />
    );

  const phaseName = (id: string | null) => {
    const phase = phases.find((p) => p.id === id);
    return phase ? `${phase.code} ${phase.name}` : null;
  };
  const describe = (row: EffortRow) =>
    [
      `${row.person || "You"}, ${formatDay(row.work_date) ?? row.work_date}: ${row.hours} hours`,
      row.role_code && `Role: ${row.role_code}`,
      row.phase_id &&
        `Phase: ${phaseName(row.phase_id) ?? "one of another estimate"}`,
      row.task_number && `Task ${row.task_number}`,
      row.note,
    ]
      .filter(Boolean)
      .join("\n");

  return (
    <div className="space-y-3">
      {list.degraded && (
        <p
          className="text-sm text-muted-foreground"
          data-ui-bridge-id="overview.costs.time.partial"
        >
          {list.degraded}
        </p>
      )}
      {canLog && dayRates && choices?.roles.length === 0 && (
        <p
          className="text-sm text-muted-foreground"
          data-ui-bridge-id="overview.costs.time.no-roles"
        >
          Time is billed by day rate here, so each entry needs a role. Mark an
          estimate that has roles as the baseline, on the Team page, to log
          time.
        </p>
      )}
      <RecordSection<EffortEntry, EffortRow>
        resource={EFFORT_ENTRIES}
        table={table}
        records={entries}
        toRow={effortToRow}
        writable={effortWritable(forOthers)}
        toBody={effortBody}
        label={(row) =>
          `${row.person || "Your time"} on ${formatDay(row.work_date) ?? row.work_date}`
        }
        describe={describe}
        canEdit={canLog}
        rowEditable={(row) => row.editable}
        create={create}
        update={update}
        remove={(id, version) => deleteEffortEntry(id, version, { pin })}
        drop={drop}
        replace={replace}
        onWritten={onWritten}
        uiBridgeId="overview.costs.time"
        arrange={arrange}
        newRowFirst
      />
    </div>
  );
}
