import { useMemo, type CSSProperties, type ReactNode } from "react";

import { DESK_NAMES, halvornOn, type DeskName } from "../film/project";
import { waitingInTwoWeeks } from "./game";
import { HOME, piecesAt, teamOn, type TeamState } from "./rules";
import {
  DESKS_TEXT,
  DESK_DOES,
  DESK_LABEL,
  MOST_DRAWN,
  deskPeople,
  deskRoles,
  halvornDesk,
  markText,
  missingElsewhere,
  otherProjects,
  underDesks,
} from "./words";

/**
 * The same office floor twice, seen from above: four rooms, in each one table with four chairs. Only
 * who sits there differs. A person is a head with shoulders, an AI agent a hexagon, so the colour of a
 * company never carries the meaning alone.
 */

type Sitter = "person" | "person-off" | "freelancer" | "agent" | "agent-soon";
/** As many at every desk where Halvorn's work stands: a number that changed would look counted. */
const HALVORN_AGENTS = 2;

/** Four chairs in a row at each table, filled from the middle. */
const CHAIRS = [12.5, 29.5, 46.5, 63.5];
const FILLED = [1, 2, 0, 3];
/** Where so many sit; more than four move closer together. */
const placesOf = (n: number): number[] =>
  n <= CHAIRS.length
    ? FILLED.slice(0, n)
        .map((i) => CHAIRS[i] ?? 0)
        .sort((a, b) => a - b)
    : Array.from({ length: n }, (_, i) => 4 + (68 / n) * (i + 0.5));

/** Somebody seen from above, around 0/0, looking up. */
function Figure({ who }: { who: Sitter }) {
  switch (who) {
    case "freelancer":
      // Pointed shoulders: somebody from outside.
      return (
        <g className="qp-fig">
          <path className="qp-body" d="M0-.6 6.3 5.2H-6.3Z" />
          <circle className="qp-body" cy="-3" r="2.8" />
        </g>
      );
    case "person":
    case "person-off":
      return (
        <g className="qp-fig" data-away={who === "person-off" || undefined}>
          <path
            className="qp-body"
            d="M-5.9 5.2C-5.9 1.6-3.4.6 0 .6S5.9 1.6 5.9 5.2Z"
          />
          <circle className="qp-body" cy="-2.7" r="3" />
        </g>
      );
    case "agent":
    case "agent-soon":
      return (
        <g className="qp-fig" data-away={who === "agent-soon" || undefined}>
          <path
            className="qp-body"
            d="M0-5.9 5.1-2.95V2.95L0 5.9-5.1 2.95V-2.95Z"
          />
          <circle className="qp-core" r="1.9" />
        </g>
      );
  }
}
/** A figure inside a line of text or on an answer. */
export const Glyph = ({
  who,
  n = 1,
}: {
  who: "person" | "agent";
  n?: number;
}) => (
  <svg
    className="qp-glyph"
    viewBox={`-7.5 -7 ${15 * n} 14`}
    style={{ width: `${1.07 * n}em` }}
    aria-hidden="true"
  >
    {Array.from({ length: n }, (_, i) => (
      <g key={i} transform={`translate(${15 * i})`}>
        <Figure who={who} />
      </g>
    ))}
  </svg>
);

const IN_A_ROW = 16;
/** `tasks` is null where nobody knows what waits: no table is drawn that would look empty. */
function Table({
  sitters,
  tasks,
}: {
  sitters: readonly Sitter[];
  tasks: number | null;
}) {
  const places = placesOf(sitters.length);
  const isCrowded = sitters.length > CHAIRS.length;
  const scale = isCrowded ? Math.min(1, 68 / sitters.length / 12.6) : 1.12;
  return (
    <svg className="qp-table" viewBox="0 0 76 29" aria-hidden="true">
      {isCrowded
        ? null
        : CHAIRS.filter((x) => !places.includes(x)).map((x) => (
            <rect
              key={x}
              className="qp-chair"
              x={x - 5.5}
              y="17.5"
              width="11"
              height="9"
              rx="3"
            />
          ))}
      {tasks === null ? null : (
        <rect
          className="qp-top"
          x="2.5"
          y="1"
          width="71"
          height="14"
          rx="2.5"
        />
      )}
      {sitters.map((who, i) => (
        <g key={i} transform={`translate(${places[i]} 22.4) scale(${scale})`}>
          <Figure who={who} />
        </g>
      ))}
      {Array.from({ length: Math.min(MOST_DRAWN, tasks ?? 0) }, (_, i) => (
        <rect
          key={i}
          className="qp-task"
          x={4.7 + 3.9 * (i % IN_A_ROW)}
          y={10.5 - 3.9 * Math.floor(i / IN_A_ROW)}
          width="3"
          height="3"
        />
      ))}
      {(tasks ?? 0) > MOST_DRAWN ? (
        <path className="qp-plus" d="M67.2 8h4.8M69.6 5.6v4.8" />
      ) : null}
    </svg>
  );
}

