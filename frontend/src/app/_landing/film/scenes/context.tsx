import { QLens, Q_RING, Q_VIEWBOX, hueAt } from "../../q-mark";
import { chapterById } from "../chapters";
import {
  Pointer,
  along,
  chance,
  clockPlace,
  during,
  hueVar,
  inOut,
  into,
  mix,
  out,
  press,
  ramp,
  settle,
  type Stage,
} from "../kit";
import { FILES, PEOPLE, type FileKind } from "../project";
import { Plan } from "./plan";

/**
 * Chapter 2: five documents land and are sent off. The Q leaves its place in the clock and reads them;
 * under the glass is what it takes from each.
 */

const SEND = 4.2;
/** The next chapter's tree begins to grow inside the glass while it opens. */
const ENDS = chapterById("context").seconds;

const CARD = { w: 322, h: 412 };
/** The twin's side of a card stands a little larger under the glass. */
const MAGNIFY = 1.13;

function Preview({ kind }: { kind: FileKind }) {
  switch (kind) {
    case "people":
      return (
        <g>
          {PEOPLE.map((name, row) => (
            <g key={name} transform={`translate(0 ${row * 44})`}>
              <circle
                className="f-dot"
                cx={11}
                cy={12}
                r={10}
                style={hueVar(chance(row + 3))}
              />
              <text className="f-text" x={30} y={20}>
                {name}
              </text>
              {[0, 1, 2].map((c) => (
                <rect
                  key={c}
                  className={chance(row * 7 + c) > 0.42 ? "f-on" : "f-off"}
                  x={178 + c * 25}
                  y={3}
                  width={18}
                  height={18}
                  rx={4}
                />
              ))}
            </g>
          ))}
        </g>
      );
    case "projects":
      return (
        <g>
          {[88, 64, 104, 76, 96, 58, 82, 70].map((w, row) => (
            <g key={row} transform={`translate(0 ${row * 27})`}>
              <rect
                className="f-on"
                x={0}
                y={4}
                width={13}
                height={13}
                rx={3}
              />
              <rect
                className="f-bar"
                x={24}
                y={5}
                width={w}
                height={11}
                rx={3}
              />
              <rect
                className="f-off"
                x={152}
                y={5}
                width={40 + chance(row) * 52}
                height={11}
                rx={3}
              />
            </g>
          ))}
        </g>
      );
    case "style":
      return (
        <g>
          <text className="f-big" x={-4} y={98}>
            Aa
          </text>
          {[0, 1, 2, 3].map((i) => (
            <circle
              key={i}
              className="f-dot"
              cx={22 + i * 52}
              cy={144}
              r={20}
              style={hueVar(i / 3)}
            />
          ))}
          <rect className="f-bar" x={0} y={184} width={210} height={9} rx={3} />
          <rect className="f-off" x={0} y={202} width={160} height={9} rx={3} />
        </g>
      );
    case "slides":
      return (
        <g>
          {[0, 1, 2].map((i) => (
            <g key={i} transform={`translate(${i * 14} ${i * 58})`}>
              <rect
                className="f-sheet"
                x={0}
                y={0}
                width={206}
                height={104}
                rx={8}
              />
              <rect
                className="f-bar"
                x={16}
                y={16}
                width={96}
                height={10}
                rx={3}
              />
              <rect
                className="f-on"
                x={16}
                y={40}
                width={70}
                height={46}
                rx={4}
              />
              <rect
                className="f-off"
                x={100}
                y={42}
                width={86}
                height={8}
                rx={3}
              />
              <rect
                className="f-off"
                x={100}
                y={58}
                width={64}
                height={8}
                rx={3}
              />
            </g>
          ))}
        </g>
      );
    case "proposals":
      return (
        <g>
          {[0, 1, 2].map((i) => (
            <rect
              key={i}
              className="f-sheet"
              x={36 - i * 18}
              y={i * 12}
              width={190}
              height={188}
              rx={8}
            />
          ))}
          <rect
            className="f-bar"
            x={18}
            y={46}
            width={116}
            height={13}
            rx={3}
          />
          {[0, 1, 2, 3, 4, 5, 6].map((i) => (
            <rect
              key={i}
              className="f-off"
              x={18}
              y={76 + i * 18}
              width={96 + chance(i + 9) * 58}
              height={8}
              rx={3}
            />
          ))}
        </g>
      );
  }
}

