import { FLIPS, dayInMorning } from "../days";
import { AppWindow, appBox } from "../app-window";
import { FINISHED, type DeskState } from "../desk";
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
import { DAILY, PRODUCT, TOTAL_COST, costByDay, money } from "../project";
import { Timeline } from "../timeline";
import { lying, pageBox } from "./report";

/** Chapter 6: the customer's page the next morning, and then day after day. The last chapter begins on its day 14. */

const OPEN = 12.35;

/** How the product looked on a day: a door first, then one part after another. */
function deskOn(day: number): DeskState & { className?: string } {
  if (day < 2) return { signIn: true };
  if (day < 5) return { className: "desk-day-first" };
  if (day < 9)
    return {
      asked: true,
      answered: 400,
      sources: 1,
      className: "desk-day-chat",
    };
  if (day < 14)
    return { asked: true, answered: 400, sources: 1, slides: [1, 0, 0] };
  return FINISHED;
}

export function Morning({ t, stage }: { t: number; stage: Stage }) {
  const { tall } = stage;
  const box = pageBox(tall);
  const stand = ramp(t, -0.35, 0.95, inOut);
  const day = dayInMorning(t);
  const page =
    [...DAILY].reverse().find((entry) => day >= entry.day - 0.02) ?? DAILY[0];
  if (!page) return null;
  const turned = page.day === 1 ? 1.0 : 0;
  // Seconds since this day's list appeared: the first morning is read, the later ones flick past.
  const since = page.day === 1 ? t - turned : 9;
  const cost = costByDay(day);
  // Each new day's list slides in as the page turns.
  const turnedAt = FLIPS.find(([, to]) => to === page.day)?.[0] ?? 0;
  const turn =
    page.day === 1 ? 1 : ramp(t, turnedAt + 0.2, turnedAt + 0.55, out);
  const ready = ramp(t, 10.55, 11.1, settle);
  const zoom = ramp(t, OPEN + 0.12, 13.5, into);
  const app = appBox(tall);
  const shot = tall
    ? { x: box.x + 46, y: box.y + 154, w: 300 }
    : { x: box.x + 56, y: box.y + 402, w: 446 };
  const small = shot.w / app.w;
  const { className: deskClass, ...desk } = deskOn(day);
  const button = tall
    ? { x: 760, y: box.y + 74 }
    : { x: box.x + box.w - 230, y: box.y + 74 };
  const hand = along(t, [
    [11.25, stage.width * 0.62, stage.height * 1.02],
    [OPEN - 0.25, button.x, button.y + 8],
  ]);
  const down = press(t, OPEN);
  const list = (
    <div
      className="qm-done"
      style={{ opacity: turn, transform: `translateY(${(1 - turn) * 22}px)` }}
    >
      <h4>
        {page.day === 1 ? "Done since yesterday" : `Done on day ${page.day}`}
      </h4>
      {page.done.map((line, i) => {
        const share = ramp(since, 0.2 + i * 0.42, 0.65 + i * 0.42, out);
        return (
          <p
            key={line}
            style={{
              opacity: share,
              transform: `translateX(${(1 - share) * -18}px)`,
            }}
          >
            <Tick
              size={tall ? 42 : 36}
              share={ramp(since, 0.25 + i * 0.42, 0.8 + i * 0.42)}
              hue={0.06 + i * 0.3}
            />
            {line}
          </p>
        );
      })}
    </div>
  );
  return (
    <div className="qf-layer">
      <Sheet
        className={
          tall ? "qf-page qm-page qf-page-tall qm-page-tall" : "qf-page qm-page"
        }
        style={{
          left: box.x,
          top: box.y,
          width: box.w,
          height: box.h,
          opacity: ramp(stand, 0.02, 0.2) * (1 - ramp(zoom, 0.25, 0.8)),
          transform: stand < 1 ? lying(1 - stand, stage) : undefined,
        }}
      >
        <div className="qf-page-head">
          <b>{PRODUCT}</b>
          <span className="qm-day">
            Day <i>{Math.round(day)}</i>
          </span>
          <span
            className="qf-btn qm-open"
            style={{
              opacity: ready,
              transform: `scale(${mix(0.8, 1, ready) * (1 - down * 0.06)})`,
              background: down > 0 ? "var(--ql-blue-deep)" : undefined,
            }}
          >
            Open the app
          </span>
        </div>
        <div className="qm-body">
          <div className="qm-left">
            {tall ? <div className="qm-shot-space" /> : null}
            {list}
          </div>
          <div className="qm-right">
            <Timeline
              width={tall ? 908 : 900}
              row={tall ? 41 : 50}
              label={tall ? 372 : 318}
              font={tall ? 33 : 28}
              day={day}
              today={ramp(t, 1.4, 1.9)}
            />
            <div className="qm-cost">
              <span>Cost so far</span>
              <b>{money(cost)}</b>
              <span>of about {money(TOTAL_COST)}</span>
              <i>
                <i style={{ width: `${(cost / TOTAL_COST) * 100}%` }} />
              </i>
            </div>
          </div>
        </div>
      </Sheet>
      {/* The day's screenshot. On day 14 it is the way in: it grows until it is the app itself. */}
      <AppWindow
        tall={tall}
        state={{ ...desk, content: 1 - ramp(zoom, 0.3, 0.75) }}
        className={deskClass}
        style={{
          zIndex: 20,
          opacity: ramp(t, 1.3, 1.8, out),
          transform: `translate(${mix(shot.x, app.x, zoom)}px, ${mix(shot.y, app.y, zoom)}px) scale(${mix(small, 1, zoom)})`,
        }}
      />
      <Pointer
        x={hand.x}
        y={hand.y}
        down={down}
        opacity={during(t, 11.25, 11.6, OPEN + 0.2, OPEN + 0.5)}
      />
    </div>
  );
}
