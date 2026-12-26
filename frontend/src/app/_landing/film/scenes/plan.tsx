import { Q_TREE, Q_TRUNK, hueAt } from "../../q-mark";
import {
  chance,
  hueVar,
  inOut,
  mix,
  out,
  ramp,
  settle,
  type Stage,
} from "../kit";
import { FINISH_DAY, PHASES } from "../project";

/**
 * Chapter 3, inside the twin: the logo's tree grows and carries the plan's parts, the same six the
 * report lists, and then the project is played through run by run. Each line is one run from start to finish; where it finishes
 * it adds a block, and the blocks pile up around the day the report will name.
 */

/** Where each part of the plan hangs in the tree (`Q_TREE` ids), in the order of `PHASES`. */
const LEAVES = [
  { node: "m", side: "left" },
  { node: "c", side: "left" },
  { node: "a", side: "top" },
  { node: "g", side: "right" },
  { node: "h", side: "right" },
  { node: "j", side: "right" },
] as const;

const RUNS = 110;
/** The time axis, and how many days one column of blocks stands for. */
export const DAYS = 224;
const COLUMN = 4;

/** One run: the day it finishes and the shape of its progress. Drawn from the seed, so always the same. */
export const RUN_LIST = Array.from({ length: RUNS }, (_, i) => {
  const bell =
    (chance(i + 1) + chance(i + 201) + chance(i + 401) + chance(i + 601)) / 4 -
    0.5;
  const finish = FINISH_DAY + bell * 84 + (chance(i + 801) > 0.94 ? 20 : 0);
  const lean = 0.75 + chance(i + 31) * 0.75;
  const wave = (chance(i + 57) - 0.5) * 0.12;
  const points = Array.from({ length: 29 }, (_, k) => {
    const x = k / 28;
    const s =
      x ** (1 + lean * 0.5) * (1 - (1 - x) ** 2) * 0.55 +
      x * x * (3 - 2 * x) * 0.45;
    return [
      x * finish,
      Math.min(
        1,
        Math.max(
          0,
          s + Math.sin(x * Math.PI * 3 + i) * wave * Math.sin(x * Math.PI)
        )
      ),
    ] as const;
  });
  return { finish, bin: Math.round(finish / COLUMN) * COLUMN, points };
});
interface Chart {
  x: number;
  y: number;
  w: number;
  h: number;
  /** Height of one run's block. */
  block: number;
}
const dayOn = (chart: Chart, day: number) => chart.x + (day / DAYS) * chart.w;
const doneOn = (chart: Chart, done: number) => chart.y - done * chart.h;
/** The chart of each cut with every run's line. The lines never change, so no frame has to draw them up again. */
const withLines = (chart: Chart) => ({
  chart,
  lines: RUN_LIST.map((run) =>
    run.points
      .map(
        ([day, done], k) =>
          `${k ? "L" : "M"}${dayOn(chart, day).toFixed(1)} ${doneOn(chart, done).toFixed(1)}`
      )
      .join("")
  ),
});
const TALL = withLines({ x: 116, y: 1010, w: 890, h: 410, block: 9.5 });
const WIDE = withLines({ x: 700, y: 798, w: 1110, h: 440, block: 9.5 });
/** How many runs before this one finished in the same column: the height of its block. */
const STACKED = RUN_LIST.map(
  (run, i) =>
    RUN_LIST.slice(0, i).filter((other) => other.bin === run.bin).length
);

const RUNS_FROM = 5.4;
const RUNS_FOR = 3.1;
/** Runs start slowly, then come faster. */
const startOf = (i: number) => RUNS_FROM + RUNS_FOR * (i / RUNS) ** 0.62;
const RUN_TAKES = 0.55;
/** Seconds into the chapter at which a branch starts to grow; the first ones do so inside the glass. */
const growsAt = (i: number) => -0.6 + i * 0.235;

