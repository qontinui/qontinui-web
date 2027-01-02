"use client";

import { useShowMore } from "../_hooks/useShowMore";
import type { Look } from "../_lib/decisionRecord";
import { lookWords } from "../_lib/lineWords";
import { clock } from "../_lib/words";
import { ShowMore } from "./ShowMore";

const FIRST_LOOKS = 4;

/** What the overlord had decided about the session before, newest first. */
export function EarlierLooks({
  id,
  looks,
  now,
}: {
  id: string;
  looks: readonly Look[];
  now: number;
}) {
  const { shown, label, more } = useShowMore(looks.length, FIRST_LOOKS);
  return (
    <>
      <ul className="space-y-1.5">
        {looks.slice(0, shown).map((look) => (
          <li key={look.id}>
            {clock(look.at, now)}: {lookWords(look)}
            <span className="block text-xs whitespace-pre-line text-muted-foreground empty:hidden">
              {look.reason ?? look.note}
            </span>
          </li>
        ))}
      </ul>
      <ShowMore
        id={`overlord-activity-more-looks-${id}`}
        label={label}
        onMore={more}
      />
    </>
  );
}
