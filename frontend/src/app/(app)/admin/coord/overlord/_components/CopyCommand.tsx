"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { NAVIGATION_ONLY_PROPS } from "@/components/console";

/** A command to type into a session, with a button that copies it. */
export function CopyCommand({ command }: { command: string }) {
  const [copied, setCopied] = useState<"no" | "yes" | "failed">("no");
  const copy = () => {
    // Back to "no" first, so that a second press is announced again.
    setCopied("no");
    const done = navigator.clipboard?.writeText(command);
    if (!done) return setCopied("failed");
    done.then(
      () => setCopied("yes"),
      () => setCopied("failed")
    );
  };
  return (
    <span className="inline-flex max-w-full items-start gap-1">
      <code className="min-w-0 rounded bg-muted px-1.5 py-0.5 font-mono text-xs break-words whitespace-pre-wrap">
        {command}
      </code>
      <button
        {...NAVIGATION_ONLY_PROPS}
        type="button"
        className="inline-flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        aria-label="Copy the command"
        title="Copy the command"
        onClick={copy}
      >
        {copied === "yes" ? (
          <Check className="size-3.5" aria-hidden />
        ) : (
          <Copy className="size-3.5" aria-hidden />
        )}
      </button>
      <span className="text-xs" aria-live="polite">
        {copied === "failed" && "It could not be copied. Select the text."}
        {copied === "yes" && <span className="sr-only">Copied.</span>}
      </span>
    </span>
  );
}
