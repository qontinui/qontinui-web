import { hueAt } from "../../q-mark";
import { NIGHT_AT, hourAtNight } from "../days";
import {
  chance,
  during,
  hueVar,
  inOut,
  linear,
  mix,
  out,
  ramp,
  settle,
  type Stage,
} from "../kit";
import { COMPANY, NIGHT } from "../project";
import { LIE } from "./report";

/**
 * Chapter 5: the page has lain down and become the ground. Four repositories stand on it, inside the
 * company's own tenant, and are built block by block while the clock runs through the night. Three
 * blocks turn out wrong, and are put right.
 */

const COS_X = Math.cos((LIE.x * Math.PI) / 180);
const SIN_X = Math.sin((LIE.x * Math.PI) / 180);
const COS_Z = Math.cos((LIE.z * Math.PI) / 180);
const SIN_Z = Math.sin((LIE.z * Math.PI) / 180);
/** The same projection as the page's own CSS transform, so one can take over from the other. */
const iso = (x: number, y: number, z: number): readonly [number, number] => [
  x * COS_Z - y * SIN_Z,
  (x * SIN_Z + y * COS_Z) * COS_X - z * SIN_X,
];
const poly = (points: ReadonlyArray<readonly [number, number]>) =>
  points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");

/** The three faces of a block that can be seen from here: top, left side, right side. */
function faces(
  x: number,
  y: number,
  z: number,
  w: number,
  d: number,
  h: number
) {
  const top = [
    iso(x, y, z + h),
    iso(x + w, y, z + h),
    iso(x + w, y + d, z + h),
    iso(x, y + d, z + h),
  ];
  const left = [
    iso(x, y, z + h),
    iso(x, y + d, z + h),
    iso(x, y + d, z),
    iso(x, y, z),
  ];
  const right = [
    iso(x, y + d, z + h),
    iso(x + w, y + d, z + h),
    iso(x + w, y + d, z),
    iso(x, y + d, z),
  ];
  return { top: poly(top), left: poly(left), right: poly(right) };
}

const REPOS = [
  { name: "Documents", hue: 0.04 },
  { name: "Search", hue: 0.34 },
  { name: "Access", hue: 0.66 },
  { name: "App", hue: 0.96 },
] as const;
const SLAB = { w: 560, d: 392, h: 16 };
const COLS = 4;
const ROWS = 3;
const PIECES = 46;
/** The blocks the review stops at, and the seconds between which each stays wrong. */
const TROUBLE = [5, 13, 14];
const WRONG = [6.7, 7.75] as const;

interface Block {
  slab: number;
  col: number;
  row: number;
  height: number;
  at: number;
  order: number;
}
/** The 46 pieces of work, in the order they are finished: the lower repositories run ahead. */
const BLOCKS: readonly Block[] = Array.from({ length: 48 }, (_, i) => ({
  slab: Math.floor(i / 12),
  col: (i % 12) % COLS,
  row: Math.floor((i % 12) / COLS),
  height: 12 + Math.round(chance(i + 7) * 40),
  rank: Math.floor(i / 12) * 0.16 + chance(i + 77),
}))
  .sort((a, b) => a.rank - b.rank)
  .slice(0, PIECES)
  .map((block, order) => ({
    ...block,
    order,
    at: 3.5 + (order / PIECES) * 5.7,
  }));
/** Drawn back to front, so nearer blocks cover farther ones. */
const DRAWN = [...BLOCKS].sort(
  (a, b) => a.slab - b.slab || a.row - a.col - (b.row - b.col)
);

