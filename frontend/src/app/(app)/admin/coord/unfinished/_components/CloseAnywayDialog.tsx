"use client";

import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { whatHolds } from "../_lib/heldReasons";
import type { LeftOpenSession } from "../_lib/leftOpenRead";

/** Names everything that ends with the tab before it is closed. */
export function CloseAnywayDialog({
  session,
  runnerReports,
  onConfirm,
  onCancel,
}: {
  session: LeftOpenSession;
  runnerReports: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const ending = whatHolds(session.held, runnerReports)
    .map((reason) => reason.endsWithTab)
    .filter((what) => what !== null);
  return (
    <ConfirmDestructiveDialog
      testId="close-anyway"
      open
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      title={`Close “${session.name}” on ${session.hostname}?`}
      description="Its files, its branches and its conversation stay. What is only in the tab ends with it."
      confirmLabel="Close the tab"
      onConfirm={onConfirm}
    >
      <p className="m-0 font-medium">Ends with the tab:</p>
      <ul className="m-0 list-disc space-y-1 pl-5">
        {ending.length === 0 ? (
          <li>Nothing that its runner has reported.</li>
        ) : (
          ending.map((what) => <li key={what}>{what}.</li>)
        )}
      </ul>
    </ConfirmDestructiveDialog>
  );
}
