"use client";

/** The coloured line over the plans: who waits for the operator, what stopped. */

import { Fragment, useState } from "react";
import Link from "next/link";
import { HealthStrip } from "@/components/console";
import { TextButton } from "@/components/admin/coord/plan-progress/planPageParts";
import {
  stoppedStrip,
  type Sentence,
  type StoppedReading,
} from "@/components/admin/coord/plan-progress/stoppedStrip";
import type { Slot } from "@/components/admin/coord/plan-progress/useSlot";
import {
  agoWords,
  clockWords,
} from "@/components/admin/coord/plan-progress/words";

/** For a read that brings no rule of its own. */
const STOPPED_MEANS =
  "A plan counts as stopped when it was started, nothing has changed on it for 14 days, no pull request of it is open, and it waits for nothing that could start it.";

function Words({ sentence }: { sentence: Sentence }) {
  return sentence.map((part, i) =>
    typeof part === "string" ? (
      <Fragment key={i}>{part}</Fragment>
    ) : (
      <Link key={i} href={part.href} className="underline underline-offset-2">
        {part.text}
      </Link>
    )
  );
}

function readWords({ at, failed }: Slot<unknown>, now: number): string | null {
  if (at === null) return null;
  return failed
    ? `This may be out of date: the last refresh failed. It was read at ${clockWords(at)}.`
    : `Read ${agoWords(at, now)}.`;
}

export function PlansStrip({
  slot,
  needs,
  now,
}: {
  slot: Slot<StoppedReading>;
  /** How many plans ask the operator for something; null when not known. */
  needs: number | null;
  now: number;
}) {
  const [explained, setExplained] = useState(false);
  const reading: StoppedReading = slot.value ?? {
    kind: slot.failed ? "not_read" : "reading",
  };
  const { level, headline, detail } = stoppedStrip(reading, needs);
  const read = readWords(slot, now);
  const rule = reading.kind === "read" ? reading.answer.rule : null;
  return (
    <HealthStrip
      level={level}
      headline={
        <>
          <Words sentence={headline} />
          {read !== null && (
            <span className="mt-0.5 block text-xs font-normal text-muted-foreground">
              {detail.map((sentence, i) => (
                <Fragment key={i}>
                  <Words sentence={sentence} />{" "}
                </Fragment>
              ))}
              {read}{" "}
              <TextButton
                expanded={explained}
                onClick={() => setExplained(!explained)}
              >
                What does “stopped” mean?
              </TextButton>
              {explained && (
                <span
                  className="mt-1 block max-w-[80ch]"
                  data-testid="coord-subprojects-stopped-rule"
                >
                  {rule ?? STOPPED_MEANS}
                </span>
              )}
            </span>
          )}
        </>
      }
      data-testid="coord-subprojects-plans-strip"
    />
  );
}
