import { useMemo } from "react";
import Link from "next/link";

import { nextStop, replay } from "./game";
import type { PlayState } from "./play-state";
import {
  BUTTONS,
  ORDER_NOTE,
  backToDay,
  perDayTexts,
  resultLines,
} from "./words";

export function EndScreen({
  state,
  onUndo,
  onAgain,
}: {
  state: PlayState;
  onUndo: () => void;
  onAgain: () => void;
}) {
  const { decisions, before } = state;
  const end = useMemo(() => replay(decisions), [decisions]);
  /** After "Skip to the end" the way back leads to the stop at which the player was. */
  const backTo = useMemo(
    () => (before ? nextStop(before.decisions) : null),
    [before]
  );
  return (
    <div className="qp-end">
      <h1 tabIndex={-1}>
        {resultLines(end).map((line) => (
          <span key={line}>{line} </span>
        ))}
      </h1>
      <p className="qp-bold">{perDayTexts(end).bold}</p>
      <div className="qp-order">
        <Link className="ql-btn ql-btn-primary" href="/#start">
          {BUTTONS.order}
        </Link>
        <p>{ORDER_NOTE}</p>
      </div>
      <div className="qp-more">
        <button type="button" className="qp-link" onClick={onAgain}>
          {BUTTONS.again}
        </button>
        <button type="button" className="qp-link" onClick={onUndo}>
          {backTo === null ? BUTTONS.undo : backToDay(backTo)}
        </button>
      </div>
    </div>
  );
}
