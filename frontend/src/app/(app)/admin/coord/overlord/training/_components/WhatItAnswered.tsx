"use client";

import { EarlierLooks } from "../../_components/EarlierLooks";
import { Fact } from "../../_components/Fact";
import { NotRead } from "../../_components/NotRead";
import { useAnswer } from "../../_rules/_hooks/useAnswer";
import type { Entry } from "../../_rules/_lib/ruleModel";
import { looksFor } from "../_lib/commentCase";

/** What the overlord had answered in the case that the comment is about. */
export function WhatItAnswered({
  comment,
  now,
}: {
  comment: Entry;
  now: number;
}) {
  const { id, sessions, decisions } = comment;
  const { state, value, error, again } = useAnswer(
    sessions.length > 0 ? `case ${id} ${sessions} ${decisions}` : null,
    (pin) => looksFor(comment, pin)
  );
  if (sessions.length + decisions.length === 0) return null;
  return (
    <Fact label="What it had answered">
      {state === "idle" && (
        <p>Not known: the comment does not say which session it was.</p>
      )}
      {state === "loading" && (
        <p role="status" className="text-muted-foreground">
          Looking in the records…
        </p>
      )}
      {state === "failed" && (
        <NotRead
          id="overlord-training-answered-again"
          what="The records could not be read."
          why={error}
          onAgain={again}
        />
      )}
      {value?.length === 0 && <p>Not known: the records do not hold it.</p>}
      {value !== null && value.length > 0 && (
        <>
          {decisions.length === 0 && (
            <p className="text-xs text-muted-foreground">
              The comment names only the session: these are the looks at it up
              to that day.
            </p>
          )}
          <EarlierLooks id={id} looks={value} now={now} />
        </>
      )}
    </Fact>
  );
}
