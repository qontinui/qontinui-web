import { ClosedLine } from "../../_components/ClosedLine";
import type { Word } from "../../_rules/_lib/ruleLayout";

/** What the words of the rules mean. */
export function WordsLine({ words }: { words: readonly Word[] }) {
  if (words.length === 0) return null;
  return (
    <ClosedLine data-testid="overlord-rules-words" label="Words used here">
      <ul className="space-y-2">
        {words.map(({ word, text }) => (
          <li key={word} className="max-w-prose break-words">
            <span className="font-medium">{word}</span>: {text}
          </li>
        ))}
      </ul>
    </ClosedLine>
  );
}