/** Who is drawn at one of the player's tables. */
function sittersAt(s: TeamState, desk: DeskName): Sitter[] {
  const day = Math.max(1, s.day);
  const crew = teamOn(s, day).filter(({ role }) => HOME[role] === desk);
  const here = crew
    .filter(({ at }) => at !== "vacation")
    .map(({ source }): Sitter => (source === "own" ? "person" : "freelancer"));
  const coming = s.people.filter(
    (person) =>
      HOME[person.role] === desk &&
      person.from >= day &&
      person.until > person.from
  ).length;
  const agent: Sitter[] =
    desk === "build" || s.level[desk] > 0
      ? ["agent"]
      : s.setup.some((job) => job.desk === desk)
        ? ["agent-soon"]
        : [];
  const notHere = crew.length - here.length + coming;
  // The agent sits beside the first person.
  return [
    ...here.slice(0, 1),
    ...agent,
    ...here.slice(1),
    ...Array<Sitter>(notHere).fill("person-off"),
  ];
}
const agentsAt = (day: number, desk: DeskName): Sitter[] =>
  halvornDesk(day, desk).length > 0
    ? Array<Sitter>(HALVORN_AGENTS).fill("agent")
    : [];

// ---- work on its way from table to table

interface Move {
  key: string;
  from: number;
  lane: number;
}
/** A dot is gone after so many days. */
const DRAWN_DAYS = 4;
const MOST_MOVES = 3;
const sum = (numbers: readonly number[]) =>
  numbers.reduce((all, n) => all + n, 0);
/** Tasks that have left the desk with this number so far. */
const passed = (s: TeamState, k: number): number =>
  Math.round(
    sum(DESK_NAMES.slice(k + 1).map((desk) => sum(s.queue[desk]))) + sum(s.done)
  );
function yourMoves(states: readonly TeamState[], at: number): Move[] {
  const moves: Move[] = [];
  for (let i = Math.max(1, at - DRAWN_DAYS + 1); i <= at; i++) {
    const [before, s] = [states[i - 1], states[i]];
    if (!before || !s) continue;
    DESK_NAMES.forEach((_, from) => {
      const n = Math.min(MOST_MOVES, passed(s, from) - passed(before, from));
      for (let lane = 0; lane < n; lane++) {
        moves.push({ key: `${s.day} ${from} ${lane}`, from, lane });
      }
    });
  }
  return moves;
}
/** An illustration, as the page says: the film knows the parts at each desk, not each task. */
function halvornMoves(day: number): Move[] {
  const moves: Move[] = [];
  for (let on = Math.max(1, day - DRAWN_DAYS + 1); on <= day; on++) {
    halvornOn(on).parts.forEach(({ desks }, part) => {
      if ((on + part) % 2) return;
      DESK_NAMES.forEach((desk, from) => {
        const next = DESK_NAMES[from + 1];
        if (desks.includes(desk) && (!next || desks.includes(next))) {
          moves.push({
            key: `${on} ${from} ${part}`,
            from,
            lane: part % MOST_MOVES,
          });
        }
      });
    });
  }
  return moves;
}
/** Kept out of the UI Bridge, which would read the layout on every frame. */
const Moves = ({ moves }: { moves: readonly Move[] }) => (
  <span className="qp-moves" aria-hidden="true" data-ui-bridge-inspector="">
    {moves.map(({ key, from, lane }) => (
      <i
        key={key}
        style={{ "--from": from, "--lane": lane } as CSSProperties}
      />
    ))}
  </span>
);

// ---- both floors

/** What the squares and the hexagons are. It begins with whose floor it is. */
function Caption({ wide, narrow }: { wide: string; narrow: string }) {
  const line = (text: string) => {
    const at = text.indexOf(":");
    return (
      <>
        <b>{text.slice(0, at)}</b>
        {text.slice(at)}
      </>
    );
  };
  return (
    <p className="qp-cap">
      <span className="qp-narrow">{line(narrow)}</span>
      <span className="qp-wide">{line(wide)}</span>
    </p>
  );
}
function OtherProjects({
  whom,
  missing,
}: {
  whom: "halvorn" | "you";
  missing: number;
}) {
  const text = otherProjects(whom, missing);
  return (
    <p className="qp-others">
      {text.whose} <b>{text.missing}</b>
      <span className="qp-empty" aria-hidden="true">
        {Array.from({ length: missing }, (_, i) => (
          <i key={i} />
        ))}
      </span>
    </p>
  );
}

/** A marked room is filled to the top when so much work waits there in two weeks. */
const FULL = { days: 40, tasks: 80 };
const levelOf = (s: TeamState, desk: DeskName): number =>
  Math.min(
    1,
    desk === "plan"
      ? piecesAt(s, desk) / FULL.tasks
      : waitingInTwoWeeks(s)[desk] / FULL.days
  );

