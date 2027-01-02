/** How far back the page looks. */

import {
  ACTIVITY_WINDOWS,
  type ActivityHours,
} from "@/lib/api/operations/overlordActivity";
import { HOUR, timeOf } from "./words";

/** The smallest window that reaches back to `since`, or the longest there is. */
function windowReaching(
  since: string,
  now: number,
  longest: ActivityHours
): ActivityHours {
  const hours = (now - (timeOf(since) ?? now)) / HOUR;
  const offered = ACTIVITY_WINDOWS.filter((w) => w <= longest);
  return offered.find((w) => w >= hours) ?? longest;
}

/** The chosen window, longer when the looks since the last visit need it. */
export function windowFor(
  chosen: ActivityHours,
  since: string | null,
  now: number,
  longest: ActivityHours
): ActivityHours {
  const wanted = since === null ? chosen : windowReaching(since, now, longest);
  const hours = wanted > chosen ? wanted : chosen;
  return hours > longest ? longest : hours;
}
