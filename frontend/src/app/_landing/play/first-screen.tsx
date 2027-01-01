import { useMemo, useState } from "react";

import { FiguresFold } from "./figures-list";
import { Floors, Glyph } from "./floors";
import { stateAt, type TeamId } from "./game";
import type { Result } from "./switches";
import { FIRST, TITLE, figuresCount, lastTime } from "./words";

/** A first answer, worked out on the server, so that its amount is in the page's HTML. */
export interface FirstAnswer {
  id: TeamId;
  title: string;
  details: string;
  month: string;
  /** Below 360 px. */
  monthShort: string;
}
const PEOPLE: Readonly<Record<TeamId, number>> = { two: 2, four: 4, six: 6 };
/** Halvorn's floor is shown at work, and not on the morning on which nobody has come yet. */
const SHOWN_DAY = 14;

function Who({
  who,
  width,
}: {
  who: "you" | "halvorn";
  width: "narrow" | "wide";
}) {
  return (
    <p className={who === "you" ? "qp-y" : "qp-h"}>
      <Glyph who={who === "you" ? "person" : "agent"} />
      <b>{FIRST[who].name}</b>
      {FIRST[who][width]}
    </p>
  );
}

export function FirstScreen({
  answers,
  hint,
  note,
  last,
  isReady,
  onChoose,
}: {
  answers: readonly FirstAnswer[];
  /** The goal to beat. */
  hint: string;
  /** Why an earlier game is gone. */
  note: string;
  last: Result | null;
  isReady: boolean;
  onChoose: (team: TeamId) => void;
}) {
  /** Who would sit where, while the pointer or the focus is on an answer. */
  const [seat, setSeat] = useState<TeamId | null>(null);
  const seated = useMemo(
    () => (seat ? stateAt([[0, [seat]]], 0) : null),
    [seat]
  );
  return (
    <div className="qp-first">
      <p className="qp-ad">{FIRST.advertising}</p>
      <h1 tabIndex={-1} data-ui-bridge-id="play-title">
        {TITLE}
      </h1>
      {note ? <p className="qp-strong">{note}</p> : null}
      {last ? <p className="qp-strong">{lastTime(last)}</p> : null}
      <p>
        <span className="qp-not-tiny">{FIRST.task}</span>
        <span className="qp-tiny">{FIRST.taskShort}</span>
      </p>
      <div className="qp-intro qp-narrow">
        <Who who="you" width="narrow" />
        <Who who="halvorn" width="narrow" />
      </div>
      <div className="qp-intro qp-wide">
        <Who who="halvorn" width="wide" />
        <Who who="you" width="wide" />
      </div>
      <div className="qp-wide">
        <Floors day={SHOWN_DAY} s={seated} />
      </div>
      <p className="qp-goal" data-ui-bridge-id="play-goal">
        {FIRST.goal}
      </p>
      <div className="qp-ask">
        <h2 className="qp-q" data-ui-bridge-id="play-question">
          {FIRST.question}
        </h2>
        <p className="qp-length">{FIRST.length}</p>
        <p className="qp-why">{FIRST.why}</p>
        <div className="qp-answers">
          {answers.map(({ id, title, details, month, monthShort }) => (
            <button
              key={id}
              type="button"
              className="qp-ans qp-team"
              data-ui-bridge-id={`play-team-${id}`}
              disabled={!isReady}
              onMouseEnter={() => setSeat(id)}
              onMouseLeave={() => setSeat(null)}
              onFocus={() => setSeat(id)}
              onBlur={() => setSeat(null)}
              onClick={() => onChoose(id)}
            >
              <span className="qp-a">
                {title} <Glyph who="person" n={PEOPLE[id]} />
              </span>
              <span className="qp-month qp-not-tiny">{month}</span>
              <span className="qp-month qp-tiny">{monthShort}</span>
              <span className="qp-b">{details}</span>
            </button>
          ))}
        </div>
        <p className="qp-favours qp-narrow">{FIRST.favours}</p>
      </div>
      <div className="qp-fine">
        <div>
          <p data-ui-bridge-id="play-price">
            <b>{FIRST.price.first}</b>
            {FIRST.price.rest}
          </p>
          <p className="qp-note">{hint}</p>
        </div>
        <div>
          <p className="qp-wide">{FIRST.favours}</p>
          <FiguresFold />
          <p className="qp-note">{figuresCount()}</p>
        </div>
      </div>
    </div>
  );
}
