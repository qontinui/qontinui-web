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

import { useCallback, useMemo, useState } from "react";
import { LoadFailure } from "@/components/overview/LoadFailure";
import { Skeleton } from "@/components/ui/skeleton";
import { deleteEffortEntry } from "@/components/overview/editing/api";
import { useCanEdit } from "@/components/overview/editing/permissions";
import { useResourceList } from "@/components/overview/editing/useResource";
import {
  useOverviewPin,
  usePinnedState,
} from "@/components/overview/view-context";
import { COST_ENTRIES, type CostSummary } from "../../_lib/costs-api";
import { arrangeNewestFirst } from "../../_lib/costs";
import {
  PHASE_NOT_LOADED,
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

/** Which entries to list. The server sends the newest of those that match. */
interface Shown {
  from: string;
  to: string;
  mine: boolean;
}
const ALL_TIME: Shown = { from: "", to: "", mine: false };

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
  const [shown, setShown] = usePinnedState<Shown>(pin, ALL_TIME);
  // Narrowing the list reads it again, which would drop what is being typed.
  const [active, setActive] = useState(false);
  const { list, create, update, drop, replace } = useResourceList<EffortEntry>(
    EFFORT_ENTRIES_PATH,
    {
      hold,
      reloadKey: projectId,
      params: {
        ...(shown.from ? { from: shown.from } : {}),
        ...(shown.to ? { to: shown.to } : {}),
        ...(shown.mine ? { mine: "true" } : {}),
      },
    }
  );
  const entries = list.state === "ready" ? list.items : NO_ENTRIES;
  const dayRates = billing === "day_rates";
  const known = choices !== null;
  const { roles, phases } = choices ?? NO_CHOICES;
  const narrowed = shown.from !== "" || shown.to !== "" || shown.mine;
  const table = useMemo(
    () =>
      effortTable(
        { roles, phases, known, narrowed, forOthers, dayRates },
        entries
      ),
    [roles, phases, known, narrowed, forOthers, dayRates, entries]
  );
  const arrange = useCallback(
    (items: EffortEntry[], added: readonly string[][]) =>
      arrangeNewestFirst(items, added, byDayWorked),
    []
  );

  const controls = (
    <div className="flex flex-wrap items-end gap-3 text-sm text-muted-foreground">
      {(["from", "to"] as const).map((edge) => (
        <label key={edge} className="flex flex-col gap-1">
          {edge === "from" ? "From" : "To"}
          <input
            type="date"
            value={shown[edge]}
            disabled={active}
            onChange={(e) => {
              const day = e.target.value;
              setShown((was) => ({ ...was, [edge]: day }));
            }}
            className="h-9 rounded-md border border-border bg-background px-2 text-sm text-foreground"
            data-ui-bridge-id={`overview.costs.time.${edge}`}
          />
        </label>
      ))}
      {canLog && (
        <label className="flex h-9 items-center gap-2">
          <input
            type="checkbox"
            checked={shown.mine}
            disabled={active}
            onChange={(e) => {
              const mine = e.target.checked;
              setShown((was) => ({ ...was, mine }));
            }}
            data-ui-bridge-id="overview.costs.time.mine"
          />
          Only my time
        </label>
      )}
    </div>
  );

  if (list.state === "loading")
    return (
      <div className="space-y-3">
        {controls}
        <Skeleton
          className="h-24 w-full"
          data-ui-bridge-id="overview.costs.time.loading"
        />
      </div>
    );
  if (list.state === "error")
    return (
      <div className="space-y-3">
        {controls}
        <LoadFailure
          what="the logged time"
          message={list.message}
          uiBridgeId="overview.costs.time.error"
          announce={false}
        />
      </div>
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
        `Phase: ${
          phaseName(row.phase_id) ??
          (known ? "one of another estimate" : PHASE_NOT_LOADED.toLowerCase())
        }`,
      row.task_number && `Task ${row.task_number}`,
      row.note,
    ]
      .filter(Boolean)
      .join("\n");

  return (
    <div className="space-y-3">
      {controls}
      {list.degraded && (
        <p
          className="text-sm text-muted-foreground"
          data-ui-bridge-id="overview.costs.time.partial"
        >
          {list.degraded} Choose dates to change older ones here.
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
      {forOthers && (
        <p className="text-sm text-muted-foreground">
          Putting another name on a team member&apos;s entry hands it to that
          person: it stops counting as the member&apos;s, and they can no longer
          change it.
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
        onActiveChange={setActive}
        onWritten={onWritten}
        uiBridgeId="overview.costs.time"
        arrange={arrange}
        newRowFirst
      />
    </div>
  );
}
