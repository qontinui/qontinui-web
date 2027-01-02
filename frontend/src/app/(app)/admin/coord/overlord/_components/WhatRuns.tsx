import Link from "next/link";
import type {
  ActivityPartName,
  OverlordActivity,
} from "@/lib/api/operations/overlordActivity";
import { PARTS, RUNS_ALL_THE_TIME, lastRunWords } from "../_lib/parts";
import { PART_NAMES } from "../_lib/stateLine";
import { upperFirst } from "../_lib/words";
import { LINK } from "../_shared/links";
import { ClosedLine } from "./ClosedLine";

const NAMES = Object.keys(PARTS) as ActivityPartName[];

/** The parts of the overlord: when each starts, when it last ran, and its switch. */
export function WhatRuns({
  activity,
  now,
}: {
  activity: OverlordActivity | null;
  now: number;
}) {
  return (
    <ClosedLine
      data-testid="overlord-activity-runs"
      label="What runs, and how to switch it off"
    >
      <ul className="space-y-3">
        {NAMES.map((name) => {
          const { starts, off, page } = PARTS[name];
          const part = activity?.parts.find((p) => p.part === name);
          return (
            <li key={name}>
              <p className="font-medium">{upperFirst(PART_NAMES[name])}</p>
              <p>
                {starts}{" "}
                {activity && part
                  ? lastRunWords(part, activity.hours, now)
                  : "Last run: not known."}
              </p>
              <p className="text-muted-foreground">
                {off}{" "}
                {page && (
                  <Link href={page.href} className={LINK}>
                    Open {page.label}
                  </Link>
                )}
              </p>
            </li>
          );
        })}
        <li>{RUNS_ALL_THE_TIME}</li>
      </ul>
    </ClosedLine>
  );
}
