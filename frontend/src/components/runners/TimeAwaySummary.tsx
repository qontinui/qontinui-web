"use client";

import { formatDuration } from "@/utils/formatDuration";
import {
  LONG_AWAY_MS,
  isAwayRecently,
  type RunnerAway,
  type TimeAway,
} from "./timeAway";

/** Gaps or runners named before the rest become a number. */
const MAX_NAMED = 3;
const LONG_AWAY = `${LONG_AWAY_MS / 60_000} minutes`;

/** Day and clock time: neighbouring rows stay apart where "1h ago" would not. */
export function clockTime(at: string | number): string {
  const d = new Date(at);
  return Number.isNaN(d.getTime())
    ? "time unknown"
    : d.toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
}

/** How long an offline runner has been away, or 0 when it is not or unknown. */
function awayForMs(runner: RunnerAway, now: number): number {
  return runner.now?.since != null ? Math.max(0, now - runner.now.since) : 0;
}

/** The longest time away, the one still running included. */
export function longestAwayMs(runner: RunnerAway, now: number): number {
  return Math.max(awayForMs(runner, now), runner.gaps[0]?.ms ?? 0);
}

const duration = (ms: number) => formatDuration(ms / 1000);

/** "a, b, c and 2 more" */
function named(items: string[]): string {
  const rest = items.length - MAX_NAMED;
  return (
    items.slice(0, MAX_NAMED).join("; ") + (rest > 0 ? ` and ${rest} more` : "")
  );
}

export interface TimeAwaySummaryProps {
  away: TimeAway;
  /** The chosen runner, or null for all of them. */
  runner: string | null;
  labelOf: (id: string) => string;
  now: number;
  /** The device list, which says who is online, could not be read. */
  devicesFailed: boolean;
}

/**
 * Who is away now, then the longest time away, then what is normal. Only a
 * runner that is away now for long is coloured: a long gap that is over asks
 * nothing of anyone, so it is emphasised but not coloured.
 */
export function TimeAwaySummary({
  away,
  runner,
  labelOf,
  now,
  devicesFailed,
}: TimeAwaySummaryProps) {
  const when = away.fullDay
    ? "in the last 24 hours"
    : `since ${clockTime(away.from)}`;
  const shown = away.runners.filter(
    (r) => runner === null || r.deviceId === runner
  );
  const one = runner === null ? null : labelOf(runner);

  const offline = shown.filter((r) => r.now !== null);
  const isRecent = (r: RunnerAway) => isAwayRecently(r, away.dayAgo);
  // A runner gone for longer than the window is old news on the whole list.
  const awayNow = (one ? offline : offline.filter(isRecent)).sort(
    (a, b) => awayForMs(b, now) - awayForMs(a, now)
  );
  const longGone = offline.length - awayNow.length;
  const isLongNow = awayNow.some((r) => awayForMs(r, now) > LONG_AWAY_MS);

  const nowText = (() => {
    if (devicesFailed) return "Which runners are away now could not be read.";
    if (one && awayNow[0]?.now!.since === null && !awayNow[0].hasRows)
      return away.allLoaded
        ? `${one} has never connected.`
        : `${one} is offline. None of the loaded connections is from it.`;
    if (awayNow.length > 0)
      return `Away now: ${named(
        awayNow.map((r) =>
          r.now!.since === null
            ? `${labelOf(r.deviceId)}, since an unknown time`
            : `${labelOf(r.deviceId)}, for ${duration(awayForMs(r, now))}, since ${clockTime(r.now!.since)}`
        )
      )}.`;
    if (!one) return null;
    return shown.some((r) => r.online === true)
      ? `${one} is connected now.`
      : `Whether ${one} is connected now is not known.`;
  })();

  const gaps = shown
    .flatMap((r) => r.gaps.map((gap) => ({ ...gap, id: r.deviceId })))
    .sort((a, b) => b.ms - a.ms || b.start - a.start);
  const long = gaps.filter((g) => g.ms > LONG_AWAY_MS);
  const gapText = (g: (typeof gaps)[number]) =>
    `${one ? "" : `${labelOf(g.id)}, `}${duration(g.ms)} at ${clockTime(g.start)}`;
  const unclear = shown.filter((r) => r.incomplete);

  const pastText = (() => {
    // Away for the whole window: there is no other time away in it.
    if (one && awayNow.length > 0 && !awayNow.some(isRecent)) return null;
    // Nobody was connected in the window, so nothing can be said about gaps.
    if (!shown.some((r) => r.active || r.online)) return null;
    if (long.length > 0)
      return `${awayNow.length > 0 ? "Earlier, away" : "Away"} longer than ${LONG_AWAY} ${when}: ${named(long.map(gapText))}.`;
    const known = unclear.length > 0 ? "known to have been " : "";
    const length = `away longer than ${LONG_AWAY}`;
    const sentence = one
      ? `${one} ${known ? "is not known to have been" : "was not"} ${length} ${awayNow.length > 0 ? "before that, " : ""}${when}.`
      : longGone > 0
        ? `Of the ${awayNow.length > 0 ? "other " : ""}runners connected ${when}, none ${known ? "is" : "was"} ${known}${length}.`
        : `No ${awayNow.length > 0 ? "other " : ""}runner ${known ? "is" : "was"} ${known}${length} ${when}.`;
    return gaps[0]
      ? `${sentence} Longest${awayNow.length > 0 ? " that is over" : ""}: ${gapText(gaps[0])}.`
      : sentence;
  })();

  const quiet = [
    "Reconnecting every few hours and after each server update is normal.",
    !away.fullDay &&
      "The loaded connections do not reach back 24 hours, so earlier gaps are not shown.",
    unclear.length > 0 &&
      `A gap may be missing for ${unclear.length === 1 ? labelOf(unclear[0]!.deviceId) : `${unclear.length} runners`}: not all of ${unclear.length === 1 ? "its" : "their"} connections and ends could be read.`,
    longGone > 0 &&
      `${longGone} ${longGone === 1 ? "runner has" : "runners have"} been offline for more than 24 hours, or never connected: see Devices.`,
  ].filter(Boolean);

  return (
    <>
      {nowText && (
        <p
          className={`text-[14px] ${isLongNow ? "font-medium text-amber-200" : "text-foreground"}`}
          data-testid="time-away-now"
          data-long={isLongNow || undefined}
        >
          {nowText}
        </p>
      )}
      {pastText && (
        <p
          className={`text-[14px] text-foreground ${long.length > 0 ? "font-medium" : ""}`}
        >
          {pastText}
        </p>
      )}
      <p className="text-xs text-muted-foreground">{quiet.join(" ")}</p>
    </>
  );
}
