"use client";

import { cn } from "@/lib/utils";
import { ActionButton } from "../_shared/ActionButton";

/** Something could not be read: what (unless it is said above), why, "Try again". */
export function NotRead({
  id,
  what,
  why,
  onAgain,
}: {
  id: string;
  what?: string;
  why: string | null;
  onAgain: () => unknown;
}) {
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm"
    >
      {what && <p>{what}</p>}
      <p
        className={cn(
          "min-w-0 text-xs break-words text-muted-foreground",
          what && "order-last basis-full"
        )}
      >
        {why}
      </p>
      <ActionButton
        id={id}
        label="Try again"
        does="Reads it once more."
        effect="read"
        onPress={onAgain}
      />
    </div>
  );
}
