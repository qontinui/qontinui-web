"use client";

/**
 * What an administrator can change about a session group, and what coord's own
 * check says of it: every reason once, with the things it is about.
 */

import { useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { BackendErrorMessage } from "@/components/console";
import { Button } from "@/components/ui/button";
import {
  CoordAdminOnly,
  ReadOnlyNotice,
} from "@/components/admin/coord/CoordAdminOnly";
import { ClosedPart } from "@/components/admin/coord/plan-progress/PlanClosedParts";
import {
  RawTexts,
  useShown,
} from "@/components/admin/coord/plan-progress/planPageParts";
import { counted } from "@/components/admin/coord/plan-progress/words";
import {
  groupCheck,
  type CheckReason,
  type ReasonLink,
} from "@/components/admin/coord/subprojects/groupReasons";
import {
  nextStepsOf,
  type NextSteps,
} from "@/components/admin/coord/subprojects/nextSteps";
import type {
  MemberPreset,
  TextField,
} from "@/components/admin/coord/subprojects/SubprojectDialogs";
import { operationsErrorReading } from "@/lib/api/operations/base";
import {
  updateSubproject,
  type SubprojectDetailResponse,
} from "@/lib/api/operations/coordSubprojects";
import type { BackendErrorReading } from "@/lib/errors/backend-error-message";

export type OpenDialog =
  | { kind: "continue" }
  | { kind: "text"; field: TextField }
  | { kind: "merge" }
  | { kind: "move"; preset: MemberPreset | null };

type OnOpen = (dialog: OpenDialog) => void;

const FIRST_LINKS = 3;

/** The plan's page calls it the same. */
const startWords = (main: boolean) =>
  main ? "Start a session…" : "Start a session anyway…";

export function ContinueButton({
  main,
  onOpen,
}: {
  /** Starting a session is the next step. */
  main: boolean;
  onOpen: OnOpen;
}) {
  return (
    <CoordAdminOnly>
      <Button
        type="button"
        size="sm"
        variant={main ? "default" : "outline"}
        onClick={() => onOpen({ kind: "continue" })}
        title="Opens a form with the computer and what the new session is told. Nothing starts until you confirm it there."
        data-testid="coord-subproject-continue"
      >
        {startWords(main)}
      </Button>
    </CoordAdminOnly>
  );
}

function LinkOfReason({
  link: { href, words, headline },
}: {
  link: ReasonLink;
}) {
  const className = "underline underline-offset-2 [overflow-wrap:anywhere]";
  return (
    <>
      {href.startsWith("/") ? (
        <Link href={href} className={className}>
          {words}
        </Link>
      ) : (
        <a href={href} target="_blank" rel="noreferrer" className={className}>
          {words}
        </a>
      )}
      {headline !== undefined && (
        <>
          {" ("}
          <span data-testid="coord-subproject-other-headline">{headline}</span>)
        </>
      )}
    </>
  );
}

function ReasonOfCheck({ reason }: { reason: CheckReason }) {
  const { shown, more } = useShown(reason.links, FIRST_LINKS, "links");
  return (
    <li className="space-y-0.5" data-reason-kind={reason.kind}>
      <p className="[overflow-wrap:anywhere]">{reason.words}</p>
      {shown.length > 0 && (
        <p className="text-xs text-muted-foreground">
          About:{" "}
          {shown.map((link, i) => (
            <span key={link.href}>
              {i > 0 && ", "}
              <LinkOfReason link={link} />
            </span>
          ))}
        </p>
      )}
      {more}
      <RawTexts texts={reason.raw} />
    </li>
  );
}

/** What the start button tells the new session; its form lists all of it. */
function NextStepsLine({
  nextSteps,
  atTheTop,
  isNext,
}: {
  nextSteps: NextSteps;
  atTheTop: boolean;
  isNext: boolean;
}) {
  const starts = `“${startWords(isNext)}”${atTheTop ? " at the top" : ""} starts one`;
  const { steps } = nextSteps;
  const none = steps?.length === 0;
  return (
    <p
      className="text-xs text-muted-foreground"
      data-testid={
        none
          ? "coord-subproject-next-steps-empty"
          : "coord-subproject-next-steps"
      }
    >
      {none
        ? nextSteps.mayMiss
          ? `${starts}. No next step for it is known, and not everything they come from could be read.`
          : `${starts}. Coord has no next step for it.`
        : steps !== null
          ? `${starts} with ${counted(steps.length, "next step")} that coord takes from the note, the gates and the plans. Its form shows them before anything starts.`
          : `${starts}. What it would be told could not be read.`}
    </p>
  );
}

