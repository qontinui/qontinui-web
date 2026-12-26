import {
  Pointer,
  Sheet,
  Tick,
  along,
  during,
  inOut,
  into,
  mix,
  out,
  press,
  ramp,
  settle,
  type Stage,
} from "../kit";
import {
  COMPANY,
  COST_RANGE,
  FINISH_DAY,
  PRODUCT,
  TOTAL_COST,
  money,
} from "../project";
import { Timeline } from "../timeline";

/** Chapter 4: the first report, and the card that starts the work. */

/** The page the customer reads, in both cuts; the next day's page stands in the same place. */
export const pageBox = (tall: boolean) =>
  tall
    ? { x: 40, y: 160, w: 1000, h: 926 }
    : { x: 190, y: 146, w: 1540, h: 706 };

/** How the page lies down on the blueprint and stands up again: the angles of the build's drawing. */
export const LIE = { x: 58, z: -42 } as const;
export function lying(share: number, stage: Stage): string {
  const box = pageBox(stage.tall);
  const base = stage.tall
    ? { x: 452, y: 610, s: 0.47 }
    : { x: 1010, y: 655, s: 0.42 };
  const dx = (base.x - (box.x + box.w / 2)) * share;
  const dy = (base.y - (box.y + box.h / 2)) * share;
  return `translate(${dx}px, ${dy}px) rotateX(${LIE.x * share}deg) rotateZ(${LIE.z * share}deg) scale(${mix(1, base.s, share)})`;
}

const CLICK = 9.0;
const CARD_IN = 9.2;
const PAID = 11.0;

function Figure({
  label,
  value,
  note,
  tall,
  shown,
}: {
  label: string;
  value: string;
  note: string;
  tall: boolean;
  shown: number;
}) {
  return (
    <div
      className={tall ? "qf-figure qf-figure-tall" : "qf-figure"}
      style={{ opacity: shown, transform: `translateY(${(1 - shown) * 24}px)` }}
    >
      <span>{label}</span>
      <b>{value}</b>
      <small>{note}</small>
    </div>
  );
}

function Card({ t, tall }: { t: number; tall: boolean }) {
  const enter = ramp(t, CARD_IN, CARD_IN + 0.75, settle);
  const digits = ramp(t, CARD_IN + 0.55, CARD_IN + 1.35, (x) => x);
  const shown = Math.floor(digits * 16);
  const groups = [0, 1, 2, 3].map((g) =>
    [0, 1, 2, 3]
      .map((d) => (g * 4 + d < shown ? (g === 3 ? "1187"[d] : "•") : " "))
      .join("")
  );
  const at = tall ? { x: 215, y: 330 } : { x: 965, y: 300 };
  return (
    <div
      className="qf-pay"
      style={{
        left: at.x,
        top: at.y,
        opacity: ramp(t, CARD_IN, CARD_IN + 0.2) * (1 - ramp(t, 11.6, 12)),
        transform: `perspective(1800px) translateY(${(1 - enter) * 320}px) rotateX(${(1 - enter) * 50}deg) rotateZ(${mix(-14, -4, enter)}deg)`,
      }}
    >
      <span className="qf-pay-chip" />
      <span className="qf-pay-number">
        {groups.map((group, i) => (
          <span key={i}>{group}</span>
        ))}
      </span>
      <span className="qf-pay-name">{COMPANY}</span>
    </div>
  );
}

export function Report({ t, stage }: { t: number; stage: Stage }) {
  const { tall } = stage;
  const box = pageBox(tall);
  const enter = ramp(t, 0, 0.95, settle);
  const lie = ramp(t, 11.75, 13, inOut);
  const grow = (i: number) => ramp(t, 0.9 + i * 0.22, 1.7 + i * 0.22, out);
  const foot = ramp(t, 4.4, 5, out);
  const paid = ramp(t, PAID, PAID + 0.35, out);
  const button = tall ? { x: 540, y: 1004 } : { x: 1520, y: 792 };
  const hand = along(t, [
    [7.6, stage.width * 0.6, stage.height * 1.03],
    [CLICK - 0.35, button.x + 40, button.y + 14],
    [CLICK + 0.7, button.x + 40, button.y + 14],
    [CLICK + 1.5, button.x + 130, button.y + 120],
  ]);
  const down = press(t, CLICK);
  const figures = (
    <>
      <Figure
        tall={tall}
        shown={ramp(t, 2.0, 2.5, out)}
        label="Expected finish"
        value={`Day ${FINISH_DAY}`}
        note="in 4 to 5 months"
      />
      <Figure
        tall={tall}
        shown={ramp(t, 2.6, 3.1, out)}
        label="Expected total cost"
        value={money(TOTAL_COST)}
        note={`between ${money(COST_RANGE[0])} and ${money(COST_RANGE[1])}`}
      />
    </>
  );
  return (
    <div className="qf-layer">
      <Sheet
        className={tall ? "qf-page qf-page-tall" : "qf-page"}
        style={{
          left: box.x,
          top: box.y,
          width: box.w,
          height: box.h,
          opacity: ramp(t, 0, 0.25) * (1 - ramp(t, 12.95, 13.65)),
          transform:
            lie > 0 ? lying(lie, stage) : `translateY(${(1 - enter) * 900}px)`,
        }}
      >
        <div className="qf-page-head">
          <b>{PRODUCT}</b>
          <span>First report</span>
        </div>
        <div className="qf-page-body">
          {tall ? <div className="qf-figures">{figures}</div> : null}
          <div className="qf-page-plan">
            <Timeline
              width={tall ? 908 : 950}
              row={tall ? 59 : 65}
              label={tall ? 372 : 326}
              font={tall ? 34 : 29}
              grow={grow}
              finishShare={ramp(t, 2.6, 3.2)}
              showRange
            />
          </div>
          {tall ? null : <div className="qf-figures">{figures}</div>}
        </div>
        <div
          className="qf-page-foot"
          style={{
            opacity: foot,
            transform: `translateY(${(1 - foot) * 18}px)`,
          }}
        >
          <span className="qf-soft" style={{ opacity: 1 - paid }}>
            Nothing has been built or charged yet.
          </span>
          <span className="qf-paid" style={{ opacity: paid }}>
            <Tick size={tall ? 48 : 40} share={paid} hue={0.3} />
            Credit card added. Work starts now.
          </span>
          <span
            className="qf-btn"
            style={{
              transform: `scale(${1 - down * 0.06})`,
              opacity: 1 - ramp(t, PAID - 0.2, PAID),
              background: down > 0 ? "var(--ql-blue-deep)" : undefined,
            }}
          >
            Add a credit card to start
          </span>
        </div>
      </Sheet>
      {t > CARD_IN && t < 12.1 ? <Card t={t} tall={tall} /> : null}
      <Pointer
        x={hand.x}
        y={hand.y}
        down={down}
        opacity={
          during(t, 7.6, 8, CLICK + 0.8, CLICK + 1.4) *
          (1 - ramp(t, 10, 10.4, into))
        }
      />
    </div>
  );
}
