"use client";

import { joinNames } from "@/lib/join-names";
import { othersInPile } from "../_lib/closingStatus";
import type { LeftOpenState } from "../_lib/firstSentence";
import { isSilent, type Last30Days } from "../_lib/leftOpenRead";
import { counted } from "../_lib/words";

/** Tabs that another organisation left open on the same computers. */
function otherOrganisations(state: LeftOpenState): string | null {
  if (state.kind !== "read") return null;
  // Those in a pile are counted on the computer's own line. What a silent
  // computer had says nothing about now.
  const computers = state.computers
    .map((view) => view.computer)
    .filter((computer) => othersInPile(computer) === 0 && !isSilent(computer));
  const others = computers.reduce(
    (sum, { otherOrganisations: n }) => sum + (n ?? 0),
    0
  );
  const unsaid = computers
    .filter(({ otherOrganisations: n }) => typeof n !== "number")
    .map(({ hostname }) => hostname);
  const known =
    others === 0
      ? null
      : `${counted(others, "session")} that another organisation left open on these computers.`;
  const unknown =
    unsaid.length === 0
      ? null
      : `Coord does not say how many another organisation left open on ${joinNames(unsaid)}.`;
  return [known, unknown].filter((text) => text !== null).join(" ") || null;
}

/** How much closing did, and whether it ever closed a tab too early. */
function closedByThemselves(last30Days: Last30Days | null): string {
  if (last30Days === null) {
    return "How many tabs closed by themselves in the last 30 days could not be read.";
  }
  const { closed, lookedAt, workLeft } = last30Days;
  if (closed === 0) return "No tab closed by itself in the last 30 days.";
  const said = [
    `${counted(closed, "tab closed by itself", "tabs closed by themselves")} in the last 30 days.`,
  ];
  if (lookedAt > 0) {
    said.push(
      `${counted(lookedAt, "of them has", "of them have")} been checked since.`
    );
  }
  if (workLeft > 0) {
    said.push(`${workLeft.toLocaleString("en-GB")} had work left.`);
  } else {
    said.push(
      lookedAt > 0
        ? "None had work left."
        : "Whether any had work left is checked within a day."
    );
  }
  return said.join(" ");
}

/** What closing did, where a closed tab went, and what the page does not count. */
export function ClosingFooter({ state }: { state: LeftOpenState }) {
  const others = otherOrganisations(state);
  return (
    <div
      className="space-y-1 text-xs text-muted-foreground"
      data-testid="closing-footer"
    >
      {state.kind === "read" && (
        <p className="m-0" data-testid="last-30-days">
          {closedByThemselves(state.last30Days)}
        </p>
      )}
      <p className="m-0">
        To get a closed tab back, open “Recently closed” in the runner window on
        the computer it was on. Tabs stay there for 14 days.
      </p>
      <p className="m-0" data-testid="not-counted">
        Not counted here: sessions that stopped without reporting finished, and
        finished ones that their user keeps open (“Hands off”).
        {others !== null && ` ${others}`}
      </p>
    </div>
  );
}
