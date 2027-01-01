"use client";

import {
  Component,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react";

import { NEW_FINISH_DAY, type DeskName } from "../film/project";
import { ClockScreen } from "./clock-screen";
import { EndScreen } from "./end-screen";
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
import { forget, remember, remembered } from "./memory";
import type { Typed } from "./own-numbers";
import { NEW_GAME, play, withHeld } from "./play-state";
import { costOf, outlookOf } from "./rules";
import { StopScreen } from "./stop-screen";
import {
  NO_MORE,
  PAGE,
  ledTo,
  ledToShort,
  shownGameText,
  stopSpoken,
  teamLedTo,
} from "./words";

/**
 * The game in the browser. Its state is the list of decisions; every screen is played again from that
 * list, so a decision that is taken back leaves nothing behind.
 */

/** For so long after a new screen a press counts for nothing: the second half of a double-click. */
const QUIET = 400;

/** An error in a handler never reaches the boundary; it must not end the game, and not be lost either. */
const guarded =
  <A extends readonly unknown[]>(handler: (...args: A) => void) =>
  (...args: A): void => {
    try {
      handler(...args);
    } catch (error) {
      reportError(error);
    }
  };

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

function Game({
  answers,
  hint,
  kept,
}: GameProps & { kept: RefObject<Decisions> }) {
  const [state, dispatch] = useReducer(play, NEW_GAME);
  const [isReady, setReady] = useState(false);
  const [isOlder, setOlder] = useState(false);
  const [isKept, setKept] = useState(true);
  const [spoken, setSpoken] = useState("");
  /** Of the last screen; "Play again" goes back to the page's own. */
  const [typed, setTyped] = useState<Typed>({});
  const root = useRef<HTMLDivElement>(null);
  const quietUntil = useRef(0);
  const { decisions, runs } = state;

  // Once, when the page's script starts: the game of this tab, or the one from before an error.
  useEffect(() => {
    const found = remembered();
    if (kept.current.length > 0) {
      dispatch({ type: "resume", decisions: kept.current });
    } else if (found.kind === "game") {
      dispatch({ type: "resume", decisions: found.decisions });
    }
    setOlder(found.kind === "older");
    setReady(true);
  }, [kept]);
  useEffect(() => {
    if (!isReady) return;
    kept.current = decisions;
    if (decisions.length === 0) forget();
    else setKept(remember(decisions));
  }, [isReady, decisions, kept]);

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

  // A new screen: from the top, with the focus on what it is about.
  const otherGame = state.shown;
  const scene = `${screen} ${JSON.stringify([decisions, otherGame])}`;
  const shown = useRef<string | null>(null);
  useEffect(() => {
    if (!isReady) return;
    const isNew = shown.current !== null && shown.current !== scene;
    shown.current = scene;
    if (!isNew) return;
    quietUntil.current = performance.now() + QUIET;
    window.scrollTo({ top: 0, behavior: "instant" });
    root.current
      ?.querySelector<HTMLElement>(screen === "clock" ? ".qp-skip" : "h1")
      ?.focus({ preventScroll: true });
    setSpoken(
      screen === "clock"
        ? ledText(decisions)
        : screen === "stop" && next !== null
          ? `${wasStill.current ? `${ledText(decisions)} ` : ""}${stopSpoken(before(decisions, next))}`
          : otherGame
            ? shownGameText(decisions, otherGame)
            : ""
    );
  }, [isReady, scene, screen, decisions, next, otherGame]);

  // The same screen with other answers: after a desk was opened or closed, or one more was decided.
  const { desk, held } = state;
  const opened = useRef<DeskName | null>(null);
  useEffect(() => {
    quietUntil.current = Math.max(
      quietUntil.current,
      shown.current === null ? 0 : performance.now() + QUIET
    );
    const closed = opened.current;
    opened.current = desk;
    // What was pressed may be gone; then the focus goes to the desk, or to where things stand now.
    if (document.activeElement !== document.body) return;
    root.current
      ?.querySelector<HTMLElement>(
        closed ? `[data-desk="${closed}"]` : ".qp-decide h2"
      )
      ?.focus({ preventScroll: true });
  }, [desk, held]);

  const onChoose = guarded((choice: Choice | null) => {
    if (next === null) return;
    wasStill.current = isStill();
    setOlder(false);
    dispatch({ type: "choose", day: next, choice, isStill: isStill() });
  });
  const onUndo = guarded(() => {
    wasStill.current = false;
    dispatch({ type: "undo" });
  });
  const onToTheEnd = guarded(() => {
    if (next === null) return;
    let all = withHeld(decisions, next, held);
    for (let day = nextStop(all); day !== null; day = nextStop(all)) {
      all = [...all, [day, []]];
    }
    dispatch({ type: "toTheEnd", decisions: all });
  });
  const onAgain = guarded(() => {
    const end = replay(decisions);
    const last = { day: end.finishedOn ?? LAST_DAY, cost: costOf(end) };
    setTyped({});
    dispatch({ type: "again", last });
  });
  // The clock waits on this one, so it has to stay the same.
  const onArrive = useCallback(() => dispatch({ type: "arrive" }), []);

  const ignoreTooSoon = (event: MouseEvent) => {
    if (performance.now() >= quietUntil.current) return;
    event.stopPropagation();
    event.preventDefault();
  };

  return (
    <div ref={root} onClickCapture={ignoreTooSoon}>
      <p role="status" className="ql-visually-hidden">
        {spoken}
      </p>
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
          note={isOlder ? PAGE.corrected : ""}
          last={state.last}
          isReady={isReady}
          onChoose={onChoose}
        />
      ) : null}
      {screen === "stop" && next !== null ? (
        <StopScreen
          key={scene}
          state={state}
          day={next}
          told={told}
          isKept={isKept}
          onChoose={onChoose}
          onSeveral={(isOn) => dispatch({ type: "several", isOn })}
          onDesk={(name) => dispatch({ type: "desk", desk: name })}
          onUndo={onUndo}
          onToTheEnd={onToTheEnd}
        />
      ) : null}
      {screen === "clock" ? (
        <ClockScreen
          key={scene}
          decisions={decisions}
          to={to}
          told={told}
          onEnd={onArrive}
          onUndo={onUndo}
        />
      ) : null}
      {screen === "end" ? (
        <EndScreen
          key={scene}
          state={state}
          onUndo={onUndo}
          onAgain={onAgain}
          onShow={(game) => dispatch({ type: "show", game })}
          onSpeak={setSpoken}
          typed={typed}
          onType={setTyped}
        />
      ) : null}
    </div>
  );
}

