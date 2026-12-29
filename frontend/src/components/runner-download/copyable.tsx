"use client";

import { useRef, useState } from "react";
import { Check, Copy } from "lucide-react";

import { Button } from "@/components/ui/button";

/**
 * A value on its own line, in full, with a button that copies it. Without
 * clipboard access the button selects the value instead.
 */
export function Copyable({ label, value }: { label: string; value: string }) {
  const valueRef = useRef<HTMLElement>(null);
  const [status, setStatus] = useState("");

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setStatus("Copied");
    } catch {
      if (valueRef.current) {
        window.getSelection()?.selectAllChildren(valueRef.current);
      }
      setStatus("Selected. Press Ctrl+C or Cmd+C to copy.");
    }
  };

  return (
    <div>
      <div className="flex items-start gap-2 rounded-md border border-border bg-muted px-3 py-2">
        <code
          ref={valueRef}
          className="min-w-0 flex-1 self-center break-all font-mono text-xs text-foreground"
        >
          {value}
        </code>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={copy}
          aria-label={`Copy ${label}`}
        >
          {status === "Copied" ? (
            <Check className="h-4 w-4" />
          ) : (
            <Copy className="h-4 w-4" />
          )}
          Copy
        </Button>
      </div>
      <p role="status" className="text-xs text-muted-foreground">
        {status}
      </p>
    </div>
  );
}
