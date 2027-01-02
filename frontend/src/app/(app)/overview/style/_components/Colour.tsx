"use client";

/** A colour as a reader sees it, and its exact value to hand on. */

import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { cn } from "@/lib/utils";
import { isLiteralColour } from "../../_lib/style";
import type { StyleMainColour } from "../../_lib/style-api";

/** A square of the colour; a broken line where there is none yet, and nothing
 *  for a value that is not a colour by itself. */
export function Swatch({
  value,
  className,
}: {
  value: string | null | undefined;
  className?: string;
}) {
  if (value && !isLiteralColour(value)) return null;
  return (
    <span
      aria-hidden
      className={cn(
        "inline-block shrink-0 rounded-sm border border-foreground/20",
        !value && "border-dashed border-muted-foreground",
        className
      )}
      style={value ? { backgroundColor: value } : undefined}
    />
  );
}

/** The main colours side by side, named for who cannot see them. */
export function SwatchStrip({
  colours,
  className,
}: {
  colours: readonly StyleMainColour[];
  className?: string;
}) {
  if (colours.length === 0) return null;
  return (
    <span
      role="img"
      aria-label={`Main colours: ${colours.map((c) => c.name).join(", ")}`}
      className={cn("flex shrink-0 gap-1", className)}
    >
      {colours.slice(0, 6).map((colour) => (
        <Swatch key={colour.path} value={colour.value} className="size-5" />
      ))}
    </span>
  );
}

/** A value that copies itself. Without clipboard access it is selected. */
export function CopyValue({
  value,
  uiBridgeId,
  className,
}: {
  value: string;
  uiBridgeId?: string;
  className?: string;
}) {
  const text = useRef<HTMLElement>(null);
  const [status, setStatus] = useState<"" | "Copied" | "Selected">("");
  useEffect(() => {
    if (!status) return;
    const timer = setTimeout(() => setStatus(""), 3000);
    return () => clearTimeout(timer);
  }, [status]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setStatus("Copied");
    } catch {
      if (text.current) window.getSelection()?.selectAllChildren(text.current);
      setStatus("Selected");
    }
  };
  const Icon = status === "Copied" ? Check : Copy;
  return (
    <span className={cn("inline-flex items-center gap-1.5", className)}>
      <button
        type="button"
        onClick={() => void copy()}
        aria-label={`Copy ${value}`}
        className="inline-flex min-h-6 items-center gap-1.5 rounded-sm text-left text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        data-ui-bridge-id={uiBridgeId}
      >
        <code ref={text} className="break-all font-mono">
          {value}
        </code>
        <Icon className="size-3 shrink-0" aria-hidden />
      </button>
      <span role="status" className="text-xs text-muted-foreground">
        {status === "Selected"
          ? "Selected. Press Ctrl+C or Cmd+C to copy."
          : status}
      </span>
    </span>
  );
}
