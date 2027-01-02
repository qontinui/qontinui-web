"use client";

import { ActionButton } from "../_shared/ActionButton";

/** "Show 12 more" under a list; nothing when the whole list is shown. */
export function ShowMore({
  id,
  label,
  onMore,
}: {
  id: string;
  label: string | null;
  onMore: () => void;
}) {
  if (label === null) return null;
  return (
    <ActionButton
      id={id}
      label={label}
      does="Shows more lines of this list."
      effect="read"
      variant="ghost"
      className="h-7 px-2 text-xs text-muted-foreground"
      onPress={onMore}
    />
  );
}
