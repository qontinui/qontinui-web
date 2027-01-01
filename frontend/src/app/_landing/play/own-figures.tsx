import { useMemo } from "react";

import { GROUPS, withOwnFigures, type FigureGroup } from "./figures";
import { Fold } from "./fold";
import type { Decisions } from "./game";
import {
  OWN_ROWS,
  ownValues,
  understood,
  type OwnRow,
  type Typed,
} from "./own-numbers";
import { resultUnder } from "./switches";
import {
  OWN_FIGURES,
  groupText,
  numberText,
  ownFieldText,
  ownRangeText,
  ownResultText,
} from "./words";

/** "With your own figures": the player's own game once more, with the visitor's numbers. */

function Field({
  row,
  text,
  onType,
  onDone,
}: {
  row: OwnRow;
  text: string | undefined;
  onType: (text: string) => void;
  /** Somebody has left the field. */
  onDone: () => void;
}) {
  const read = understood(row, text);
  const isWrong = read.kind !== "ours" && read.kind !== "own";
  const id = `qp-own-${row.id}`;
  return (
    <div className="qp-own-row">
      <label>
        <span>{row.label}</span>{" "}
        <span className="qp-field">
          <input
            className="ql-input"
            id={id}
            type="text"
            inputMode="decimal"
            autoComplete="off"
            aria-describedby={`${id}-range ${id}-read`}
            aria-invalid={isWrong}
            value={text ?? numberText(row.value)}
            onChange={(event) => onType(event.target.value)}
            onBlur={onDone}
          />{" "}
          <span>{row.unit}</span>
        </span>
      </label>
      <p className="qp-small" id={`${id}-range`}>
        {ownRangeText(row)}
      </p>
      <p className={isWrong ? "qp-wrong" : "qp-read"} id={`${id}-read`}>
        {text === undefined ? "" : ownFieldText(row, read)}
      </p>
    </div>
  );
}

const rowsOf = (group: FigureGroup) =>
  OWN_ROWS.filter((row) => row.group === group);
/** As in the list: what decides the result stands open. */
const [OPEN, ...CLOSED] = (Object.keys(GROUPS) as FigureGroup[]).filter(
  (group) => rowsOf(group).length > 0
) as [FigureGroup, ...FigureGroup[]];
function Fields({ decisions, typed, onType, onSpeak }: OwnFiguresProps) {
  const ours = useMemo(() => resultUnder(decisions, {}), [decisions]);
  const result = useMemo(() => {
    const values = ownValues(typed);
    return ownResultText(
      ours,
      Object.keys(values).length > 0
        ? resultUnder(decisions, withOwnFigures(values))
        : null
    );
  }, [decisions, ours, typed]);
  const fields = (group: FigureGroup) => (
    <div className="qp-own-rows">
      {rowsOf(group).map((row) => (
        <Field
          key={row.id}
          row={row}
          text={typed[row.id]}
          onType={(text) => onType({ ...typed, [row.id]: text })}
          onDone={() => {
            if (typed[row.id] !== undefined) onSpeak(result);
          }}
        />
      ))}
    </div>
  );
  return (
    <div className="qp-own">
      <p>{OWN_FIGURES.note}</p>
      <div className="qp-own-result">
        <p className="qp-bold">{result}</p>
        <button
          type="button"
          className="qp-link"
          onClick={() => {
            onType({});
            onSpeak(ownResultText(ours, null));
          }}
        >
          {OWN_FIGURES.reset}
        </button>
      </div>
      {fields(OPEN)}
      {CLOSED.map((group) => (
        <Fold key={group} title={groupText(group, rowsOf(group).length)}>
          {() => fields(group)}
        </Fold>
      ))}
    </div>
  );
}

interface OwnFiguresProps {
  /** The game that the player played. */
  decisions: Decisions;
  typed: Typed;
  onType: (typed: Typed) => void;
  onSpeak: (text: string) => void;
}
export const OwnFiguresFold = (props: OwnFiguresProps) => (
  <Fold title={OWN_FIGURES.title}>{() => <Fields {...props} />}</Fold>
);
