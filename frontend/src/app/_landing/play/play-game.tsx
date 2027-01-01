"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";

import { NEW_FINISH_DAY } from "../film/project";
import { ClockScreen } from "./clock-screen";
import { FirstScreen, type FirstAnswer } from "./first-screen";
import {
  LAST_DAY,
  isTeam,
  nextStop,
  replay,
  stateAt,
  type Choice,
  type Decisions,
} from "./game";
import { before } from "./heads";
import { NEW_GAME, play, withHeld } from "./play-state";
import { outlookOf } from "./rules";
import { StopScreen } from "./stop-screen";
import { NO_MORE, PAGE, ledTo, ledToShort, teamLedTo } from "./words";

/**
 * The game in the browser. Its state is the list of decisions; every screen is played again from that
 * list, so a decision that is taken back leaves nothing behind.
 */

const isStill = () =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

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
type Screen = "first" | "stop" | "clock" | "end";

export function PlayGame({ answers, hint }: GameProps) {
  const [state, dispatch] = useReducer(play, NEW_GAME);
  const [isReady, setReady] = useState(false);
  const { decisions, held, runs } = state;

  useEffect(() => setReady(true), []);

  const next = useMemo(() => nextStop(decisions), [decisions]);
  const screen: Screen = runs
    ? "clock"
    : next === 0
      ? "first"
      : next === null
        ? "end"
        : "stop";
  const to = useMemo(
    () =>
      runs
        ? (next ??
          Math.max(replay(decisions).finishedOn ?? LAST_DAY, NEW_FINISH_DAY))
        : 0,
    [runs, next, decisions]
  );
  /** Without the clock nobody has seen where the first answer led, so the next stop says it in full. */
  const wasStill = useRef(false);
  const told = useMemo(() => {
    if (screen === "clock") {
      return `${ledText(decisions)}${next === null ? ` ${NO_MORE}` : ""}`;
    }
    if (screen !== "stop") return "";
    return (
      ledText(decisions, { short: true }) ||
      (wasStill.current ? ledText(decisions) : "")
    );
  }, [screen, decisions, next]);

  const onChoose = (choice: Choice | null) => {
    if (next === null) return;
    wasStill.current = isStill();
    dispatch({ type: "choose", day: next, choice, isStill: isStill() });
  };
  const onUndo = () => {
    wasStill.current = false;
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
  // The clock waits on this one, so it has to stay the same.
  const onArrive = useCallback(() => dispatch({ type: "arrive" }), []);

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
      {screen === "clock" ? (
        <ClockScreen
          key={`${screen} ${JSON.stringify(decisions)}`}
          decisions={decisions}
          to={to}
          told={told}
          onEnd={onArrive}
          onUndo={onUndo}
        />
      ) : null}
    </div>
  );
}
