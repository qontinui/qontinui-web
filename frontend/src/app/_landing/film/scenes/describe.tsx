import { hueAt } from "../../q-mark";
import {
  Caret,
  Pointer,
  Sheet,
  along,
  hueVar,
  inOut,
  into,
  mix,
  out,
  press,
  ramp,
  settle,
  typedCount,
  type Stage,
} from "../kit";
import { PROMPT, UNDERSTOOD } from "../project";

/** Chapter 1: someone types what they want, and Qontinui marks what it understands. */

const TYPE_FROM = 0.9;
const TYPE_SECONDS = 6.2;

/** When each phrase stands complete, found once by asking the typist. */
const MARKS = UNDERSTOOD.map((item) => {
  const start = PROMPT.indexOf(item.phrase);
  const end = start + item.phrase.length;
  let at = 0;
  while (at < TYPE_SECONDS && typedCount(PROMPT, at, TYPE_SECONDS) < end)
    at += 1 / 60;
  return { ...item, start, end, at: TYPE_FROM + at + 0.05 };
});

function Typed({ t }: { t: number }) {
  const count = typedCount(PROMPT, t - TYPE_FROM, TYPE_SECONDS);
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  for (const mark of MARKS) {
    if (cursor >= count) break;
    parts.push(PROMPT.slice(cursor, Math.min(mark.start, count)));
    if (count > mark.start) {
      const share = ramp(t, mark.at, mark.at + 0.45, out);
      parts.push(
        <span
          key={mark.phrase}
          className="qf-understood"
          style={hueVar(mark.hue, { backgroundSize: `${share * 100}% 0.13em` })}
        >
          {PROMPT.slice(mark.start, Math.min(mark.end, count))}
        </span>
      );
    }
    cursor = mark.end;
  }
  if (count > cursor) parts.push(PROMPT.slice(cursor, count));
  return (
    <>
      {parts}
      <Caret now={t} on={t < 8.9} />
    </>
  );
}

/** Where each note hangs: its node, and the thread that leads there from the sheet. */
const WIDE_NOTES = [
  { x: 172, y: 356, d: "M340 440 H256 L172 356", above: true },
  { x: 172, y: 628, d: "M340 544 H256 L172 628" },
  { x: 1748, y: 290, d: "M1580 374 H1664 L1748 290", above: true },
  { x: 1748, y: 484, d: "M1580 484 H1748" },
  { x: 1748, y: 678, d: "M1580 594 H1664 L1748 678" },
];
const TALL_NOTES: typeof WIDE_NOTES = [
  { x: 96, y: 896, d: "M150 830 L96 896" },
  { x: 560, y: 896, d: "M520 830 L560 896" },
  { x: 96, y: 966, d: "M64 830 V930 L96 966" },
  { x: 560, y: 966, d: "M500 830 V906 L560 966" },
  { x: 96, y: 1036, d: "M44 830 V980 L96 1036" },
];

export function Describe({ t, stage }: { t: number; stage: Stage }) {
  const { tall } = stage;
  const enter = ramp(t, 0, 0.8, out);
  const leave = ramp(t, 10.3, 11.5, inOut);
  const notes = tall ? TALL_NOTES : WIDE_NOTES;
  const box = tall
    ? { x: 40, y: 168, w: 1000, h: 664 }
    : { x: 340, y: 176, w: 1240, h: 616 };
  const target = tall
    ? { x: 540, y: 150, s: 0.3 }
    : { x: 960, y: 128, s: 0.24 };
  const s = mix(0.94 + enter * 0.06, target.s, leave);
  const button = tall ? { x: 210, y: 740 } : { x: 505, y: 716 };
  const hand = along(t, [
    [7.3, stage.width * 0.78, stage.height * 1.02],
    [8.9, button.x, button.y],
  ]);
  const click = press(t, 9.5);
  return (
    <div className="qf-layer">
      <svg
        className="qf-layer"
        viewBox={`0 0 ${stage.width} ${stage.height}`}
        style={{ opacity: 1 - ramp(t, 9.9, 10.5) }}
      >
        {notes.map((note, i) => {
          const mark = MARKS[i];
          if (!mark) return null;
          const share = ramp(t, mark.at + 0.12, mark.at + 0.72, out);
          return (
            <g key={mark.phrase} style={hueVar(mark.hue)}>
              <path
                className="qf-thread"
                d={note.d}
                pathLength={1}
                strokeDasharray={1}
                strokeDashoffset={1 - share}
                opacity={share > 0 ? 1 : 0}
              />
              <circle
                className="qf-knot"
                cx={note.x}
                cy={note.y}
                r={tall ? 14 : 16}
                style={{
                  transform: `scale(${ramp(t, mark.at + 0.5, mark.at + 0.95, settle)})`,
                }}
              />
            </g>
          );
        })}
      </svg>
      {notes.map((note, i) => {
        const mark = MARKS[i];
        if (!mark) return null;
        const share =
          ramp(t, mark.at + 0.6, mark.at + 1, out) * (1 - ramp(t, 9.9, 10.4));
        return (
          <div
            key={mark.phrase}
            className={
              tall
                ? "qf-note qf-note-tall"
                : note.above
                  ? "qf-note qf-note-above"
                  : "qf-note"
            }
            style={{
              left: note.x,
              top: note.y,
              opacity: share,
              color: `color-mix(in oklab, ${hueAt(mark.hue)} 62%, var(--ql-ink))`,
            }}
          >
            {mark.note}
          </div>
        );
      })}
      <Sheet
        style={{
          left: box.x,
          top: box.y,
          width: box.w,
          height: box.h,
          opacity: enter * (1 - ramp(t, 11.2, 11.6)),
          transformOrigin: "50% 0",
          transform: `translate(${mix(0, target.x - (box.x + box.w / 2), leave)}px, ${mix((1 - enter) * 60, target.y - box.y, leave)}px) scale(${s})`,
        }}
      >
        <div className={tall ? "qf-prompt qf-prompt-tall" : "qf-prompt"}>
          <span className="qf-prompt-label">What do you want to build?</span>
          <p>
            <Typed t={t} />
          </p>
          <div className="qf-prompt-foot">
            <span
              className="qf-btn qf-btn-plain"
              style={{
                transform: `scale(${1 - click * 0.05})`,
                borderColor: click > 0 ? "var(--ql-blue)" : undefined,
              }}
            >
              <svg viewBox="0 0 24 24" width={30} height={30}>
                <path d="M12 5 V19 M5 12 H19" />
              </svg>
              Add files
            </span>
            <span
              className="qf-btn"
              style={{
                opacity: mix(0.35, 1, ramp(t, TYPE_FROM + TYPE_SECONDS, 7.6)),
              }}
            >
              Send
            </span>
          </div>
        </div>
      </Sheet>
      <Pointer
        x={hand.x}
        y={hand.y}
        down={click}
        opacity={ramp(t, 7.3, 7.7) * (1 - ramp(t, 9.9, 10.3, into))}
      />
    </div>
  );
}
