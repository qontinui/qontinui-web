"use client";

import type { ReactNode } from "react";
import { ActionButton } from "../../_shared/ActionButton";
import type { DocumentView } from "../_hooks/useOverlordDocument";
import { COMMENTS_DOCUMENT, RULES_DOCUMENT } from "../_lib/ruleModel";
import type { OverlordDocument } from "../_lib/ruleModel";

const SAYS: Record<
  OverlordDocument,
  Record<"loading" | "failed" | "stale" | "absent" | "none", string>
> = {
  [RULES_DOCUMENT]: {
    loading: "Reading the rules…",
    failed: "The rules could not be read.",
    stale:
      "The rules could not be read again. What you see may be out of date.",
    absent:
      "The overlord's rules are not set up in this project. Here it works by the text of its commands.",
    none: "There are no rules yet. Until you add one, the overlord works by the text of its commands.",
  },
  [COMMENTS_DOCUMENT]: {
    loading: "Reading your comments…",
    failed: "Your comments could not be read.",
    stale:
      "Your comments could not be read again. What you see may be out of date.",
    absent:
      "Comments for the overlord are not set up in this project. It reads none here.",
    none: "There are no comments yet. Say what the overlord should have done, and every run reads it.",
  },
};

/**
 * What is known about a document before its entries are shown: it is being read,
 * it could not be read, this project has none, or it is empty. `children` is the
 * page; it is shown once the document was read, also when it is empty or when a
 * later read failed.
 */
export function ReadState({
  document,
  view,
  children,
}: {
  document: OverlordDocument;
  view: Pick<DocumentView, "state" | "error" | "entries" | "refresh">;
  children: ReactNode;
}) {
  const ready = view.state === "ready";
  const failed = view.error !== null;
  const which =
    view.state !== "ready"
      ? view.state
      : failed
        ? "stale"
        : view.entries.length === 0
          ? "none"
          : null;
  return (
    <>
      {which && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm"
          data-testid="overlord-read-state"
          data-state={which}
        >
          <p
            className={
              failed
                ? "m-0 text-amber-700 dark:text-amber-300"
                : "m-0 text-muted-foreground"
            }
          >
            {SAYS[document][which]}
          </p>
          {failed && (
            <>
              <ActionButton
                id="overlord-read-again"
                label="Try again"
                does="Reads the text once more."
                effect="read"
                onPress={view.refresh}
              />
              <p className="m-0 basis-full text-xs break-words text-muted-foreground">
                {view.error}
              </p>
            </>
          )}
        </div>
      )}
      {ready && children}
    </>
  );
}