export function Build({ t, stage }: { t: number; stage: Stage }) {
  const { tall, width, height } = stage;
  const centre = tall
    ? { x: 432, y: 634, s: 0.9 }
    : { x: 1010, y: 655, s: 0.975 };
  const gather = ramp(t, 10.1, 11.3, inOut);
  const gone = ramp(t, 11.8, 12.35, inOut);
  const lift = (slab: number) => {
    const rise = ramp(t, 0.3 + slab * 0.24, 1.6 + slab * 0.24, out);
    return mix(rise * (slab * (tall ? 114 : 126) + 34), slab * 30, gather);
  };
  const finished = BLOCKS.filter((block) => t >= block.at + 0.3).length;
  const ground = { w: 690, d: 520 };
  const groundIn = ramp(t, -0.3, 0.5, out);
  const label = ramp(t, 1.0, 1.7, out) * (1 - ramp(t, 9.8, 10.3));
  return (
    <div className="qf-layer">
      <svg className="qf-layer" viewBox={`0 0 ${width} ${height}`}>
        <g
          transform={`translate(${centre.x} ${centre.y}) scale(${centre.s})`}
          opacity={1 - gone}
        >
          {/* The tenant: a place of its own, around everything that is built. */}
          <g opacity={groundIn}>
            <polygon
              className="qb-ground"
              points={poly([
                iso(-ground.w / 2, -ground.d / 2, 0),
                iso(ground.w / 2, -ground.d / 2, 0),
                iso(ground.w / 2, ground.d / 2, 0),
                iso(-ground.w / 2, ground.d / 2, 0),
              ])}
            />
          </g>
          {REPOS.map((repo, s) => {
            const z = lift(s);
            const drawn = ramp(t, 0.3 + s * 0.24, 1.4 + s * 0.24, inOut);
            const solid = ramp(t, 2.0 + s * 0.12, 3.2 + s * 0.12, inOut);
            const slab = faces(
              -SLAB.w / 2,
              -SLAB.d / 2,
              z,
              SLAB.w,
              SLAB.d,
              SLAB.h
            );
            const cell = { w: (SLAB.w - 40) / COLS, d: (SLAB.d - 40) / ROWS };
            return (
              <g key={repo.name} style={hueVar(repo.hue)}>
                <g className="qb-slab" opacity={drawn}>
                  {[slab.left, slab.right, slab.top].map((points, i) => (
                    <polygon
                      key={i}
                      points={points}
                      pathLength={1}
                      strokeDasharray={1}
                      strokeDashoffset={1 - drawn}
                      style={{ fillOpacity: solid * [0.9, 0.9, 0.86][i]! }}
                      data-face={i}
                    />
                  ))}
                </g>
                {DRAWN.filter((block) => block.slab === s).map((block) => {
                  const x = -SLAB.w / 2 + 20 + block.col * cell.w + 9;
                  const y = -SLAB.d / 2 + 20 + block.row * cell.d + 9;
                  const w = cell.w - 18;
                  const d = cell.d - 18;
                  const grown = ramp(t, block.at, block.at + 0.5, settle);
                  const plan = ramp(
                    t,
                    2.2 + block.order * 0.012,
                    2.7 + block.order * 0.012
                  );
                  const wrong = TROUBLE.includes(block.order)
                    ? during(
                        t,
                        WRONG[0],
                        WRONG[0] + 0.25,
                        WRONG[1],
                        WRONG[1] + 0.35
                      )
                    : 0;
                  const fixed = TROUBLE.includes(block.order)
                    ? during(t, WRONG[1] + 0.1, WRONG[1] + 0.5, 9.5, 10)
                    : 0;
                  const beam = during(
                    t,
                    block.at - 0.28,
                    block.at - 0.02,
                    block.at + 0.16,
                    block.at + 0.5
                  );
                  const at = z + SLAB.h;
                  const foot = iso(x + w / 2, y + d / 2, at);
                  const head = foot[1] - block.height * SIN_X;
                  const shape = faces(
                    x,
                    y,
                    at,
                    w,
                    d,
                    Math.max(0.01, block.height * grown)
                  );
                  return (
                    <g key={block.order}>
                      <polygon
                        className="qb-plan"
                        points={poly([
                          iso(x, y, at),
                          iso(x + w, y, at),
                          iso(x + w, y + d, at),
                          iso(x, y + d, at),
                        ])}
                        opacity={plan * (1 - Math.min(1, grown))}
                      />
                      {grown > 0 ? (
                        <g
                          className="qb-block"
                          style={
                            wrong > 0
                              ? ({
                                  "--c": `color-mix(in oklab, var(--ql-amber) ${wrong * 100}%, ${hueAt(repo.hue)})`,
                                } as React.CSSProperties)
                              : undefined
                          }
                        >
                          <polygon points={shape.left} data-face={0} />
                          <polygon points={shape.right} data-face={1} />
                          <polygon points={shape.top} data-face={2} />
                        </g>
                      ) : null}
                      {wrong > 0 ? (
                        <path
                          className="qb-mark"
                          d={`M${foot[0]} ${head - 15} V${head - 1} M${foot[0]} ${head + 10} V${head + 10.5}`}
                          opacity={wrong}
                        />
                      ) : null}
                      {fixed > 0 ? (
                        <path
                          className="qb-mark"
                          d={`M${foot[0] - 15} ${head - 2} L${foot[0] - 4} ${head + 9} L${foot[0] + 16} ${head - 12}`}
                          opacity={fixed}
                        />
                      ) : null}
                      {beam > 0 ? (
                        <path
                          className="qb-beam"
                          d={`M${foot[0]} ${foot[1]} V${foot[1] - 88 * beam}`}
                          opacity={beam}
                        />
                      ) : null}
                    </g>
                  );
                })}
              </g>
            );
          })}
        </g>
      </svg>
      {REPOS.map((repo, s) => {
        const corner = iso(SLAB.w / 2, SLAB.d / 2, lift(s) + SLAB.h / 2);
        const share =
          ramp(t, 1.2 + s * 0.24, 1.8 + s * 0.24, out) *
          (1 - ramp(t, 9.8, 10.3));
        return (
          <div
            key={repo.name}
            className={tall ? "qb-label qb-label-tall" : "qb-label"}
            style={hueVar(repo.hue, {
              left: centre.x + corner[0] * centre.s + (tall ? 18 : 30),
              top: centre.y + corner[1] * centre.s,
              opacity: share,
              transform: `translateX(${(1 - share) * -24}px)`,
            })}
          >
            {repo.name}
          </div>
        );
      })}
      <div
        className={tall ? "qb-names qb-names-tall" : "qb-names"}
        style={{ opacity: label }}
      >
        <p className="qb-kept">
          {REPOS.length} code repositories{" "}
          <small>where the software is kept</small>
        </p>
        <p className="qb-tenant">
          {COMPANY}&apos;s own Qontinui tenant{" "}
          <small>a space for this project alone</small>
        </p>
      </div>
      <div
        className={tall ? "qb-log qb-log-tall" : "qb-log"}
        style={{ opacity: ramp(t, 1.5, 2) * (1 - ramp(t, 10.4, 11)) }}
      >
        <b>{hourAtNight(t)}</b>
        <span className="qb-count">
          {finished} of tonight&apos;s {PIECES} pieces done
        </span>
        <div className="qb-lines">
          {NIGHT.map((entry, i) => {
            const at = NIGHT_AT[i];
            if (at === undefined || t < at) return null;
            const newer = NIGHT_AT.filter(
              (when, k) => k > i && t >= when
            ).reduce((sum, when) => sum + ramp(t, when, when + 0.35, out), 0);
            const step = 54;
            const keep = tall ? 1.05 : 4.4;
            return (
              <p
                key={entry.time}
                style={{
                  transform: `translateY(${newer * step + (1 - ramp(t, at, at + 0.35, out)) * -20}px)`,
                  opacity:
                    ramp(t, at, at + 0.3, linear) *
                    mix(1, 0.58, Math.min(1, newer)) *
                    (1 - ramp(newer, keep, keep + 1)),
                }}
              >
                {entry.what}
              </p>
            );
          })}
        </div>
      </div>
    </div>
  );
}