export function Plan({ t, stage }: { t: number; stage: Stage }) {
  const { tall, width, height } = stage;
  const shift = ramp(t, 4.5, 5.5, inOut);
  const leave = ramp(t, 10.8, 11.5, inOut);
  const big = tall ? { x: 540, y: 606, s: 5.5 } : { x: 960, y: 486, s: 5.1 };
  // On a phone the trunk comes down at the start of the axis and stands as its upright.
  const small = tall ? { x: 116, y: 300, s: 1.75 } : { x: 330, y: 436, s: 3.6 };
  const tree = {
    x: mix(big.x, small.x, shift),
    y: mix(big.y, small.y, shift),
    s: mix(big.s, small.s, shift),
  };
  // The tree's own middle, in the logo's units.
  const toX = (x: number) => tree.x + (x - 75.5) * tree.s;
  const toY = (y: number) => tree.y + (y - 82) * tree.s;

  const { chart, lines } = tall ? TALL : WIDE;
  const dayX = (day: number) => dayOn(chart, day);
  const doneY = (done: number) => doneOn(chart, done);
  const chartIn = ramp(t, 5.1, 5.8, out);
  const verdict = ramp(t, 8.7, 9.5, out);
  const played = RUN_LIST.filter(
    (_, i) => t >= startOf(i) + RUN_TAKES * 0.5
  ).length;
  const foot = { x: toX(75.5), y: toY(147) };

  return (
    <div className="qf-layer" style={{ opacity: 1 - leave }}>
      <svg className="qf-layer" viewBox={`0 0 ${width} ${height}`}>
        {/* The trunk runs on into the time axis: what was planned is what gets played through. */}
        <path
          className="qf-axis"
          d={`M${foot.x} ${foot.y} V${chart.y} H${chart.x + chart.w}`}
          pathLength={1}
          strokeDasharray={1}
          strokeDashoffset={1 - chartIn}
          opacity={chartIn > 0 ? 1 : 0}
        />
        <g opacity={chartIn}>
          {[0, 40, 80, 120, 160, 200].map((day) => (
            <g key={day}>
              <path
                className="qf-axis-tick"
                d={`M${dayX(day)} ${chart.y} v14`}
              />
              <text
                className="qf-axis-text"
                x={dayX(day)}
                y={chart.y + 46}
                textAnchor="middle"
              >
                {day === 0 ? "Start" : `Day ${day}`}
              </text>
            </g>
          ))}
          <path
            className="qf-done-line"
            d={`M${chart.x} ${doneY(1)} H${chart.x + chart.w}`}
          />
          <text
            className="qf-axis-text"
            x={chart.x + (tall ? 24 : 0)}
            y={doneY(1) - 16}
          >
            Finished
          </text>
        </g>
        {RUN_LIST.map((run, i) => {
          const begin = startOf(i);
          const share = ramp(t, begin, begin + RUN_TAKES, out);
          if (share <= 0) return null;
          const hue = hueAt((run.finish - 100) / 72);
          const settled = ramp(t, begin + RUN_TAKES, begin + RUN_TAKES + 1.2);
          const drop = ramp(
            t,
            begin + RUN_TAKES - 0.05,
            begin + RUN_TAKES + 0.22,
            settle
          );
          return (
            <g key={i}>
              <path
                className="qf-run"
                d={lines[i]}
                pathLength={1}
                strokeDasharray={1}
                strokeDashoffset={1 - share}
                stroke={hue}
                opacity={mix(0.95, mix(0.3, 0.13, verdict), settled)}
              />
              <rect
                x={dayX(run.bin) - (chart.w / DAYS) * (COLUMN / 2) + 1.5}
                y={
                  doneY(1) -
                  6 -
                  (STACKED[i] ?? 0) * (chart.block + 1.6) -
                  chart.block -
                  (1 - drop) * 26
                }
                width={(chart.w / DAYS) * COLUMN - 3}
                height={chart.block}
                rx={2}
                fill={hue}
                opacity={drop > 0 ? Math.min(1, drop * 1.4) : 0}
              />
            </g>
          );
        })}
        <g opacity={verdict}>
          <path
            className="qf-verdict"
            d={`M${dayX(FINISH_DAY)} ${chart.y} V${mix(chart.y, doneY(1) - (tall ? 214 : 178), verdict)}`}
          />
          <circle
            className="qf-verdict-knot"
            cx={dayX(FINISH_DAY)}
            cy={chart.y}
            r={11}
          />
        </g>
        <g
          style={{
            transform: `translate(${tree.x - 75.5 * tree.s}px, ${tree.y - 82 * tree.s}px) scale(${tree.s})`,
          }}
        >
          <path
            className="qf-branch qf-trunk"
            d={Q_TRUNK}
            pathLength={1}
            strokeDasharray={1}
            strokeDashoffset={1 - ramp(t, -1.4, -0.3, inOut)}
            opacity={t > -1.4 ? 1 : 0}
          />
          {Q_TREE.map((node, i) => {
            const at = growsAt(i);
            const grown = ramp(t, at, at + 0.65, inOut);
            const open = ramp(t, at + 0.5, at + 0.95, settle);
            // While runs are played, light travels down each branch in turn.
            const pulse = t > 5.4 ? ((t - 5.4) * 1.15 + i * 0.217) % 1 : -1;
            return (
              <g key={node.id} style={hueVar(node.hue)}>
                <path
                  className="qf-branch"
                  d={node.path}
                  pathLength={1}
                  strokeDasharray={1}
                  strokeDashoffset={1 - grown}
                />
                {pulse >= 0 && t < 9.1 ? (
                  <path
                    className="qf-branch-pulse"
                    d={node.path}
                    pathLength={1}
                    strokeDasharray="0.22 2"
                    strokeDashoffset={-(1 - pulse) * 1.22 + 0.22}
                  />
                ) : null}
                <circle
                  className="qf-tree-node"
                  cx={node.x}
                  cy={node.y}
                  r={node.r - 1.2}
                  style={{ transform: `scale(${open})` }}
                />
              </g>
            );
          })}
        </g>
      </svg>
      {LEAVES.map((leaf, i) => {
        const index = Q_TREE.findIndex((node) => node.id === leaf.node);
        const node = Q_TREE[index];
        if (!node) return null;
        const at = growsAt(index) + 0.55;
        const share = ramp(t, at, at + 0.4, out) * (1 - ramp(t, 4.35, 4.65));
        const gap = (node.r + 3.4) * tree.s;
        const x =
          toX(node.x) +
          (leaf.side === "left" ? -gap : leaf.side === "right" ? gap : 0);
        const y = toY(node.y) - (leaf.side === "top" ? gap : 0);
        return (
          <div
            key={leaf.node}
            className={`qf-part qf-part-${leaf.side} ${tall ? "qf-part-tall" : ""}`}
            style={{
              left: x,
              top: y,
              opacity: share,
              color: `color-mix(in oklab, ${hueAt(node.hue)} 55%, var(--ql-ink))`,
            }}
          >
            {PHASES[i]?.name}
          </div>
        );
      })}
      <div
        className="qf-abs qf-runs"
        style={{
          left: chart.x + (tall ? 24 : 6),
          top: doneY(1) - (tall ? 136 : 200),
          opacity: ramp(t, 5.3, 5.8),
        }}
      >
        <b>{played}</b> {played === 1 ? "run-through" : "run-throughs"}
      </div>
      <div
        className="qf-abs qf-likely"
        style={{
          left: dayX(FINISH_DAY) + 26,
          top: doneY(1) - (tall ? 224 : 206),
          opacity: verdict,
          transform: `translateX(${(1 - verdict) * -20}px)`,
        }}
      >
        <b>Day {FINISH_DAY}</b> most likely
      </div>
    </div>
  );
}
