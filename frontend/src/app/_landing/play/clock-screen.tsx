import { useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { NEW_FINISH_DAY } from "../film/project";
import { Floors, Glyph, isWeekend } from "./floors";
import { daysBetween, stateAt, type Decisions } from "./game";
import { Company, DayBar } from "./heads";
import { outlookOf, type TeamState } from "./rules";
import {
  BUTTONS,
  DESKS_TEXT,
  FIRST,
  happened,
  halvornHead,
  ownerSoFar,
  yourHead,
  type News,
} from "./words";

/** Milliseconds for one day. */
const PER_DAY = 280;
/** Once Halvorn is done, the rest takes at most so many milliseconds. */
const AFTER_HALVORN = 6_000;
/** Not drawn more often than this; where a day is shorter, several pass at once. */
const LEAST_STEP = 50;
/** So many days a piece of news stays. */
const NEWS_DAYS = 7;

/** How long the clock shows a day, and how many days it then goes on. */
export function pace(day: number, to: number): { ms: number; days: number } {
  const perDay =
    day < NEW_FINISH_DAY
      ? PER_DAY
      : Math.min(PER_DAY / 2, AFTER_HALVORN / (to - NEW_FINISH_DAY));
  const days = Math.max(1, Math.ceil(LEAST_STEP / perDay));
  return { ms: days * perDay, days };
}

const onVisibility = (changed: () => void) => {
  document.addEventListener("visibilitychange", changed);
  return () => document.removeEventListener("visibilitychange", changed);
};
const useHidden = () =>
  useSyncExternalStore(
    onVisibility,
    () => document.hidden,
    () => false
  );

/** A box over the whole page, as the one for signing in. It stands beside the page, in the body. */
const OPEN_BOX =
  ':is([role="dialog"], [role="alertdialog"])[data-state="open"], [aria-modal="true"]';
const isCovered = () => document.querySelector(OPEN_BOX) !== null;
const onBodyChange = (changed: () => void) => {
  const observer = new MutationObserver(changed);
  observer.observe(document.body, { childList: true });
  return () => observer.disconnect();
};
const useCovered = () =>
  useSyncExternalStore(onBodyChange, isCovered, () => false);

/** The day of the clock, from one day to another; `onEnd` when it is there. */
function useClock(from: number, to: number, onEnd: () => void): number {
  const [day, setDay] = useState(from);
  const isHidden = useHidden();
  const isBehindBox = useCovered();
  const isWaiting = isHidden || isBehindBox;
  useEffect(() => {
    if (isWaiting) return;
    if (day >= to) {
      onEnd();
      return;
    }
    const { ms, days } = pace(day, to);
    const timer = setTimeout(() => setDay(Math.min(to, day + days)), ms);
    return () => clearTimeout(timer);
  }, [day, to, isWaiting, onEnd]);
  return day;
}

/** The newest piece of news of one company. It begins with whose it is. */
function Latest({
  who,
  news,
  day,
}: {
  who: "halvorn" | "you";
  news: readonly News[];
  day: number;
}) {
  const last = news.filter(([on]) => on <= day).at(-1);
  const { name } = FIRST[who];
  const isNew = last !== undefined && day - last[0] < NEWS_DAYS;
  return (
    <p className={`qp-event ${who === "you" ? "qp-y" : "qp-h"}`}>
      {isNew ? (
        <>
          <Glyph who={who === "you" ? "person" : "agent"} />
          <b>
            {name}, day {last[0]}:
          </b>{" "}
          {last[1]}
        </>
      ) : who === "halvorn" ? (
        <>
          <Glyph who="agent" />
          <b>{name}</b>
          {ownerSoFar(day).slice(name.length)}
        </>
      ) : null}
    </p>
  );
}

export function ClockScreen({
  decisions,
  to,
  told,
  onEnd,
  onUndo,
}: {
  decisions: Decisions;
  /** The next stop, or the end. */
  to: number;
  /** Where the decision led. */
  told: string;
  onEnd: () => void;
  onUndo: () => void;
}) {
  const from = decisions.at(-1)?.[0] ?? 0;
  const states = useMemo(
    () => daysBetween(decisions, from, to),
    [decisions, from, to]
  );
  const news = useMemo(
    () => happened(decisions, from, to),
    [decisions, from, to]
  );
  const decided = useMemo(() => stateAt(decisions, from), [decisions, from]);
  const day = useClock(from, to, onEnd);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Escape for a box over the page closes that box, and nothing else.
      if (event.key !== "Escape" || event.defaultPrevented || isCovered()) {
        return;
      }
      onEnd();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onEnd]);

  // The list ends on the day on which the player's program is ready.
  const at = Math.min(day - from, states.length - 1);
  const s: TeamState = states[at] ?? decided;
  const run = useMemo(() => ({ states, at }), [states, at]);
  const isOff = s.finishedOn === null && isWeekend(day);
  return (
    <div className="qp-stop">
      <div className="qp-clock" data-run="">
        <DayBar
          day={day}
          s={decided}
          decisions={decisions}
          finish={outlookOf(decided).day}
          note={isOff ? DESKS_TEXT.weekend : ""}
        />
        <button type="button" className="qp-link qp-skip" onClick={onEnd}>
          {BUTTONS.skip}
        </button>
      </div>
      <p className="qp-led">{told}</p>
      <button type="button" className="qp-link" onClick={onUndo}>
        {BUTTONS.undo}
      </button>
      <div className="qp-totals">
        <Company who="halvorn" head={halvornHead(day)} />
        <Company who="you" head={yourHead(s)} />
      </div>
      <div className="qp-events">
        <Latest who="halvorn" news={news.halvorn} day={day} />
        <Latest who="you" news={news.you} day={day} />
      </div>
      <Floors day={day} s={s} run={run} />
    </div>
  );
}
