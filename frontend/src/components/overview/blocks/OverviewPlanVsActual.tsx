"use client";

/**
 * `overview-plan-vs-actual` — each phase's planned end against what actually
 * happened, with the forecast's slip in words (plan
 * `2026-09-19-project-overview-for-business-leaders` Phase 9; plan
 * `2026-11-07-interactive-stakeholder-reports-in-the-project-overview` D3).
 *
 * It reads the Timeline's own schedule (`useSchedule`, through
 * `scheduleBlock.tsx`) and words it with the Timeline's own helpers
 * (`phaseStateWord`, `phaseEndWord`, `describeSlip`, `formatDay`), so a phase
 * here and the same phase on the Timeline cannot disagree. An end known only
 * from someone confirming the phase done reads "Confirmed done on", never as
 * the day the work ended. A slip reads "3 weeks late" or "On
 * plan", never a bare negative number, and any figure coord could not give
 * reads "not measured — <reason>", never `0` or a blank.
 */

import { Provenance } from "@/components/presentation/Provenance";
import {
  figureDay,
  phaseEndWord,
  phaseStateWord,
  unknownWhy,
} from "@/app/(app)/overview/_lib/schedule";
import type {
  PhaseView,
  ScheduleEnvelope,
} from "@/app/(app)/overview/_lib/schedule-api";
import { describeSlip, formatDay } from "@/app/(app)/overview/_lib/timeline";
import type { DataBlockProps, OverviewPlanVsActualArgs } from "./blockArgs";
import { BlockFrame, BlockNotice } from "./blockChrome";
import {
  RefreshFailedNote,
  SCHEDULE_SOURCE,
  ScheduleFailed,
  ScheduleLoading,
  useScheduleRead,
} from "./scheduleBlock";
import { NotMeasured } from "./served";

const ID = "overview.block.plan-vs-actual";

/** A day, or "not measured — <reason>" when coord could not give it. */
function Day({ figure }: { figure: PhaseView["planned_end"] }) {
  const day = figureDay(figure);
  const text = day.kind === "coord" ? formatDay(day.day) : null;
  return text ? <>{text}</> : <NotMeasured reason={unknownWhy(figure)} />;
}

/** What happened: the run, or what is known of it and what is not. An attested
 *  end is the day the phase was confirmed done, so it never closes a run. */
function Actual({ phase }: { phase: PhaseView }) {
  const start = figureDay(phase.actual_start);
  const end = figureDay(phase.actual_end);
  const startText = start.kind === "coord" ? formatDay(start.day) : null;
  const endText = end.kind === "coord" ? formatDay(end.day) : null;
  const attested = phase.actual_end_basis === "attested";
  if (startText && endText)
    return attested ? (
      <>
        Started {startText} · {phaseEndWord("attested")} {endText}
      </>
    ) : (
      <>
        Ran {startText} – {endText}
      </>
    );
  if (startText) {
    return phase.state.value === "in_progress" ? (
      <>Started {startText}, still running</>
    ) : (
      <>
        Started {startText}; the end is{" "}
        <NotMeasured reason={unknownWhy(phase.actual_end)} />
      </>
    );
  }
  if (endText) {
    return (
      <>
        {attested ? phaseEndWord("attested") : "Ended"} {endText}; the start is{" "}
        <NotMeasured reason={unknownWhy(phase.actual_start)} />
      </>
    );
  }
  // Coord says the phase is planned: nothing has started. That is its word,
  // not a default for a phase it could not read.
  if (phase.state.value === "planned") return <>Not started</>;
  return <NotMeasured reason={unknownWhy(phase.actual_start)} />;
}

/** The forecast's slip against the plan, in words. */
function Slip({ env }: { env: ScheduleEnvelope }) {
  const f = env.forecast;
  const slip = f.value ? describeSlip(f.value.slip_days) : null;
  if (slip) return <>{slip.text}</>;
  return (
    <NotMeasured
      reason={
        f.value === null ? unknownWhy(f) : "the forecast gives no slip yet"
      }
    />
  );
}

function Table({
  env,
  phases,
}: {
  env: ScheduleEnvelope;
  phases: PhaseView[];
}) {
  return (
    <>
      <p className="mb-2 text-foreground" data-ui-bridge-id={`${ID}.slip`}>
        Against plan: <Slip env={env} />
      </p>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-sm">
          <caption className="mb-2 text-left text-foreground">
            Phases: planned end, against what happened
          </caption>
          <thead>
            <tr className="text-left text-muted-foreground">
              <th scope="col" className="py-1.5 pr-3 font-medium">
                Phase
              </th>
              <th scope="col" className="px-2 py-1.5 font-medium">
                State
              </th>
              <th scope="col" className="px-2 py-1.5 font-medium">
                Planned end
              </th>
              <th scope="col" className="px-2 py-1.5 font-medium">
                What happened
              </th>
            </tr>
          </thead>
          <tbody>
            {phases.map((p) => (
              <tr
                key={`${p.index}:${p.code}`}
                className="border-t border-border/60"
                data-ui-bridge-id={`${ID}.phase.${p.code}`}
              >
                <th scope="row" className="py-1.5 pr-3 text-left font-normal">
                  <span className="font-mono text-xs text-muted-foreground">
                    {p.code}
                  </span>{" "}
                  {p.name}
                </th>
                <td
                  className="px-2 py-1.5"
                  data-ui-bridge-id={`${ID}.phase.${p.code}.state`}
                >
                  {p.state.value ? (
                    phaseStateWord(p.state.value)
                  ) : (
                    <NotMeasured reason={unknownWhy(p.state)} />
                  )}
                </td>
                <td
                  className="px-2 py-1.5"
                  data-ui-bridge-id={`${ID}.phase.${p.code}.planned-end`}
                >
                  <Day figure={p.planned_end} />
                </td>
                <td
                  className="px-2 py-1.5"
                  data-ui-bridge-id={`${ID}.phase.${p.code}.actual`}
                >
                  <Actual phase={p} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function Body() {
  const read = useScheduleRead();
  if (read.state === "loading")
    return <ScheduleLoading uiBridgeId={`${ID}.loading`} />;
  if (read.state === "error") {
    return (
      <ScheduleFailed
        what="The schedule"
        message={read.message}
        uiBridgeId={`${ID}.error`}
      />
    );
  }
  const { env } = read;
  const phases = env.phases.value;
  if (phases === null) {
    return (
      <p data-ui-bridge-id={`${ID}.phases-unknown`}>
        Phases: <NotMeasured reason={unknownWhy(env.phases)} />
      </p>
    );
  }
  if (phases.length === 0) {
    return (
      <BlockNotice
        title="The project record declares no phases yet."
        uiBridgeId={`${ID}.empty`}
      />
    );
  }
  return (
    <>
      <Table env={env} phases={phases} />
      {read.refreshError && (
        <RefreshFailedNote
          message={read.refreshError}
          uiBridgeId={`${ID}.refresh-error`}
        />
      )}
      <div className="mt-2">
        <Provenance
          persistent
          source={SCHEDULE_SOURCE}
          asOf={env.observed_at}
        />
      </div>
    </>
  );
}

export function OverviewPlanVsActual(
  _props: DataBlockProps<OverviewPlanVsActualArgs>
) {
  return (
    <BlockFrame
      name="overview-plan-vs-actual"
      uiBridgeId={ID}
      label="Plan against actual"
    >
      <Body />
    </BlockFrame>
  );
}
