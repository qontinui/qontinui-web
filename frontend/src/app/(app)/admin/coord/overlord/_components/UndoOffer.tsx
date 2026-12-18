"use client";

/**
 * The `/finish-session --undo` offer a false finish earns (plan
 * `2026-10-01-overlord-session-supervisor-classifies-stops-and-absorbs-avoidable-escalations`
 * Phase 5, Revision 4): the command that reopens the session the overlord
 * marked finished, with a copy button, and the session's Claude Code id to
 * find it by. The command is run INSIDE that session, because
 * `/finish-session` acts on the session it runs in ({@link UNDO_COMMAND}):
 * the offer names the session instead of passing it as `--session`, which
 * any other session ignores or refuses. The page offers it; it never runs it.
 *
 * The copy affordance mirrors `BackendErrorMessage`'s `CopyCommand` (the
 * console's one copyable command) class for class, without its
 * `data-refusal-command` marker: this command is not a refusal's next action,
 * and that marker is how a scenario counts refusals.
 */

import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { UNDO_COMMAND } from "../_lib/overlordLedger";

/** What the last copy press did: nothing yet, copied, or refused. */
type CopyState = "idle" | "copied" | "failed";

function CopyCommand({ command }: { command: string }) {
  const [state, setState] = useState<CopyState>("idle");
  return (
    <span className="inline-flex items-center gap-1">
      <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">
        {command}
      </code>
      <button
        type="button"
        className="inline-flex items-center rounded p-0.5 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-label="Copy command"
        title={
          state === "failed"
            ? "Could not copy: the clipboard is not available here. Select the command instead."
            : "Copy the command to the clipboard"
        }
        data-copy-state={state}
        onClick={() => {
          if (!navigator.clipboard) {
            setState("failed");
            return;
          }
          // Back to idle first, so a repeat press is announced again.
          setState("idle");
          navigator.clipboard.writeText(command).then(
            () => setState("copied"),
            () => setState("failed")
          );
        }}
      >
        {state === "copied" ? (
          <Check className="h-3 w-3" aria-hidden />
        ) : (
          <Copy className="h-3 w-3" aria-hidden />
        )}
      </button>
      {/* Always mounted, so a screen reader announces the text change. */}
      <span className="text-xs text-muted-foreground" aria-live="polite">
        {state === "failed" ? (
          "Copy failed — select the command."
        ) : state === "copied" ? (
          <span className="sr-only">Copied.</span>
        ) : null}
      </span>
    </span>
  );
}

export function UndoOffer({
  claudeCodeSessionId,
  "data-testid": testId,
}: {
  claudeCodeSessionId: string | null;
  "data-testid"?: string;
}) {
  if (!claudeCodeSessionId) {
    return (
      <p className="m-0 text-xs text-muted-foreground" data-testid={testId}>
        The session&apos;s Claude Code id is unknown, so the page cannot name
        the session to run <code className="font-mono">{UNDO_COMMAND}</code> in.
        The command acts on the session it runs in.
      </p>
    );
  }
  return (
    <p
      className="m-0 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground"
      data-testid={testId}
    >
      <span>
        In Claude Code session{" "}
        <span className="font-mono" data-testid="overlord-undo-session">
          {claudeCodeSessionId}
        </span>
        , run
      </span>
      <CopyCommand command={UNDO_COMMAND} />
      <span>
        to reopen it. The command acts on the session it runs in, so run
        anywhere else it would not reopen this one.
      </span>
    </p>
  );
}
