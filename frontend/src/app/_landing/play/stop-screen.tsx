import { useEffect, useMemo, useRef } from "react";

import type { DeskName } from "../film/project";
import { YourBill } from "./bill";
import { Floors } from "./floors";
import {
  STOPS,
  cardOf,
  deskCardOf,
  stateAt,
  type Choice,
  type Decisions,
} from "./game";
import { Company, DayBar, before } from "./heads";
import { withHeld, type PlayState } from "./play-state";
import type { TeamState } from "./rules";
import * as words from "./words";

/** From this width on both companies stand side by side; `play.css` says the same. */
const WIDE = "(min-width: 900px)";

/** The reason, given once: a stop that would repeat it only asks the question. */
function reason(decisions: Decisions, s: TeamState): string {
  const card = cardOf(s);
  const text = words.whyText(s, card);
  const day = decisions.at(-1)?.[0] ?? 0;
  if (card.kind !== "cheaper" || day === 0) return text;
  const then = before(decisions, day);
  const was = cardOf(then);
  return was.kind === "cheaper" && text && words.whyText(then, was) === text
    ? words.WHY_AGAIN
    : text;
}

const Log = ({ news }: { news: readonly words.News[] }) =>
  news.length > 0 ? (
    <ul>
      {news.map(([day, text], i) => (
        <li key={i}>
          <b>Day {day}</b> {text}
        </li>
      ))}
    </ul>
  ) : (
    <p>{words.NOTHING_HAPPENED}</p>
  );

export interface StopProps {
  state: PlayState;
  day: number;
  /** Where the last decision led. */
  told: string;
  /** The browser keeps the game in this tab. */
  isKept: boolean;
  onChoose: (choice: Choice | null) => void;
  onSeveral: (isOn: boolean) => void;
  onDesk: (desk: DeskName | null) => void;
  onUndo: () => void;
  onToTheEnd: () => void;
}
export function StopScreen({
  state,
  day,
  told,
  isKept,
  onChoose,
  onSeveral,
  onDesk,
  onUndo,
  onToTheEnd,
}: StopProps) {
  const { decisions, held, desk, several } = state;
  /** Before anything was decided today, and with what is held. */
  const was = useMemo(() => before(decisions, day), [decisions, day]);
  const s = useMemo(
    () => stateAt(withHeld(decisions, day, held), day),
    [decisions, day, held]
  );
  const card = cardOf(s);
  const shown = useMemo(
    () => (desk ? deskCardOf(s, desk) : card),
    [s, desk, card]
  );
  const mark = card.kind === "late" ? card.desk : null;
  const from = decisions.at(-1)?.[0] ?? 0;
  const since = useMemo(
    () => (from > 0 ? words.sinceLastStop(before(decisions, from), was) : null),
    [decisions, from, was]
  );
  const sinceTexts = since ? words.sinceTexts(since) : null;
  const news = useMemo(
    () => words.happened(decisions, from, day),
    [decisions, from, day]
  );
  const isAskDay = day === s.f.askDay;
  const request = isAskDay ? words.requestText(was) : null;
  const log = useRef<HTMLDetailsElement>(null);
  const bill = useRef<HTMLDetailsElement>(null);
  const onBill = () => {
    const box = bill.current;
    if (!box) return;
    box.open = true;
    box.scrollIntoView({ block: "start", behavior: "instant" });
    box.querySelector("summary")?.focus({ preventScroll: true });
  };
  useEffect(() => {
    if (log.current) log.current.open = window.matchMedia(WIDE).matches;
  }, []);

  return (
    <div className="qp-stop">
      <div className="qp-clock">
        <DayBar
          day={day}
          s={s}
          decisions={decisions}
          finish={card.now.day}
          note={day === STOPS.at(-1) ? words.FINAL : ""}
        />
      </div>
      {told ? <p className="qp-told">{told}</p> : null}
      <div className="qp-totals">
        <Company
          who="halvorn"
          head={words.halvornHead(day)}
          since={
            sinceTexts ? { paid: sinceTexts.halvorn, days: "" } : undefined
          }
        />
        <Company
          who="you"
          head={words.yourHead(was)}
          onBill={onBill}
          since={
            sinceTexts
              ? { paid: sinceTexts.out, days: sinceTexts.days }
              : undefined
          }
        />
      </div>
      <Floors
        day={day}
        s={s}
        mark={mark}
        open={desk}
        onDesk={(name) => onDesk(desk === name ? null : name)}
      />
      <div className="qp-decide">
        {request ? (
          <p className="qp-news">
            <b>{request.first}</b> {request.rest}
          </p>
        ) : null}
        {held.length > 0 ? (
          <p className="qp-strong">{words.heldText(day, held)}</p>
        ) : null}
        <h2 className="qp-q" tabIndex={-1}>
          {words.standingText(card.now, s)}
        </h2>
        <div className="qp-why">
          {desk ? (
            <button
              type="button"
              className="qp-link qp-back"
              onClick={() => onDesk(null)}
            >
              {words.BUTTONS.suggestions}
            </button>
          ) : null}
          <p>{desk ? words.openedText(s, desk) : reason(decisions, s)}</p>
        </div>
        <div className="qp-answers">
          {shown.offers.map(({ id, spare = false }) => {
            const { title, details } = words.answerText(s, id, {
              mark: desk ?? mark,
              spare,
            });
            return (
              <button
                key={id}
                type="button"
                className="qp-ans"
                data-choice={id}
                onClick={() => onChoose(id)}
              >
                <span className="qp-a">{title}</span>
                <span className="qp-b">{details}</span>
              </button>
            );
          })}
          <button
            type="button"
            className="qp-ans qp-leave"
            onClick={() => onChoose(null)}
          >
            <span className="qp-a">
              {held.length > 0
                ? words.LEAVE.held
                : desk
                  ? words.LEAVE.desk
                  : words.LEAVE.card}
            </span>
          </button>
          <div className="qp-more">
            <label>
              <input
                type="checkbox"
                checked={several}
                onChange={(event) => onSeveral(event.target.checked)}
              />
              <span>{words.BUTTONS.several}</span>
            </label>
            <button type="button" className="qp-link" onClick={onUndo}>
              {words.BUTTONS.undo}
            </button>
            <button type="button" className="qp-link" onClick={onToTheEnd}>
              {words.BUTTONS.toTheEnd}
            </button>
          </div>
        </div>
      </div>
      <div className="qp-after">
        <div>
          {isAskDay ? null : (
            <p>
              {words.daysSoFarText(was)} {words.newCostText(decisions, was)}
            </p>
          )}
          <p>{words.WHAT_AMOUNTS_MEAN}</p>
          {isKept ? <p>{words.PAGE.kept}</p> : null}
          <details ref={bill} className="qp-bill-box">
            <summary>{words.BUTTONS.bill}</summary>
            <YourBill s={was} isOpen />
          </details>
        </div>
        <details ref={log}>
          <summary>{words.happenedSince(from)}</summary>
          {since ? (
            <p className="qp-narrow">{words.sinceSentence(since)}</p>
          ) : null}
          <div className="qp-logs">
            <div>
              <h3>{words.FIRST.halvorn.name}</h3>
              <Log news={news.halvorn} />
            </div>
            <div>
              <h3>{words.FIRST.you.name}</h3>
              <Log news={news.you} />
            </div>
          </div>
        </details>
      </div>
    </div>
  );
}
