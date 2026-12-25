"use client";

import { useState } from "react";
import { BackendErrorMessage, RefreshButton } from "@/components/console";
import type { BackendErrorReading } from "@/lib/errors/backend-error-message";
import type { CloseAttempts } from "../_hooks/useCloseAnyway";
import type { OwnedComputers } from "../_hooks/useOwnedComputers";
import { runnerReports } from "../_lib/closingStatus";
import type { LeftOpenState } from "../_lib/firstSentence";
import type { LeftOpenSession } from "../_lib/leftOpenRead";
import { CloseAnywayDialog } from "./CloseAnywayDialog";
import { ComputerLine } from "./ComputerLine";

/**
 * What the dialog names, as it was when the dialog opened. The reader agrees to
 * that, so no later read may change it: the check after the confirmation
 * compares coord's answer with it.
 */
interface Asked {
  session: LeftOpenSession;
  runnerReports: boolean;
}

/** What stands in the place of the list while there is none. */
function NoList({
  kind,
  error,
}: {
  kind: "reading" | "failed" | "too_old";
  error: BackendErrorReading | null;
}) {
  return (
    <p
      className="m-0 text-xs text-muted-foreground italic"
      data-testid={`left-open-${kind.replace("_", "-")}`}
    >
      {kind === "reading" && "Reading…"}
      {kind === "failed" && (
        <>
          UNKNOWN, not none. The read failed:{" "}
          <BackendErrorMessage error={error ?? "no reason given"} />
        </>
      )}
      {kind === "too_old" &&
        "UNKNOWN, not none. That coord answers with every session, working ones too, so none is listed here."}
    </p>
  );
}

/**
 * The finished sessions whose tab is still open: one line per computer in
 * coord's order, with its sessions under it.
 */
export function LeftOpenPanel({
  state,
  error,
  attempts,
  ownership,
  now,
  onRefresh,
  onCloseAnyway,
}: {
  state: LeftOpenState;
  /** Why the last read failed; null when it did not. */
  error: BackendErrorReading | null;
  attempts: CloseAttempts;
  ownership: OwnedComputers["state"];
  now: number;
  onRefresh: () => Promise<unknown>;
  onCloseAnyway: (session: LeftOpenSession) => void;
}) {
  const [asked, setAsked] = useState<Asked | null>(null);

  const lastSaid = [...attempts.values()].at(-1);

  return (
    <section
      className="@container/open-tabs space-y-2"
      aria-labelledby="left-open-heading"
      data-testid="left-open"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 id="left-open-heading" className="m-0 text-sm font-semibold">
          Left open
        </h2>
        <p className="m-0 text-xs text-muted-foreground">
          Finished more than three hours ago, and the tab is still open.
        </p>
        <RefreshButton
          onRefresh={onRefresh}
          label="Refresh the sessions left open"
          title="Asks coord again now; this also happens every minute"
          className="ml-auto h-7"
          data-testid="left-open-refresh"
        />
      </div>
      {state.kind === "read" ? (
        <ul className="m-0 list-none space-y-1.5 p-0">
          {state.computers.map((view) => (
            <ComputerLine
              key={view.computer.deviceId}
              view={view}
              attempts={attempts}
              ownershipFailed={ownership === "failed"}
              now={now}
              onClose={(session) =>
                setAsked({
                  session,
                  runnerReports: runnerReports(view.computer),
                })
              }
            />
          ))}
        </ul>
      ) : (
        <NoList kind={state.kind} error={error} />
      )}
      {state.kind === "read" && error !== null && (
        <p
          className="m-0 text-xs text-muted-foreground"
          data-testid="left-open-stale"
        >
          Reading it again failed: <BackendErrorMessage error={error} />
        </p>
      )}
      <p className="sr-only" role="status" data-testid="left-open-announce">
        {lastSaid &&
          `${lastSaid.session.name}: ${lastSaid.state.kind === "closing" ? "closing" : lastSaid.state.text}`}
      </p>
      {asked !== null && (
        <CloseAnywayDialog
          {...asked}
          onCancel={() => setAsked(null)}
          onConfirm={() => {
            onCloseAnyway(asked.session);
            setAsked(null);
          }}
        />
      )}
    </section>
  );
}