/** The same card as the twin holds it: things and how they hang together. */
function Reading({ kind }: { kind: FileKind }) {
  switch (kind) {
    case "people":
    case "projects": {
      const left = kind === "people" ? 8 : 5;
      const right = kind === "people" ? 4 : 8;
      const at = (i: number, n: number) => 14 + (i * 200) / (n - 1);
      return (
        <g>
          {Array.from({ length: left }, (_, i) =>
            Array.from({ length: right }, (_, j) =>
              chance(i * 13 + j * 5) > 0.52 ? (
                <path
                  key={`${i}-${j}`}
                  className="r-line"
                  d={`M22 ${at(i, left)} L214 ${at(j, right)}`}
                />
              ) : null
            )
          )}
          {Array.from({ length: left }, (_, i) => (
            <circle key={i} className="r-node" cx={16} cy={at(i, left)} r={9} />
          ))}
          {Array.from({ length: right }, (_, j) => (
            <rect
              key={j}
              className="r-node"
              x={208}
              y={at(j, right) - 9}
              width={18}
              height={18}
              rx={4}
            />
          ))}
        </g>
      );
    }
    case "style":
      return (
        <g>
          <text className="r-big" x={-4} y={98}>
            Aa
          </text>
          <path
            className="r-line"
            d="M-10 98 H232 M-10 28 H232 M-10 48 H232 M64 10 V120 M136 10 V120"
          />
          {[0, 1, 2, 3].map((i) => (
            <circle
              key={i}
              className="r-node"
              cx={22 + i * 52}
              cy={144}
              r={20}
            />
          ))}
          <path className="r-line" d="M22 144 H178 M0 188 H210 M0 206 H160" />
        </g>
      );
    case "slides":
      return (
        <g>
          {[0, 1, 2].map((i) => (
            <g key={i} transform={`translate(${i * 14} ${i * 72})`}>
              <rect
                className="r-node"
                x={0}
                y={0}
                width={196}
                height={62}
                rx={6}
              />
              <path className="r-line" d="M0 18 H196 M78 18 V62 M78 40 H196" />
            </g>
          ))}
        </g>
      );
    case "proposals":
      return (
        <g>
          {Array.from({ length: 34 }, (_, i) => {
            const c = i % 4;
            const x = 40 + (c % 2) * 130 + (chance(i + 40) - 0.5) * 76;
            const y =
              48 + Math.floor(c / 2) * 110 + (chance(i + 90) - 0.5) * 72;
            return (
              <g key={i}>
                <path
                  className="r-line"
                  d={`M${40 + (c % 2) * 130} ${48 + Math.floor(c / 2) * 110} L${x} ${y}`}
                />
                <circle className="r-dot" cx={x} cy={y} r={4.5} />
              </g>
            );
          })}
        </g>
      );
  }
}

function place(i: number, tall: boolean): { x: number; y: number; r: number } {
  if (!tall)
    return {
      x: 960 + (i - 2) * 362,
      y: 482 + Math.abs(i - 2) * 14,
      r: (i - 2) * 1.7,
    };
  // On a phone the second row leaves its third place to the Send button.
  return i < 3
    ? { x: 540 + (i - 1) * 332, y: 392, r: (i - 1) * 1.8 }
    : { x: 208 + (i - 3) * 332, y: 842, r: (i - 3.5) * 2.4 };
}
const scaleOf = (tall: boolean) => (tall ? 0.9 : 1);

function Card({
  i,
  t,
  tall,
  twin,
}: {
  i: number;
  t: number;
  tall: boolean;
  twin?: boolean;
}) {
  const file = FILES[i];
  if (!file) return null;
  const at = place(i, tall);
  const land = ramp(t, 0.35 + i * 0.2, 1.35 + i * 0.2, settle);
  const gather = ramp(t, 9.6 + i * 0.06, 10.8 + i * 0.06, into);
  const centre = tall ? { x: 540, y: 600 } : { x: 960, y: 486 };
  const x = mix(at.x, centre.x, gather);
  const y = mix(at.y + (1 - land) * 760, centre.y, gather);
  const scale = scaleOf(tall) * (1 - gather * 0.9);
  return (
    <div
      className={`qf-card ${twin ? "qf-card-twin" : ""} ${tall ? "qf-card-tall" : ""}`}
      style={hueVar(file.hue, {
        width: CARD.w,
        height: CARD.h,
        opacity: land > 0 ? 1 - ramp(gather, 0.8, 1) : 0,
        transform: `translate(${x - CARD.w / 2}px, ${y - CARD.h / 2}px) perspective(1600px) rotateX(${(1 - land) * -38}deg) rotate(${mix(at.r + (1 - land) * (chance(i) * 40 - 20), 0, gather)}deg) scale(${scale})`,
      })}
    >
      <svg
        viewBox="-8 -4 252 236"
        width={CARD.w - 48}
        height={(CARD.w - 48) * (236 / 252)}
      >
        {twin ? <Reading kind={file.kind} /> : <Preview kind={file.kind} />}
      </svg>
      <span>{file.name}</span>
    </div>
  );
}