function Levers({
  detail,
  continueAtTheTop,
  isNext,
  onOpen,
  onChanged,
}: {
  detail: SubprojectDetailResponse;
  continueAtTheTop: boolean;
  isNext: boolean;
  onOpen: OnOpen;
  onChanged: () => Promise<unknown>;
}) {
  const { id, status } = detail.subproject;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<BackendErrorReading | null>(null);
  // An archived group is closed too: it can be opened again, and nobody is
  // offered to mark it as done.
  const closed = status === "done" || status === "archived";

  const setDone = async () => {
    setBusy(true);
    setError(null);
    try {
      await updateSubproject(id, { status: closed ? "open" : "done" });
      toast.success(closed ? "Reopened" : "Marked as done");
      // Until the page knows the new state, another press would write it again.
      await onChanged();
    } catch (err) {
      setError(operationsErrorReading(err));
    } finally {
      setBusy(false);
    }
  };

  const others = [
    ["rename", "Rename…", { kind: "text", field: "title" }],
    ["goal-action", "Goal…", { kind: "text", field: "goal" }],
    ["note-action", "Note…", { kind: "text", field: "next_steps_note" }],
    ["merge", "Merge into…", { kind: "merge" }],
    ["move", "Move…", { kind: "move", preset: null }],
  ] as const;
  return (
    <div className="space-y-2">
      <NextStepsLine
        nextSteps={nextStepsOf(detail)}
        atTheTop={continueAtTheTop}
        isNext={isNext}
      />
      <div className="flex flex-wrap items-center gap-2">
        {!continueAtTheTop && <ContinueButton main={false} onOpen={onOpen} />}
        {others.map(([name, words, dialog]) => (
          <Button
            key={name}
            type="button"
            size="sm"
            variant="outline"
            onClick={() => onOpen(dialog)}
            data-testid={`coord-subproject-${name}`}
          >
            {words}
          </Button>
        ))}
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => void setDone()}
          disabled={busy}
          data-testid="coord-subproject-done-toggle"
        >
          {busy ? "Saving…" : closed ? "Reopen" : "Mark as done"}
        </Button>
      </div>
      {error && (
        <BackendErrorMessage
          error={error}
          data-testid="coord-subproject-done-error"
        />
      )}
    </div>
  );
}

export function ChangeThisGroup({
  detail,
  wide,
  continueAtTheTop,
  isNext,
  onOpen,
  onChanged,
}: {
  detail: SubprojectDetailResponse;
  wide: boolean;
  /** The start button stands beside the title. */
  continueAtTheTop: boolean;
  /** Starting a session is the next step. */
  isNext: boolean;
  onOpen: OnOpen;
  onChanged: () => Promise<unknown>;
}) {
  const { sentence, unread, reasons } = groupCheck(detail);
  return (
    <ClosedPart
      title="Change this group"
      line={
        <>
          {sentence}
          {unread !== null && (
            <span data-testid="coord-subproject-unread-sources"> {unread}</span>
          )}
        </>
      }
      wide={wide}
      testId="coord-subproject-actions"
    >
      {reasons.length > 0 && (
        <div className="space-y-2" data-testid="coord-subproject-why">
          <h4 className="text-xs text-muted-foreground">Why it says so</h4>
          <ul
            className="list-disc space-y-1.5 pl-5 text-sm"
            data-testid="coord-subproject-reasons"
          >
            {reasons.map((reason) => (
              <ReasonOfCheck key={reason.words} reason={reason} />
            ))}
          </ul>
        </div>
      )}
      <CoordAdminOnly fallback={<ReadOnlyNotice />}>
        <Levers
          detail={detail}
          continueAtTheTop={continueAtTheTop}
          isNext={isNext}
          onOpen={onOpen}
          onChanged={onChanged}
        />
      </CoordAdminOnly>
    </ClosedPart>
  );
}
