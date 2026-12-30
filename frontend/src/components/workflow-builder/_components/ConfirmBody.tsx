"use client";

import React from "react";
import { AlertDialogDescription } from "@/components/ui/alert-dialog";

/**
 * The text of a confirmation: one sentence, then what goes. All of it is the dialog's
 * description, so a screen reader reads it on opening. What goes scrolls when it is
 * long, so the title and the buttons stay visible.
 */
export function ConfirmBody({
  intro,
  children,
}: {
  intro: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <AlertDialogDescription asChild>
      <div className="min-w-0 space-y-2">
        <p>{intro}</p>
        {React.Children.toArray(children).length > 0 && (
          // No aria-label: browsers would read the label instead of the content.
          // The keyboard scrolls a long list only when it can be focused.
          <div
            role="group"
            tabIndex={0}
            className="max-h-[40vh] space-y-2 overflow-y-auto"
          >
            {children}
          </div>
        )}
      </div>
    </AlertDialogDescription>
  );
}

export function Lines({ lines }: { lines: string[] }) {
  return (
    <ul className="list-disc pl-5">
      {lines.map((line, index) => (
        <li key={index}>{line}</li>
      ))}
    </ul>
  );
}