interface DeskProps {
  s: TeamState | null;
  desk: DeskName;
  isMarked: boolean;
  isOpen: boolean;
  onDesk?: ((desk: DeskName) => void) | undefined;
  moves: ReactNode;
}
const Label = ({ desk }: { desk: DeskName }) => (
  <span className="qp-label">
    <strong>{DESK_LABEL[desk]}</strong>
    <span className="qp-does">{DESK_DOES[desk]}</span>
  </span>
);
function YourDesk({ s, desk, isMarked, isOpen, onDesk, moves }: DeskProps) {
  const roles = s ? deskRoles(s, desk) : null;
  const mark = s && isMarked ? markText(s, desk) : null;
  // At Plan the whole rest of the program waits, so it is drawn only where that is the trouble.
  const tasks = s && (desk !== "plan" || mark) ? piecesAt(s, desk) : 0;
  const inside = (
    <>
      <Label desk={desk} />
      <span className="qp-bay">
        <Table sitters={s ? sittersAt(s, desk) : []} tasks={tasks} />
        {moves}
      </span>
      <span className="qp-who">
        <span className="qp-narrow">{roles?.short}</span>
        <span className="qp-wide">
          {roles?.long}
          {roles?.away ? <span className="qp-away">{roles.away}</span> : null}
        </span>
      </span>
      {mark ? <span className="qp-flag">{mark.short}</span> : null}
    </>
  );
  const shared = {
    className: "qp-desk",
    "data-mark": mark ? "" : undefined,
    style:
      s && mark
        ? ({
            "--level": `${Math.round(100 * levelOf(s, desk))}%`,
          } as CSSProperties)
        : undefined,
  };
  if (!s || !onDesk) return <div {...shared}>{inside}</div>;
  return (
    <button
      {...shared}
      type="button"
      data-desk={desk}
      aria-expanded={isOpen}
      aria-label={`${DESK_LABEL[desk]}: ${deskPeople(s, desk).join(", ")}${mark ? `. ${mark.long}` : ""}`}
      onClick={() => onDesk(desk)}
    >
      {inside}
    </button>
  );
}

/** Where the line beside the badge stands: on the wider side of it, never under it. */
const BESIDE: Readonly<Record<DeskName, string>> = {
  plan: "2 / 5",
  build: "3 / 5",
  check: "1 / 3",
  test: "1 / 4",
};

interface FloorsProps {
  day: number;
  /** Null before the first answer: nobody sits there yet. */
  s: TeamState | null;
  /** The desk that holds the player's team up. */
  mark?: DeskName | null;
  open?: DeskName | null;
  onDesk?: (desk: DeskName) => void;
  /** The states of a run, and where in it the clock is. */
  run?: { states: readonly TeamState[]; at: number };
}
export function Floors({
  day,
  s,
  mark = null,
  open = null,
  onDesk,
  run,
}: FloorsProps) {
  const moves = useMemo(
    () =>
      run
        ? { halvorn: halvornMoves(day), you: yourMoves(run.states, run.at) }
        : null,
    [run, day]
  );
  const isOff =
    run !== undefined &&
    (isWeekend(day) || (s !== null && s.finishedOn !== null));
  const missing = s && s.finishedOn === null ? missingElsewhere(s) : 0;
  const under = s && s.finishedOn === null ? underDesks(s) : null;
  return (
    <div className="qp-floors" data-run={run ? "" : undefined}>
      <section className="qp-floor qp-h">
        <Caption wide={DESKS_TEXT.halvorn} narrow={DESKS_TEXT.halvornNarrow} />
        <OtherProjects whom="halvorn" missing={0} />
        <div className="qp-room" role="group" aria-label={DESKS_TEXT.halvorn}>
          {DESK_NAMES.map((desk) => {
            const agents = agentsAt(day, desk);
            return (
              <div className="qp-desk" key={desk}>
                <Label desk={desk} />
                <span className="qp-bay">
                  <Table sitters={agents} tasks={null} />
                  {moves && desk === "plan" ? (
                    <Moves moves={moves.halvorn} />
                  ) : null}
                </span>
                <span className="qp-who qp-wide">
                  {agents.length > 0 ? DESKS_TEXT.halvornShort : ""}
                </span>
              </div>
            );
          })}
        </div>
      </section>
      <section className="qp-floor qp-y" data-off={isOff || undefined}>
        <Caption
          wide={run ? DESKS_TEXT.youRuns : DESKS_TEXT.you}
          narrow={run ? DESKS_TEXT.youRunsNarrow : DESKS_TEXT.youNarrow}
        />
        <OtherProjects whom="you" missing={missing} />
        <div className="qp-room">
          {DESK_NAMES.map((desk) => (
            <YourDesk
              key={desk}
              s={s}
              desk={desk}
              isMarked={mark === desk}
              isOpen={open === desk}
              onDesk={onDesk}
              moves={
                moves && desk === "plan" ? <Moves moves={moves.you} /> : null
              }
            />
          ))}
          {under && !run ? (
            <p
              className="qp-under"
              style={{ gridColumn: mark ? BESIDE[mark] : "1 / 5" }}
            >
              <b>{under.name}</b>
              {under.text}
            </p>
          ) : null}
        </div>
      </section>
    </div>
  );
}
/** People work Monday to Friday; day 1 is a Monday. */
export const isWeekend = (day: number): boolean => day > 0 && (day - 1) % 7 > 4;
