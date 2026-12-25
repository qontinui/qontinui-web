"use client";

import { useEffect, useRef } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { CloseState } from "../_lib/closeOutcome";
import { runnerReports } from "../_lib/closingStatus";
import {
  canAskReader,
  needsPerson,
  type ComputerView,
} from "../_lib/computerView";
import { whatHolds, whoEnds, type HeldReason } from "../_lib/heldReasons";
import { isSilent, type LeftOpenSession } from "../_lib/leftOpenRead";
import { clockTime, sinceWhen } from "../_lib/words";
import { OpenTabLine } from "./OpenTabLine";

function finishFact(
  { finished, statusSince, held }: LeftOpenSession,
  now: number
): string {
  if (finished === undefined) {
    return "whether it still reads finished is not known";
  }
  if (!finished) {
    return held?.reasons?.includes("coord_not_finished")
      ? "not finished as coord reads it"
      : "finish taken back";
  }
  const at = clockTime(statusSince, now);
  return at === null ? "finish time not known" : `finished ${at}`;
}

function facts(session: LeftOpenSession, now: number): string[] {
  const { held, page } = session;
  return [
    finishFact(session, now),
    ...(held ? [`held ${sinceWhen(held.since, now)}`] : []),
    ...(page === null
      ? []
      : [
          page.current
            ? `on the page “${page.name}”`
            : `last seen on the page “${page.name}”`,
        ]),
  ];
}

/** Who ends it. Nobody can say that of a silent computer, only how old it is. */
function ending(
  reason: HeldReason,
  { computer, own }: ComputerView,
  now: number
): string {
  return isSilent(computer)
    ? `As of ${clockTime(computer.heardAt, now) ?? "its last report"}.`
    : whoEnds(reason, own);
}

/** One session left open, with "Close anyway" for the computer's owner. */
export function LeftOpenSessionLine({
  session,
  view,
  state,
  over,
  now,
  onClose,
}: {
  session: LeftOpenSession;
  /** The computer it is on. */
  view: ComputerView;
  /** How the last order to close it went, if there was one. */
  state: CloseState | undefined;
  /** Whether that order has left nothing to do about it. */
  over: boolean;
  now: number;
  /** Asks for confirmation first. */
  onClose: () => void;
}) {
  const outcome = useRef<HTMLParagraphElement>(null);
  const closing = state?.kind === "closing";
  const label = closing ? "Closing…" : "Close anyway";

  // The button goes away with the tab. Without this the focus would drop to
  // the top of the page for somebody who works with the keyboard.
  useEffect(() => {
    if (over && document.activeElement === document.body) {
      outcome.current?.focus({ preventScroll: true });
    }
  }, [over]);

  return (
    <OpenTabLine
      data-testid="left-open-session"
      name={session.name}
      facts={facts(session, now)}
      needsReader={canAskReader(view) && !over && needsPerson(session)}
      action={
        view.own === true &&
        !over && (
          <Button
            size="sm"
            variant="outline"
            // Not `disabled` while it runs: that would take the focus away.
            aria-disabled={closing || undefined}
            // Begins with what is written on it, which is what somebody who
            // works by voice says.
            aria-label={`${label} (“${session.name}”)`}
            className={closing ? "cursor-progress opacity-70" : undefined}
            onClick={closing ? undefined : onClose}
            data-testid="left-open-close"
          >
            {closing && <Loader2 className="animate-spin" aria-hidden />}
            {label}
          </Button>
        )
      }
    >
      {!over &&
        whatHolds(session.held, runnerReports(view.computer)).map((reason) => (
          <p key={reason.says} className="m-0">
            {reason.says}.{" "}
            <span className="text-muted-foreground">
              {ending(reason, view, now)}
            </span>
          </p>
        ))}
      {state !== undefined && state.kind !== "closing" && (
        <p
          ref={outcome}
          tabIndex={-1}
          className="m-0 font-medium outline-none"
          data-testid="left-open-outcome"
          data-outcome={state.kind}
        >
          {state.text}
        </p>
      )}
    </OpenTabLine>
  );
}
