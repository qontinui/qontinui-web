"use client";

/**
 * Asks before a workspace may use the user's computers.
 *
 * The list behind it is re-read and sorted by a name the other side picks, so
 * the card under the pointer can change: the choice is made here, against the
 * workspace this dialog names. Confirming needs a real click, so a script or an
 * assistant driving the page cannot accept a stranger's invitation.
 */

import type { MouseEvent } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { isSyntheticClick } from "@/components/ui/destructive-button";

export function AcceptWorkspaceDialog({
  open,
  label,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  /** The workspace asked about, with its short name. */
  label: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const confirm = (event: MouseEvent) => {
    if (isSyntheticClick(event)) {
      toast.warning("This choice needs a real click", {
        description: "Click the button yourself to use this workspace.",
      });
      return;
    }
    onConfirm();
  };

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
    >
      <AlertDialogContent data-ui-bridge-id="account.workspaces.accept-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle className="min-w-0 break-words">
            Use {label} on all your computers?
          </AlertDialogTitle>
          <AlertDialogDescription>
            Its team will be able to see all your computers and run work on
            them, including computers you add later. Accept only if you know and
            trust this team. You can stop it here at any time.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel data-ui-bridge-id="account.workspaces.accept-dialog.cancel">
            Cancel
          </AlertDialogCancel>
          <Button
            onClick={confirm}
            data-ui-bridge-id="account.workspaces.accept-dialog.confirm"
          >
            Use on all my computers
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
