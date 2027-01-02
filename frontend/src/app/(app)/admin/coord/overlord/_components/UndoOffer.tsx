import { CopyCommand } from "./CopyCommand";

/** It acts on the session it is typed into, so it takes no id. */
const UNDO_COMMAND = "/finish-session --undo";

/** How to take the finish of a session back by hand. */
export function UndoOffer({ session }: { session: string }) {
  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      <p>
        To take the finish back yourself, type this into session{" "}
        <span
          className="font-mono break-all"
          data-testid="overlord-undo-session"
        >
          {session}
        </span>
        . In any other session it would take back that one&apos;s finish.
      </p>
      <CopyCommand command={UNDO_COMMAND} />
    </div>
  );
}
