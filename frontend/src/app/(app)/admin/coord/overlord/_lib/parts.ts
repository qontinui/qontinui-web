/**
 * "What runs, and how to switch it off": when each part of the overlord starts, when
 * it last ran, and its switch.
 *
 * Where the switches are: `sweep-unfinished` and `overlord-audit` are tasks in the
 * Scheduler of a runner, the switch for all computers is on the page of the
 * unfinished sessions, and coord reads COORD_SESSION_OBLIGATION_SWEEP when it starts.
 */

import type {
  ActivityHours,
  ActivityPart,
  ActivityPartName,
} from "@/lib/api/operations/overlordActivity";
import { UNFINISHED_PAGE } from "../_shared/links";
import { WINDOW_WORDS } from "./stateLine";
import { NOT_KNOWN, ago } from "./words";

/** The page with the switch for the half-hourly check of closed sessions. */
const SWITCH_PAGE = {
  href: UNFINISHED_PAGE,
  label: "Unfinished Sessions",
} as const;

interface RunningPart {
  starts: string;
  /** Where it is switched off. */
  off: string;
  /** The page with the switch, when there is one. */
  page: typeof SWITCH_PAGE | null;
}

const ON_ORDER = "Nothing to switch off: it never starts by itself.";

/** In the order of the page; what each is called is in `PART_NAMES`. */
export const PARTS: Record<ActivityPartName, RunningPart> = {
  open_tabs: {
    starts:
      "Somebody starts it on a computer. It looks at every open tab there.",
    off: ON_ORDER,
    page: null,
  },
  closed_sessions: {
    starts:
      "It starts by itself every 30 minutes on a computer whose runner is on.",
    off: "For all computers: “Resume unfinished sessions automatically” on the page Unfinished Sessions. For one computer: the task “sweep-unfinished” in its runner, under Configure, Scheduler.",
    page: SWITCH_PAGE,
  },
  follow_ups: {
    starts: "Coord starts it when a gate should have started work and did not.",
    off: "No page has a switch for it. Whoever runs coord can set COORD_SESSION_OBLIGATION_SWEEP to “off”.",
    page: null,
  },
  daily_check: {
    starts: "It starts by itself once a day on one computer.",
    off: "The task “overlord-audit” in the runner of that computer, under Configure, Scheduler.",
    page: null,
  },
  single_runs: {
    starts:
      "Somebody asks for it: in a session, or here with “Look at this session again”.",
    off: ON_ORDER,
    page: null,
  },
};

export const RUNS_ALL_THE_TIME =
  "The runner also holds the automatic overlord, which runs all the time. It is off unless somebody switches it on there.";

/** "Last run 20 minutes ago." */
export function lastRunWords(
  part: ActivityPart,
  hours: ActivityHours,
  now: number
): string {
  if (part.state === "unknown") return `Last run: ${NOT_KNOWN}.`;
  const last = part.last_at
    ? `Last run ${ago(part.last_at, now)}`
    : part.part === "daily_check"
      ? "It has not run yet"
      : `No run in the last ${WINDOW_WORDS[hours]}`;
  return part.state === "late" ? `${last}: it is late.` : `${last}.`;
}
