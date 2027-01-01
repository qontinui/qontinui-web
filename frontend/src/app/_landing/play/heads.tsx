import { PART_DAYS } from "./figures";
import { STOPS, stateAt, type Decisions } from "./game";
import { dueDay, outlookOf, type TeamState } from "./rules";
import { trackLabel, type CompanyHead } from "./words";

/** What a stop and the clock share: the day with its track, and how far both companies are. */

/** The track has one scale for the whole game, and only ever grows where a finish lies beyond it. */
const TRACK_DAYS = 240;

/** A day before anything is decided on it. */
export const before = (decisions: Decisions, day: number): TeamState =>
  stateAt(decisions, day, undefined, { beforeDeciding: true });

function trackEnd(decisions: Decisions): number {
  const finishes = decisions.flatMap(([day]) => [
    ...(day > 0 ? [outlookOf(before(decisions, day)).day] : []),
    outlookOf(stateAt(decisions, day)).day,
  ]);
  return Math.max(TRACK_DAYS, ...finishes.filter(Number.isFinite));
}

/** Halvorn's finish stands above the line and the player's below it, so that they never meet. */
export function DayBar({
  day,
  s,
  decisions,
  finish,
  note,
}: {
  day: number;
  /** Says by when Halvorn is done: later, once the two languages are asked for. */
  s: TeamState;
  decisions: Decisions;
  finish: number;
  note: string;
}) {
  const hasFinish = Number.isFinite(finish);
  const end = Math.max(trackEnd(decisions), hasFinish ? finish : 0, day);
  const at = (on: number) => `${(100 * on) / end}%`;
  const due = dueDay(s.day, s.f);
  return (
    <>
      <div className="qp-day">
        <h1 tabIndex={-1}>Day {day}</h1>
        {note ? <span>{note}</span> : null}
      </div>
      <div className="qp-track" data-ui-bridge-id="play-track">
        <i style={{ width: at(day) }} />
        {STOPS.slice(1)
          .filter((stop) => stop < end)
          .map((stop) => (
            <em
              key={stop}
              data-past={stop <= day || undefined}
              style={{ left: at(stop) }}
            />
          ))}
        <span className="qp-finish qp-h" style={{ width: at(due) }}>
          {trackLabel("halvorn", due)}
        </span>
        {hasFinish ? (
          <span className="qp-finish qp-y" style={{ width: at(finish) }}>
            {trackLabel("you", finish)}
          </span>
        ) : null}
      </div>
    </>
  );
}

const width = (share: number) => ({ width: `${Math.round(share * 100)}%` });
/** One plain bar on a phone, and the seven parts from 900 px on. Its share stands beside it as text. */
function Bar({ head }: { head: CompanyHead }) {
  return (
    <>
      <span className="qp-bar qp-narrow" aria-hidden="true">
        <i>
          <b style={width(head.share)} />
        </i>
      </span>
      <span className="qp-bar qp-wide" aria-hidden="true">
        {head.parts.map((share, i) => (
          <i key={i} style={{ flexGrow: PART_DAYS[i] ?? 1 }}>
            <b style={width(share)} />
          </i>
        ))}
      </span>
    </>
  );
}
export function Company({
  who,
  head,
  since,
  onBill,
}: {
  who: "halvorn" | "you";
  head: CompanyHead;
  /** What the time since the last stop added to each number, on a wide screen. */
  since?: { paid: string; days: string } | undefined;
  /** At a stop the sum of the bill opens it. */
  onBill?: () => void;
}) {
  const inAll = (
    <>
      <span className="qp-narrow">{head.inAllShort}</span>
      <span className="qp-wide">{head.inAll}</span>
    </>
  );
  return (
    <section
      className={`qp-co ${who === "you" ? "qp-y" : "qp-h"}`}
      data-ui-bridge-id={`play-${who}`}
    >
      <h2>{head.name}</h2>
      <span className="qp-done">
        <span className="qp-narrow">{head.doneShort}</span>
        <span className="qp-wide">
          {head.done}, {head.partsReady}
        </span>
      </span>
      <Bar head={head} />
      <span className="qp-num">
        <b>{head.paid.amount}</b> {head.paid.whom}
        {since?.paid ? (
          <span className="qp-since qp-wide">{since.paid}</span>
        ) : null}
      </span>
      <span className="qp-num">
        <b>{head.ownDays.amount}</b> {head.ownDays.whose}
        {since?.days ? (
          <span className="qp-since qp-wide">{since.days}</span>
        ) : null}
      </span>
      {onBill ? (
        <button type="button" className="qp-link qp-all" onClick={onBill}>
          {inAll}
        </button>
      ) : (
        <span className="qp-all">{inAll}</span>
      )}
    </section>
  );
}
