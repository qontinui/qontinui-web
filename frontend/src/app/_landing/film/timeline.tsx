import { hueVar, mix, ramp, settle } from "./kit";
import { FINISH_DAY, FINISH_RANGE, PHASES, type Phase } from "./project";
import "./timeline.css";

/**
 * The project's timeline as the customer's page shows it: one bar per part of the work, today's line,
 * and a mark on every part that is done. The first report draws it empty, the daily page fills it,
 * and a larger change moves its end.
 */
export function Timeline({
  width,
  row,
  label,
  font,
  day = 0,
  grow = () => 1,
  finish = FINISH_DAY,
  finishShare = 1,
  showRange = false,
  today,
  extras = [],
  days = 160,
}: {
  width: number;
  /** Height of a row, width of the label column, size of the text; all in the film's pixels. */
  row: number;
  label: number;
  font: number;
  day?: number;
  /** 0 to 1 per bar while the plan is being drawn. */
  grow?: (index: number) => number;
  finish?: number;
  finishShare?: number;
  showRange?: boolean;
  /** Opacity of today's marker; without it there is no room for one. */
  today?: number;
  /** Parts added later, and how far each has come in. */
  extras?: ReadonlyArray<{ phase: Phase; share: number }>;
  days?: number;
}) {
  // Added parts stand before the last one, and make room for themselves as they come in.
  const rows = [
    ...PHASES.slice(0, -1).map((phase) => ({
      phase,
      added: 1,
      isExtra: false,
    })),
    ...extras.map(({ phase, share }) => ({
      phase,
      added: share,
      isExtra: true,
    })),
    ...PHASES.slice(-1).map((phase) => ({ phase, added: 1, isExtra: false })),
  ];
  const x = (d: number) => label + (d / days) * (width - label);
  const lineUp = (i: number) =>
    rows.slice(0, i).reduce((sum, { added }) => sum + added, 0) * row;
  const bottom = lineUp(rows.length - 1) + row;
  const bar = row * 0.44;
  // The closest labels that have room beside each other.
  const room = font * 4.6;
  const step = [30, 60].find((d) => x(d) - x(0) >= room) ?? 90;
  // Today's marker carries its name above the first row.
  const top = today === undefined ? 0 : font * 1.5;
  const height = top + bottom + font * 2.5;
  return (
    <svg
      className="qf-timeline"
      viewBox={`0 ${-top} ${width} ${height}`}
      width={width}
      height={height}
      style={{ fontSize: font }}
    >
      {[0, 30, 60, 90, 120, 150].map((d) => (
        <g key={d}>
          <path className="tl-grid" d={`M${x(d)} 0 V${bottom + 6}`} />
          {d % step === 0 && Math.abs(x(finish) - x(d)) > room ? (
            <text
              className="tl-day"
              x={x(d)}
              y={bottom + font * 1.45}
              textAnchor={d === 0 ? "start" : "middle"}
            >
              {d === 0 ? "Start" : `Day ${d}`}
            </text>
          ) : null}
        </g>
      ))}
      {showRange ? (
        <rect
          className="tl-range"
          x={x(FINISH_RANGE[0])}
          y={0}
          width={x(FINISH_RANGE[1]) - x(FINISH_RANGE[0])}
          height={bottom + 6}
          opacity={finishShare}
        />
      ) : null}
      {rows.map(({ phase, added, isExtra }, i) => {
        const share = isExtra ? added : grow(i);
        const last = i === rows.length - 1;
        // The last part ends on the finish day, wherever that has moved to.
        const from = last ? phase.from + (finish - FINISH_DAY) : phase.from;
        const to = last ? finish : phase.to;
        const y = lineUp(i) + row / 2;
        const full = (x(to) - x(from)) * share;
        const done = Math.min(
          full,
          Math.max(0, x(Math.min(day, to)) - x(from))
        );
        const complete = day >= to ? 1 : 0;
        return (
          <g
            key={phase.name}
            style={hueVar(phase.hue)}
            opacity={isExtra ? added : 1}
          >
            <text
              className="tl-label"
              x={0}
              y={y + font * 0.34}
              opacity={ramp(share, 0, 0.3)}
            >
              {phase.name}
            </text>
            <rect
              className="tl-bar"
              x={x(from)}
              y={y - bar / 2}
              width={full}
              height={bar}
              rx={bar / 2}
            />
            {/* Cut off at today, so that one day of a long part does not look like a week. */}
            {done > 0 ? (
              <svg x={x(from)} y={y - bar / 2} width={done} height={bar}>
                <rect
                  className="tl-done"
                  width={full}
                  height={bar}
                  rx={bar / 2}
                />
              </svg>
            ) : null}
            {complete ? (
              <g transform={`translate(${x(to) - bar / 2} ${y})`}>
                <circle
                  className="tl-mark"
                  r={bar * 0.74}
                  style={{
                    transform: `scale(${ramp(day, to, to + 0.6, settle)})`,
                  }}
                />
                <path
                  className="tl-tick"
                  d={`M${-bar * 0.3} ${bar * 0.02} L${-bar * 0.06} ${bar * 0.27} L${bar * 0.34} ${-bar * 0.24}`}
                />
              </g>
            ) : null}
          </g>
        );
      })}
      <g opacity={finishShare}>
        <path className="tl-finish" d={`M${x(finish)} -4 V${bottom + 6}`} />
        <text
          className="tl-finish-text"
          x={x(finish)}
          y={bottom + font * 1.45}
          textAnchor="middle"
        >
          Day {Math.round(finish)}
        </text>
      </g>
      {today ? (
        <g
          opacity={today}
          transform={`translate(${mix(x(0), x(days), day / days)} 0)`}
        >
          <path className="tl-today" d={`M0 -4 V${bottom + 6}`} />
          <circle className="tl-today-dot" cy={-4} r={font * 0.28} />
          <text className="tl-today-text" x={font * 0.5} y={font * -0.32}>
            Today
          </text>
        </g>
      ) : null}
    </svg>
  );
}
