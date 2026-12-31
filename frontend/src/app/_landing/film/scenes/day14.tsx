import { AppWindow, appBox, topOf } from "../app-window";
import { CLOSING_AT, chapterById } from "../chapters";
import type { DeskState } from "../desk";
import {
  Caret,
  Pointer,
  Sheet,
  Tick,
  along,
  during,
  hueVar,
  inOut,
  into,
  linear,
  mix,
  out,
  press,
  ramp,
  settle,
  typedCount,
  type Stage,
} from "../kit";
import { QMark } from "../../q-mark";
import {
  ANSWER,
  FINISH_DAY,
  GENERAL_NOTE,
  LANGUAGES,
  NEW_FINISH_DAY,
  NEW_TOTAL_COST,
  PRODUCT,
  QUESTION,
  SCREEN_NOTE,
  TOTAL_COST,
  money,
} from "../project";
import { Timeline } from "../timeline";

/**
 * Chapter 7: day 14. The customer works in the app, changes one thing by clicking on it, then asks
 * for something larger and gets a new timeline and cost to accept.
 *
 * The chapter itself begins on the customer's page, where day 14 has just arrived; this scene takes
 * over when the app has opened from there.
 */

/** Seconds into the chapter at which the app fills the picture; the times below count from then. */
export const APP_OPENS = 3.6;
const MAKE = 6.9;
/** The answer and its slides stand finished until here. */
const ASIDE = 11.3;
const PICK = 13.6;
const SEND = 15.7;
const DONE = 17.7;
const ASK = 18.9;
const SEND_ALL = 20.9;
const REPLY = 21.4;
const AGREE = 24.6;
const END = CLOSING_AT - chapterById("day14").from - APP_OPENS;

const STEPS = [
  { at: SEND + 0.1, label: "Sent" },
  { at: SEND + 0.6, label: "Planned" },
  { at: SEND + 1.2, label: "Being built" },
  { at: DONE, label: "Done" },
] as const;

function Progress({ t }: { t: number }) {
  return (
    <div className="qn-steps">
      {STEPS.map((step, i) => {
        const on = ramp(t, step.at, step.at + 0.25, out);
        return (
          <span
            key={step.label}
            style={hueVar(i / 3, { opacity: mix(0.34, 1, on) })}
          >
            <i
              style={{
                transform: `scale(${mix(0.6, 1, on)})`,
                background: on > 0.5 ? undefined : "var(--ql-rule-2)",
              }}
            />
            {step.label}
          </span>
        );
      })}
    </div>
  );
}

function Typed({
  text,
  from,
  takes,
  t,
}: {
  text: string;
  from: number;
  takes: number;
  t: number;
}) {
  return (
    <>
      {text.slice(0, typedCount(text, t - from, takes))}
      <Caret now={t} on={t >= from - 0.3 && t < from + takes + 0.4} />
    </>
  );
}

