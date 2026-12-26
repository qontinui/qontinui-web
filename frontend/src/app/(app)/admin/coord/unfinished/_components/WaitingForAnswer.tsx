"use client";

import Link from "next/link";
import { Button } from "@/components/ui/button";
import type { ComputerView } from "../_lib/computerView";
import { isOverADay, sinceWhen } from "../_lib/words";
import { OpenTabLine } from "./OpenTabLine";

/**
 * The sessions that have waited for the operator's answer for more than a day.
 * Younger ones are a number on their computer's line. Nothing is shown while
 * there are none.
 */
export function WaitingForAnswer({
  computers,
  now,
}: {
  computers: readonly ComputerView[];
  now: number;
}) {
  const waiting = computers.flatMap(({ computer }) =>
    (computer.waitingForAnswer ?? [])
      .filter(({ since }) => isOverADay(since, now))
      .map((session) => ({ ...session, hostname: computer.hostname }))
  );
  if (waiting.length === 0) return null;
  return (
    <section
      className="@container/open-tabs space-y-1"
      aria-labelledby="waiting-for-answer-heading"
      data-testid="waiting-for-answer"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2
          id="waiting-for-answer-heading"
          className="m-0 text-sm font-semibold"
        >
          Waiting for your answer for more than a day
        </h2>
        <p className="m-0 text-xs text-muted-foreground">
          Not counted as left open. The hourly job is taking these over; an
          answer from you still helps.
        </p>
      </div>
      <ul className="m-0 list-none p-0">
        {waiting.map(({ sessionId, name, hostname, questionId, since }) => (
          <OpenTabLine
            key={sessionId}
            data-testid="waiting-session"
            name={name}
            needsReader
            action={
              <Button asChild size="sm" variant="outline">
                <Link
                  href={
                    questionId === null
                      ? "/admin/coord/questions"
                      : `/admin/coord/questions/${encodeURIComponent(questionId)}`
                  }
                  aria-label={`Answer “${name}”`}
                >
                  Answer
                </Link>
              </Button>
            }
          >
            <p className="m-0 text-muted-foreground">
              on {hostname} · waiting {sinceWhen(since, now)}
            </p>
          </OpenTabLine>
        ))}
      </ul>
    </section>
  );
}
