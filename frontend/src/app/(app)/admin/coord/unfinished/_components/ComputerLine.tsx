"use client";

import { Fragment, useState } from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import {
  NAVIGATION_ONLY_PROPS,
  rowAccentProps,
  StatusBadge,
} from "@/components/console";
import { machineMemoryHref } from "@/components/operations/machineMemoryLink";
import { attemptFor, type CloseAttempts } from "../_hooks/useCloseAnyway";
import {
  CLOSING_PALETTE,
  closingNote,
  repairNote,
  runnerReports,
  takenUpBy,
} from "../_lib/closingStatus";
import {
  canAskReader,
  computerFacts,
  type ComputerView,
  type Fact,
} from "../_lib/computerView";
import type { LeftOpenSession } from "../_lib/leftOpenRead";
import { foldedText, foldSessions, withClosed } from "../_lib/sessionFold";
import { counted } from "../_lib/words";
import { LeftOpenSessionLine } from "./LeftOpenSessionLine";

const LINK =
  "underline underline-offset-2 hover:text-foreground focus-visible:text-foreground";

/** The question itself when there is one, else the list of them. */
function questionsHref({ computer }: ComputerView): string {
  const [only, ...others] = computer.waitingForAnswer ?? [];
  return only?.questionId && others.length === 0
    ? `/admin/coord/questions/${encodeURIComponent(only.questionId)}`
    : "/admin/coord/questions";
}

function FactText({ fact, view }: { fact: Fact; view: ComputerView }) {
  if (fact.key === "waiting" && view.computer.waitingForAnswer?.length) {
    return (
      <Link href={questionsHref(view)} className={LINK}>
        {fact.text}
      </Link>
    );
  }
  return fact.key === "left_open" ? (
    <strong className="font-semibold text-foreground">{fact.text}</strong>
  ) : (
    fact.text
  );
}

/** What this reader may do with the tabs there; null for the owner. */
function permissionNote({ own, sessions }: ComputerView, failed: boolean) {
  if (own === true || sessions.length === 0) return null;
  if (own === false) return "Only its owner can close tabs there.";
  return failed
    ? "Whether this computer is yours could not be read, so its tabs cannot be closed from here."
    : null;
}

/** One computer, and under it the sessions left open there. */
export function ComputerLine({
  view,
  attempts,
  ownershipFailed,
  now,
  onClose,
}: {
  view: ComputerView;
  attempts: CloseAttempts;
  /** Whose computers these are could not be read. */
  ownershipFailed: boolean;
  now: number;
  onClose: (session: LeftOpenSession) => void;
}) {
  const [open, setOpen] = useState(false);
  const { computer, closing } = view;

  const notes = [
    closingNote(closing),
    repairNote(computer, now),
    takenUpBy(computer),
    permissionNote(view, ownershipFailed),
  ].filter((note) => note !== null);

  const listed = new Set(view.sessions.map(({ sessionId }) => sessionId));
  const stateOf = (session: LeftOpenSession) =>
    attemptFor(attempts, session)?.state;
  /** Whether an order from here has left nothing to do about it. */
  const isOver = (session: LeftOpenSession) => {
    const kind = stateOf(session)?.kind;
    return (
      kind === "closed" ||
      (kind === "unclear" && !listed.has(session.sessionId))
    );
  };
  const fold = foldSessions(
    withClosed(view.sessions, attempts, computer.deviceId),
    {
      asksReader: canAskReader(view),
      // An open fold has every line in view already. Moving one while somebody
      // works in it would lose them their place.
      keepOpen: (session) => !open && stateOf(session) !== undefined,
      isOver,
    }
  );

  const line = (session: LeftOpenSession) => (
    <LeftOpenSessionLine
      key={session.sessionId}
      session={session}
      view={view}
      state={stateOf(session)}
      over={isOver(session)}
      now={now}
      onClose={() => onClose(session)}
    />
  );

  return (
    <li
      data-testid="left-open-computer"
      data-device-id={computer.deviceId}
      data-closing={closing.kind}
    >
      <div
        {...rowAccentProps(
          closing,
          "flex flex-wrap items-center gap-x-3 gap-y-0.5 rounded-md border border-border bg-card/30 px-3 py-1.5 text-xs text-muted-foreground"
        )}
      >
        <h3 className="m-0 text-sm font-semibold text-foreground">
          {computer.hostname}
        </h3>
        <StatusBadge status={closing} palette={CLOSING_PALETTE} />
        <p className="m-0" data-testid="left-open-facts">
          {computerFacts(computer, now).map((fact, index) => (
            <Fragment key={fact.key}>
              {index > 0 && " · "}
              <FactText fact={fact} view={view} />
            </Fragment>
          ))}
        </p>
        <Link
          href={machineMemoryHref(computer.hostname)}
          className={`ml-auto ${LINK}`}
          aria-label={`Memory of ${computer.hostname}, on Dev Ops`}
          title={`Memory of ${computer.hostname}, on Dev Ops`}
          data-testid="left-open-devops"
        >
          Memory
        </Link>
        {notes.length > 0 && (
          <p className="m-0 basis-full" data-testid="left-open-notes">
            {notes.join(" ")}
          </p>
        )}
      </div>
      {fold.shown.length + fold.folded.length > 0 && (
        // One array, so that a line which moves past the fold stays the same
        // element and keeps the focus.
        <ul className="m-0 list-none p-0">
          {[
            ...fold.shown.map(line),
            fold.folded.length > 0 && (
              <li key="fold">
                <button
                  {...NAVIGATION_ONLY_PROPS}
                  type="button"
                  onClick={() => setOpen(!open)}
                  aria-expanded={open}
                  className="flex w-full items-center gap-1 px-3 py-1 text-left text-xs text-muted-foreground hover:text-foreground"
                  data-testid="left-open-fold"
                >
                  <ChevronRight
                    className={`h-3.5 w-3.5 shrink-0 transition-transform ${open ? "rotate-90" : ""}`}
                    aria-hidden
                  />
                  {foldedText(fold, {
                    runnerReports: runnerReports(computer),
                    isOver,
                  })}
                </button>
              </li>
            ),
            ...(open ? fold.folded.map(line) : []),
          ]}
        </ul>
      )}
      {view.unlisted > 0 && (
        <p
          className="m-0 px-3 py-1 text-xs text-muted-foreground"
          data-testid="left-open-unlisted"
        >
          {view.sessions.length > 0
            ? counted(view.unlisted, "more is", "more are")
            : counted(view.unlisted, "session is", "sessions are")}{" "}
          counted there and not listed here.
        </p>
      )}
    </li>
  );
}
