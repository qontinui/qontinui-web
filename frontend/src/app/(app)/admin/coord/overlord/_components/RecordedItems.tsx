"use client";

import { useShowMore } from "../_hooks/useShowMore";
import { stateWords, type RecordedItem } from "../_lib/recordedItems";
import { clock, upperFirst } from "../_lib/words";
import { ShowMore } from "./ShowMore";

const FIRST_ITEMS = 6;

/** What the session had to do, or what a run did in it, and how each item stands. */
export function RecordedItems({
  moreId,
  items,
  now,
}: {
  moreId: string;
  items: readonly RecordedItem[];
  now: number;
}) {
  const { shown, label, more } = useShowMore(items.length, FIRST_ITEMS);
  return (
    <>
      <ul className="space-y-1.5">
        {items.slice(0, shown).map(({ text, state, proof, proofReadAt }, i) => (
          <li key={i}>
            {text}
            <span className="block text-xs text-muted-foreground empty:hidden">
              {[
                [state && upperFirst(stateWords(state)), proof]
                  .filter(Boolean)
                  .join(": "),
                proofReadAt && `(read ${clock(proofReadAt, now)})`,
              ]
                .filter(Boolean)
                .join(" ")}
            </span>
          </li>
        ))}
      </ul>
      <ShowMore id={moreId} label={label} onMore={more} />
    </>
  );
}
