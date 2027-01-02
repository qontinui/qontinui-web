"use client";

import Link from "next/link";
import { cn } from "@/lib/utils";
import { clock } from "../../_lib/words";
import { ActionButton } from "../../_shared/ActionButton";
import { LINK } from "../../_shared/links";
import type { RulesPage } from "../_hooks/useRulesPage";

/** What became of the last thing you did with a rule, and "Undo" after a save. */
export function OutcomeLine({
  id,
  page: { now, desk },
}: {
  id: string;
  page: RulesPage;
}) {
  const last = desk.outcomeOf(id);
  const undo = last?.undo;
  const session = last?.withdrawn?.session;
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-x-3 gap-y-1 empty:hidden"
    >
      {last && (
        <p
          className={cn("max-w-prose break-words", last.done || "font-medium")}
        >
          {last.message}{" "}
          <span className="text-xs text-muted-foreground">
            {clock(last.at, now)}
          </span>
        </p>
      )}
      {session && (
        <Link href={session} className={LINK}>
          Open its session
        </Link>
      )}
      {undo && (
        <ActionButton
          id="overlord-rules-undo"
          label="Undo"
          does={
            undo.suggestion === undo.before
              ? "Makes it a suggestion again. No run follows it then."
              : undo.suggestion
                ? "Writes the text before back into the rule. The suggestion waits for your yes or no again."
                : "Writes the text before back into the rule."
          }
          effect="write"
          disabled={desk.busy}
          onPress={() => desk.undo(id)}
        />
      )}
    </div>
  );
}
