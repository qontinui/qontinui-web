"use client";

import { XIcon } from "lucide-react";
import { useUIElement } from "@qontinui/ui-bridge/react";
import { NAVIGATION_ONLY_PROPS } from "@/components/presentation";
import { DialogClose } from "@/components/ui/dialog";

/**
 * The close button of a dialog opened from the tab row. It registers its UI
 * Bridge id where it renders, so only while the dialog is open.
 */
export function TwinDialogClose({ id, label }: { id: string; label: string }) {
  const { ref } = useUIElement({ id, label, type: "button" });
  return (
    <DialogClose
      ref={ref}
      {...NAVIGATION_ONLY_PROPS}
      data-testid={id}
      className="absolute top-4 right-4 rounded-xs opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:ring-2 focus:ring-ring focus:ring-offset-2 focus:outline-hidden"
    >
      <XIcon className="size-4" />
      <span className="sr-only">Close</span>
    </DialogClose>
  );
}
