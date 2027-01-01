"use client";

import { useEffect, useMemo, useReducer, useState } from "react";

import { FirstScreen, type FirstAnswer } from "./first-screen";
import { isTeam, nextStop, stateAt, type Choice, type Decisions } from "./game";
import { before } from "./heads";
import { NEW_GAME, play, withHeld } from "./play-state";
import { outlookOf } from "./rules";
import { StopScreen } from "./stop-screen";
import { PAGE, ledTo, ledToShort, teamLedTo } from "./words";

/**
 * The game in the browser. Its state is the list of decisions; every screen is played again from that
 * list, so a decision that is taken back leaves nothing behind.
 */

/** Where the last decision led; in short at the next stop, where the first answer says nothing. */
function ledText(decisions: Decisions, { short = false } = {}): string {
  const last = decisions.at(-1);
  if (!last) return "";
  const [day, [team]] = last;
  const now = outlookOf(stateAt(decisions, day));
  if (team !== undefined && isTeam(team)) {
    return short ? "" : teamLedTo(team, now);
  }
  const was = outlookOf(before(decisions, day));
  return short ? ledToShort(was, now) : ledTo(was, now);
}

interface GameProps {
  answers: readonly FirstAnswer[];
  hint: string;
}
type Screen = "first" | "stop" | "end";

export function PlayGame({ answers, hint }: GameProps) {
  const [state, dispatch] = useReducer(play, NEW_GAME);
  const [isReady, setReady] = useState(false);
  const { decisions, held } = state;

  useEffect(() => setReady(true), []);

  const next = useMemo(() => nextStop(decisions), [decisions]);
  const screen: Screen = next === 0 ? "first" : next === null ? "end" : "stop";
  /** Where the last decision led; the first one says it in full. */
  const told = useMemo(
    () => ledText(decisions, { short: true }) || ledText(decisions),
    [decisions]
  );

  const onChoose = (choice: Choice | null) => {
    if (next === null) return;
    dispatch({ type: "choose", day: next, choice, isStill: true });
  };
  const onUndo = () => {
    dispatch({ type: "undo" });
  };
  const onToTheEnd = () => {
    if (next === null) return;
    let all = withHeld(decisions, next, held);
    for (let day = nextStop(all); day !== null; day = nextStop(all)) {
      all = [...all, [day, []]];
    }
    dispatch({ type: "toTheEnd", decisions: all });
  };
  return (
    <div>
      {isReady ? null : (
        <p className="qp-loading qp-with-script">{PAGE.loading}</p>
      )}
      <noscript>
        <p className="qp-loading">{PAGE.noScript}</p>
      </noscript>
      {screen === "first" ? (
        <FirstScreen
          answers={answers}
          hint={hint}
          note=""
          last={state.last}
          isReady={isReady}
          onChoose={onChoose}
        />
      ) : null}
      {screen === "stop" && next !== null ? (
        <StopScreen
          key={`${screen} ${JSON.stringify(decisions)}`}
          state={state}
          day={next}
          told={told}
          isKept={false}
          onChoose={onChoose}
          onSeveral={(isOn) => dispatch({ type: "several", isOn })}
          onDesk={(name) => dispatch({ type: "desk", desk: name })}
          onUndo={onUndo}
          onToTheEnd={onToTheEnd}
        />
      ) : null}
    </div>
  );
}