/** Where the glass is at `t`, and how large: it leaves the clock, reads the cards, comes to the middle, and opens. */
function glassAt(
  t: number,
  tall: boolean
): { x: number; y: number; r: number } {
  const clock = clockPlace(tall);
  const unit = clock.h / Q_VIEWBOX.height;
  const home = {
    x: clock.x + Q_RING.cx * unit,
    y: clock.y + Q_RING.cy * unit,
    r: GLASS * unit,
  };
  const rise = ramp(t, SEND + 0.2, SEND + 1.2, inOut);
  const back = ramp(t, 8.7, 9.8, inOut);
  const open = ramp(t, ENDS - 1.35, ENDS, into);
  if (!tall) {
    const x = mix(40, 1800, ramp(t, SEND + 0.7, 8.6, inOut));
    return {
      x: mix(mix(home.x, x, rise), 960, back),
      y: mix(home.y, 486, rise),
      r: mix(mix(home.r, 222, rise), 1500, open),
    };
  }
  const one = ramp(t, SEND + 0.7, 6.6, inOut);
  const drop = ramp(t, 6.6, 7.1, inOut);
  const two = ramp(t, 7.1, 8.5, inOut);
  const x =
    drop <= 0
      ? mix(40, 1130, one)
      : two <= 0
        ? mix(1130, -60, drop)
        : mix(-60, 800, two);
  const y = mix(392, 842, drop);
  return {
    x: mix(mix(home.x, x, rise), 540, back),
    y: mix(mix(home.y, y, rise), 600, back),
    r: mix(mix(home.r, 212, rise), 1400, open),
  };
}
/** The glass's radius inside the ring, in the logo's own units. */
const GLASS = Q_RING.r - Q_RING.stroke / 2;

export function Context({ t, stage }: { t: number; stage: Stage }) {
  const { tall } = stage;
  const glass = glassAt(t, tall);
  const units = glass.r / GLASS;
  const away = t > SEND + 0.15;
  const passed = (i: number) => {
    const at = place(i, tall);
    // The moment the glass's centre crosses this card, found by stepping the same path.
    let when = SEND + 1;
    while (when < 9) {
      const g = glassAt(when, tall);
      if (Math.abs(g.y - at.y) < 60 && g.x >= at.x + 60) break;
      when += 0.05;
    }
    return when;
  };
  const indexes = FILES.map((_, i) => i);
  const bar = tall ? { x: 872, y: 842 } : { x: 960, y: 806 };
  const sent = press(t, SEND);
  const button = tall
    ? { x: bar.x, y: bar.y + 40 }
    : { x: bar.x + 118, y: bar.y };
  const hand = along(t, [
    [2.4, stage.width * 0.74, stage.height * 1.03],
    [SEND - 0.25, button.x, button.y],
  ]);
  return (
    <div className="qf-layer">
      <div className="qf-layer">
        {indexes.map((i) => (
          <Card key={i} i={i} t={t} tall={tall} />
        ))}
      </div>
      <div
        className="qf-layer"
        style={{
          clipPath: `circle(${away ? glass.r * 1.04 : 0}px at ${glass.x}px ${glass.y}px)`,
        }}
      >
        <div
          className="qf-ground"
          style={{ opacity: 1 - ramp(t, ENDS - 0.4, ENDS) }}
        />
        <div
          className="qf-layer"
          style={{
            transformOrigin: `${glass.x}px ${glass.y}px`,
            transform: `scale(${MAGNIFY})`,
          }}
        >
          {indexes.map((i) => (
            <Card key={i} i={i} t={t} tall={tall} twin />
          ))}
        </div>
        {/* What it has read begins to grow while the glass opens; the next chapter carries on from here. */}
        {t > ENDS - 1.6 ? <Plan t={t - ENDS} stage={stage} /> : null}
      </div>
      {FILES.map((file, i) => {
        const at = place(i, tall);
        const share =
          ramp(t, passed(i), passed(i) + 0.5, out) * (1 - ramp(t, 9.5, 10));
        return (
          <div
            key={file.kind}
            className="qf-found"
            style={{
              left: at.x,
              top: at.y + (CARD.h / 2) * scaleOf(tall) + (tall ? 8 : 34),
              opacity: share,
              transform: `translate(-50%, ${(1 - share) * 16}px)`,
              fontSize: tall ? 33 : 32,
              color: `color-mix(in oklab, ${hueAt(file.hue)} 62%, var(--ql-ink))`,
            }}
          >
            {file.found}
          </div>
        );
      })}
      <div
        className="qf-abs qf-glass"
        style={{
          width: Q_VIEWBOX.width * units,
          height: Q_VIEWBOX.height * units,
          transform: `translate(${glass.x - Q_RING.cx * units}px, ${glass.y - Q_RING.cy * units}px)`,
          opacity: away ? 1 - ramp(t, ENDS - 0.2, ENDS) : 0,
        }}
      >
        <QLens id="qf-lens" />
      </div>
      <div
        className={tall ? "qf-send qf-send-tall" : "qf-send"}
        style={{
          left: bar.x,
          top: bar.y,
          opacity: during(t, 1.8, 2.3, SEND + 0.25, SEND + 0.6),
        }}
      >
        {FILES.length} files added
        <span
          className="qf-btn"
          style={{
            transform: `scale(${1 - sent * 0.06})`,
            background: sent > 0 ? "var(--ql-blue-deep)" : undefined,
          }}
        >
          Send
        </span>
      </div>
      <Pointer
        x={hand.x}
        y={hand.y}
        down={sent}
        opacity={during(t, 2.4, 2.8, SEND + 0.25, SEND + 0.6)}
      />
    </div>
  );
}
