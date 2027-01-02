"use client";

import { useId } from "react";
import type { RuleHeading } from "../_lib/lists";
import { EntryList } from "./EntryList";
import type { RowTools } from "./EntryList";

/** The rules of one heading under the questions that they answer. */
export function HeadingRules({
  heading: { title, questions },
  titled,
  tools,
}: {
  heading: RuleHeading;
  /** The heading itself is not to be seen elsewhere on the screen. */
  titled: boolean;
  tools: RowTools;
}) {
  const id = useId();
  return (
    <section aria-label={title} className="space-y-4">
      {titled && <h2 className="text-base font-semibold">{title}</h2>}
      {questions.map(({ question, rules }) =>
        // The rules that stand under no question have the heading alone.
        question.text === title ? (
          <EntryList key={question.slug} entries={rules} tools={tools} />
        ) : (
          <section
            key={question.slug}
            aria-labelledby={`${id}-${question.slug}`}
            className="space-y-1.5"
          >
            <h3
              id={`${id}-${question.slug}`}
              className="text-sm font-semibold break-words"
            >
              {question.text}
            </h3>
            <EntryList entries={rules} tools={tools} />
          </section>
        )
      )}
    </section>
  );
}