/** Keeps the page when a screen cannot be drawn. */
class PlayBoundary extends Component<
  { children: ReactNode; isSecond: () => boolean; onAgain: () => void },
  { isBroken: boolean }
> {
  override state = { isBroken: false };
  static getDerivedStateFromError() {
    return { isBroken: true };
  }
  override render() {
    if (!this.state.isBroken) return this.props.children;
    return (
      <div className="qp-end">
        <h1>{this.props.isSecond() ? PAGE.wentWrongAgain : PAGE.wentWrong}</h1>
        <div>
          <button
            type="button"
            className="ql-btn ql-btn-primary"
            onClick={() => {
              this.props.onAgain();
              this.setState({ isBroken: false });
            }}
          >
            {PAGE.startAgain}
          </button>
        </div>
      </div>
    );
  }
}

export function PlayGame(props: GameProps) {
  /** Outlives an error, also where the browser keeps nothing. */
  const kept = useRef<Decisions>([]);
  const tried = useRef<Decisions | null>(null);
  /** Whether these decisions have been tried a second time already. */
  const isSecond = () => tried.current === kept.current;
  /** The same decisions, once more; if these cannot be drawn at all, a new game. */
  const onAgain = () => {
    if (isSecond()) {
      kept.current = [];
      forget();
    }
    tried.current = kept.current;
  };
  return (
    <PlayBoundary isSecond={isSecond} onAgain={onAgain}>
      <Game {...props} kept={kept} />
    </PlayBoundary>
  );
}
