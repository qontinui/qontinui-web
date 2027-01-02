"use client";

import type { ReactNode } from "react";
import { NotRead } from "../../_components/NotRead";
import { ActionButton } from "../../_shared/ActionButton";
import { useEntryHistory } from "../_hooks/useEntryHistory";
import { changeWords, KIND_WORDS } from "../_lib/changeWords";
import { momentInWords } from "../_lib/dates";
import { comparedParts } from "../_lib/entryParts";
import {
  RULES_DOCUMENT,
  type Entry,
  type EntryState,
  type OverlordDocument,
} from "../_lib/ruleModel";
import { ComparedParts } from "./EntryCompare";

type EntryHistory = ReturnType<typeof useEntryHistory>;

/** One change of an entry: who made it, what read differently before, and the one before it. */
export function EarlierText({
  document,
  entry,
  now,
  names,
  untilThen,
  children,
}: {
  document: OverlordDocument;
  entry: Entry;
  now: number;
  /** What the entries or questions are called that it names. */
  names: (id: string) => string;
  /** How its state before the change is told, where the page tells it. */
  untilThen?: Record<EntryState, string>;
  /** What can be done with the earlier text. */
  children?: (earlier: Entry, change: EntryHistory) => ReactNode;
}) {
  const change = useEntryHistory(document, entry);
  const { state, what, before, after, by, note, changedAt: on } = change;
  const [page, kind] =
    document === RULES_DOCUMENT ? ["rules", "rule"] : ["training", "comment"];
  if (state === "loading" || state === "idle") {
    return (
      <p role="status" className="text-muted-foreground">
        Looking for the earlier text…
      </p>
    );
  }
  if (state === "failed") {
    return (
      <NotRead
        id={`overlord-${page}-history-again`}
        what="The earlier text could not be read."
        why={change.error}
        onAgain={change.again}
      />
    );
  }
  if (state === "none") {
    return <p>There is no earlier text of this {kind}.</p>;
  }
  const time = on && momentInWords(on, new Date(now));
  const parts =
    before && after
      ? comparedParts(document, before, after, names, new Date(now)).filter(
          ({ changed }) => changed
        )
      : [];
  return (
    <div className="space-y-3">
      <p className="max-w-prose break-words">
        {changeWords(KIND_WORDS[what ?? "changed"], { on, by, note }, now)}
        {untilThen &&
          before &&
          before.state !== after?.state &&
          ` Until then ${untilThen[before.state]}.`}
        {before && parts.length === 0 && " Its text did not change."}
      </p>
      <ComparedParts
        parts={parts}
        beforeHeading={`Until ${time}`}
        nowHeading={`From ${time} on`}
      />
      {before && (
        <div className="flex flex-wrap items-center gap-2">
          {children?.(before, change)}
          <ActionButton
            id={`overlord-${page}-older`}
            label="Show one change further back"
            does="Goes on to the change before this one."
            effect="read"
            variant="ghost"
            onPress={change.older}
          />
        </div>
      )}
    </div>
  );
}