export function Day14({ t, stage }: { t: number; stage: Stage }) {
  const { tall, width, height } = stage;
  const box = appBox(tall);
  const aside = ramp(t, ASIDE, ASIDE + 1, inOut);
  const swap = ramp(t, REPLY - 0.35, REPLY + 0.35, inOut);
  const ending = ramp(t, END, END + 0.8, inOut);
  // On a phone the screenshot shows the lower part of the screen, so it can stay large.
  const small = tall
    ? { x: 90, y: 148, s: 0.9, crop: 268 }
    : { x: 84, y: 150, s: 0.74, crop: 0 };
  const crop = small.crop * aside;
  const top = topOf(tall, aside);
  const scale = mix(1, small.s, aside);
  const x = mix(box.x, small.x, aside);
  const y = mix(box.y, small.y, aside);

  const typed = QUESTION.slice(0, typedCount(QUESTION, t - 0.9, 1.7));
  const asked = t >= 2.95;
  const state: DeskState = {
    typed: asked ? "" : typed,
    caret: !asked && t > 0.6 && Math.floor(t * 1.9) % 2 === 0,
    asked,
    answered: Math.round(ANSWER.length * ramp(t, 3.3, 5.5, linear)),
    sources: ramp(t, 5.5, 6, out),
    slides: [0, 1, 2].map((i) =>
      ramp(t, MAKE + 0.35 + i * 0.45, MAKE + 0.95 + i * 0.45, settle)
    ),
    pressed: press(t, MAKE) > 0.3,
  };
  const hot =
    t > ASK - 0.1
      ? undefined
      : t >= PICK - 0.45
        ? "slides"
        : t >= PICK - 1.05
          ? "answer"
          : undefined;
  const house = ramp(t, DONE - 0.25, DONE + 0.35);
  // Places on the product's screen, in its own pixels: the button, the answer, the slides.
  const on = tall
    ? {
        make: [850, 590],
        answer: [420, 350],
        slides: [560, 780],
        marker: [916, 634],
      }
    : {
        make: [990, 584],
        answer: [760, 380],
        slides: [1390, 282],
        marker: [1494, 14],
      };
  const at = (p: number[]): [number, number] => [
    x + (p[0] ?? 0) * scale,
    y + (top + (p[1] ?? 0) - crop) * scale,
  ];
  const shotTop = topOf(tall, 1) - small.crop;
  const onShot = (p: number[]): [number, number] => [
    small.x + (p[0] ?? 0) * small.s,
    small.y + (shotTop + (p[1] ?? 0)) * small.s,
  ];
  const shotBottom = small.y + (shotTop + box.h - box.bar) * small.s;
  // The panel is as tall as what stands in it: a hint, a note with its progress, a request, an answer.
  const heights = tall ? [104, 308, 308, 378] : [168, 562, 420, 690];
  const grown = [
    ramp(t, PICK, PICK + 0.4, out),
    ramp(t, ASK - 0.5, ASK, inOut),
    ramp(t, REPLY - 0.1, REPLY + 0.4, inOut),
  ];
  const panelHeight = grown.reduce(
    (h, share, i) => mix(h, heights[i + 1] ?? h, share),
    heights[0] ?? 0
  );
  const panel = tall
    ? { x: 40, y: mix(shotBottom + 12, 708, swap), w: 1000, h: panelHeight }
    : { x: 1306, y: small.y, w: 530, h: panelHeight };
  // The card comes once the window has moved out of its place.
  const panelIn = ramp(t, ASIDE + 0.85, ASIDE + 1.5, out);
  const sendAt: [number, number] = tall
    ? [910, panel.y + 246]
    : [panel.x + 424, panel.y + 334];
  const agreeAt: [number, number] = tall
    ? [300, 708 + 318]
    : [panel.x + 130, panel.y + 632];
  const hand = along(t, [
    [5.9, width * 0.7, height * 1.03],
    [MAKE - 0.15, ...at(on.make)],
    [8.2, ...at(on.make)],
    [ASIDE + 0.9, width * 0.5, height * 0.62],
    [PICK - 0.95, ...onShot(on.answer)],
    [PICK - 0.65, ...onShot(on.answer)],
    [PICK - 0.15, ...onShot(on.slides)],
    [PICK + 1.2, ...onShot(on.slides)],
    [SEND - 0.12, ...sendAt],
    [AGREE - 1.2, ...sendAt],
    [AGREE - 0.15, ...agreeAt],
  ]);
  const down = [MAKE, PICK, SEND, SEND_ALL, AGREE].reduce(
    (sum, when) => sum + press(t, when),
    0
  );
  // The first card has gone before the second comes, so their words never cross.
  const first = 1 - ramp(t, ASK - 0.5, ASK - 0.22, into);
  const second = ramp(t, ASK - 0.22, ASK + 0.1, out);
  const replied = ramp(t, REPLY, REPLY + 0.5, out);
  const agreed = ramp(t, AGREE + 0.05, AGREE + 0.4, out);
  const finish = mix(
    FINISH_DAY,
    NEW_FINISH_DAY,
    ramp(t, REPLY + 0.9, REPLY + 1.8, inOut)
  );
  const cost =
    Math.round(
      mix(
        TOTAL_COST,
        NEW_TOTAL_COST,
        ramp(t, REPLY + 1.2, REPLY + 2.1, inOut)
      ) / 100
    ) * 100;

  return (
    <div className="qf-layer">
      <div
        className="qf-layer"
        style={{
          opacity: 1 - ending,
          transform: `translateY(${ending * -40}px)`,
        }}
      >
        <AppWindow
          tall={tall}
          state={state}
          page={aside}
          crop={crop}
          data-hot={hot}
          data-house={house > 0.02 ? 1 : undefined}
          style={{
            transform: `translate(${x - swap * 120}px, ${y}px) scale(${scale})`,
            opacity: 1 - swap,
          }}
        >
          {t > PICK && t < REPLY + 0.4 ? (
            <span
              className="qn-marker"
              style={{
                left: on.marker[0],
                top: (on.marker[1] ?? 0) - crop,
                transform: `scale(${ramp(t, PICK, PICK + 0.35, settle)})`,
              }}
            >
              1
            </span>
          ) : null}
        </AppWindow>

        {swap > 0 ? (
          <Sheet
            className="qn-replan"
            style={{
              left: tall ? 40 : small.x,
              top: small.y,
              width: tall ? 1000 : 1172,
              height: tall ? 534 : 690,
              opacity: swap,
              transform: `translateX(${(1 - swap) * 120}px)`,
            }}
          >
            <h4>
              {PRODUCT}
              <span>{agreed > 0.5 ? "New timeline" : "Proposed timeline"}</span>
            </h4>
            <Timeline
              width={tall ? 916 : 1068}
              row={tall ? 41 : 61}
              label={tall ? 372 : 330}
              font={tall ? 33 : 30}
              day={14}
              today={1}
              finish={finish}
              extras={[
                {
                  phase: LANGUAGES,
                  share: ramp(t, REPLY + 0.4, REPLY + 1.1, inOut),
                },
              ]}
            />
          </Sheet>
        ) : null}

        <Sheet
          className={tall ? "qn-panel qn-panel-tall" : "qn-panel"}
          style={{
            left: panel.x,
            top: panel.y,
            width: panel.w,
            height: panel.h,
            opacity: panelIn,
            transform: `translate${tall ? "Y" : "X"}(${(1 - panelIn) * 120}px)`,
          }}
        >
          {/* First: a note on one thing. */}
          <div
            className="qn-card"
            style={{
              opacity: first,
              transform: `translateY(${(1 - first) * -30}px)`,
              visibility: first > 0 ? "visible" : "hidden",
            }}
          >
            {t < PICK ? (
              <p className="qn-empty">Click anything on the screenshot.</p>
            ) : (
              <>
                <h4 className="qn-about">
                  <span className="qn-marker qn-marker-inline">1</span> Slides
                </h4>
                <p
                  className="qn-field"
                  style={{
                    borderColor: t < SEND ? "var(--ql-blue)" : undefined,
                  }}
                >
                  <Typed
                    text={SCREEN_NOTE}
                    from={PICK + 0.4}
                    takes={1.35}
                    t={t}
                  />
                </p>
                {t < SEND + 0.1 ? (
                  <span className="qf-btn qn-send">Send</span>
                ) : (
                  <Progress t={t} />
                )}
              </>
            )}
          </div>
          {/* Then: something for the whole project, and what it would mean. */}
          <div
            className="qn-card"
            style={{
              opacity: second,
              transform: `translateY(${(1 - second) * 30}px)`,
              visibility: second > 0 ? "visible" : "hidden",
            }}
          >
            <h4>
              {replied > 0.5
                ? "This is a larger change"
                : "For the whole project"}
            </h4>
            {replied < 0.5 ? (
              <>
                <p
                  className="qn-field"
                  style={{
                    borderColor: t < SEND_ALL ? "var(--ql-blue)" : undefined,
                  }}
                >
                  <Typed
                    text={GENERAL_NOTE}
                    from={ASK + 0.1}
                    takes={1.5}
                    t={t}
                  />
                </p>
                <span
                  className="qf-btn qn-send"
                  style={{ opacity: t < SEND_ALL + 0.1 ? 1 : 0.4 }}
                >
                  Send
                </span>
              </>
            ) : (
              <div
                className="qn-reply"
                style={{ opacity: (replied - 0.5) * 2 }}
              >
                <p className="qn-quote">{GENERAL_NOTE}</p>
                <div className="qn-numbers">
                  <div>
                    <span>Expected finish</span>
                    <b>Day {Math.round(finish)}</b>
                    <small>was day {FINISH_DAY}</small>
                  </div>
                  <div>
                    <span>Expected total cost</span>
                    <b>{money(cost)}</b>
                    <small>was {money(TOTAL_COST)}</small>
                  </div>
                </div>
                <div
                  className="qn-choice"
                  style={{ opacity: ramp(t, REPLY + 2, REPLY + 2.4) }}
                >
                  {agreed > 0.5 ? (
                    <span className="qn-agreed">
                      <Tick size={tall ? 48 : 42} share={agreed} hue={0.3} />
                      Agreed. Work goes on.
                    </span>
                  ) : (
                    <>
                      <span
                        className="qf-btn"
                        style={{
                          background:
                            press(t, AGREE) > 0
                              ? "var(--ql-blue-deep)"
                              : undefined,
                        }}
                      >
                        Go ahead
                      </span>
                      <span className="qf-btn qf-btn-plain">Keep the plan</span>
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
        </Sheet>
        <Pointer
          x={hand.x}
          y={hand.y}
          down={Math.min(1, down)}
          opacity={
            during(t, 5.9, 6.3, 8.0, 8.4) +
            during(t, ASIDE + 0.5, ASIDE + 1, SEND + 0.4, SEND + 0.9) +
            during(
              t,
              SEND_ALL - 0.8,
              SEND_ALL - 0.5,
              SEND_ALL + 0.3,
              SEND_ALL + 0.7
            ) +
            during(t, AGREE - 1.2, AGREE - 0.8, AGREE + 0.4, AGREE + 0.9)
          }
        />
      </div>
      {t > END ? (
        // The page puts its two buttons under these words (`film-stage.tsx`).
        <div
          className={tall ? "qn-end qn-end-tall" : "qn-end"}
          style={{ opacity: ramp(t, END + 0.4, END + 1, out) }}
        >
          <div
            className="qn-end-mark"
            style={{
              transform: `scale(${mix(0.86, 1, ramp(t, END + 0.4, END + 1.3, settle))})`,
            }}
          >
            <QMark id="qf-end" />
          </div>
          <p
            style={{
              transform: `translateY(${(1 - ramp(t, END + 0.7, END + 1.4, out)) * 26}px)`,
              opacity: ramp(t, END + 0.7, END + 1.3, into),
            }}
          >
            Your
            <br />
            turn.
          </p>
        </div>
      ) : null}
    </div>
  );
}
