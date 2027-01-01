import { useMemo, type Ref } from "react";

import { External } from "../chrome";
import { FIGURES, GROUPS, type FigureGroup, type FigureRow } from "./figures";
import { Fold, type FoldHandle } from "./fold";
import type { Decisions } from "./game";
import { resultUnder } from "./switches";
import {
  BUTTONS,
  figuresIntro,
  groupText,
  originText,
  readText,
  resultText,
  valueText,
} from "./words";

/** "How we chose the figures": every figure and rule of the game, with where it comes from. */

/** What another value does to the player's own game. */
function WhatIf({
  decisions,
  whatIf: { label, instead },
}: {
  decisions: Decisions;
  whatIf: NonNullable<FigureRow["whatIf"]>;
}) {
  const result = useMemo(
    () => resultUnder(decisions, instead),
    [decisions, instead]
  );
  return (
    <dd className="qp-what-if">
      {label}: {resultText(result)}.
    </dd>
  );
}

const Row = ({
  row,
  decisions,
}: {
  row: FigureRow;
  decisions: Decisions | undefined;
}) => (
  <div>
    <dt>{row.label}</dt>
    <dd className="qp-value">{valueText(row)}</dd>
    <dd>
      <span className="qp-origin">{originText(row)}</span> {row.basis}
    </dd>
    {decisions && row.whatIf ? (
      <WhatIf decisions={decisions} whatIf={row.whatIf} />
    ) : null}
    {row.url ? (
      <dd className="qp-small">
        <External href={row.url}>{row.source}</External> {readText(row)}
      </dd>
    ) : null}
  </div>
);
const Rows = ({
  group,
  decisions,
}: {
  group: FigureGroup;
  decisions: Decisions | undefined;
}) => (
  <dl className="qp-rows">
    {FIGURES.filter((row) => row.group === group).map((row) => (
      <Row key={row.id} row={row} decisions={decisions} />
    ))}
  </dl>
);

const [FIRST_GROUP, ...CLOSED] = Object.keys(GROUPS) as [
  FigureGroup,
  ...FigureGroup[],
];
/** The four rows that decide the result stand open; nobody reads all of them on a phone. */
export const FiguresFold = ({
  decisions,
  ref,
}: {
  /** A finished game: then some rows say what another value would do to it. */
  decisions?: Decisions;
  ref?: Ref<FoldHandle>;
}) => (
  <Fold title={BUTTONS.figures} {...(ref ? { ref } : {})}>
    {() => (
      <div className="qp-figures">
        <p>{figuresIntro()}</p>
        <h3>{GROUPS[FIRST_GROUP]}</h3>
        <Rows group={FIRST_GROUP} decisions={decisions} />
        {CLOSED.map((group) => (
          <Fold key={group} title={groupText(group)}>
            {() => <Rows group={group} decisions={decisions} />}
          </Fold>
        ))}
      </div>
    )}
  </Fold>
);
