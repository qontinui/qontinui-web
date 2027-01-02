import { ClosedLine } from "../../_components/ClosedLine";
import type { Limit } from "../../_rules/_lib/ruleLayout";

/** What the overlord never does, whatever a rule says, and who holds it to that. */
export function LimitsLine({ limits }: { limits: readonly Limit[] }) {
  return (
    <ClosedLine data-testid="overlord-rules-limits" label="What it never does">
      {limits.length === 0 ? (
        <p>The text of the rules names no such limit.</p>
      ) : (
        <ul className="space-y-2">
          {limits.map(({ text, heldBy }) => (
            <li key={text} className="max-w-prose break-words">
              <p>{text}</p>
              {heldBy && (
                <p className="text-xs text-muted-foreground">
                  Enforced by {heldBy}.
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </ClosedLine>
  );
}
