"use client";

import { useId } from "react";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

/** A labelled text that grows with what is written in it. */
export function TextField({
  label,
  hint,
  value,
  disabled,
  invalid = false,
  onValue,
}: {
  label: string;
  /** What to know before you write, under the field. */
  hint?: string;
  value: string;
  disabled: boolean;
  invalid?: boolean;
  onValue: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="max-w-prose space-y-1">
      <Label htmlFor={id}>{label}</Label>
      <Textarea
        id={id}
        rows={1}
        value={value}
        disabled={disabled}
        aria-invalid={invalid}
        aria-describedby={hint && `${id}-hint`}
        onChange={(e) => onValue(e.target.value)}
        className="min-h-9 py-1.5"
      />
      {hint && (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
    </div>
  );
}
