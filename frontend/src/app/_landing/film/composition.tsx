import { useCurrentFrame, useVideoConfig } from "remotion";

import { QGradient, Q_RING, Q_RING_PATH, Q_TAIL, Q_VIEWBOX } from "../q-mark";
import { CHAPTERS, CLOSING_AT, chapterAt, type ChapterId } from "./chapters";
import { clockAt, dayAt, duskAt } from "./days";
import { clockPlace, mix, out, ramp, type Stage } from "./kit";
import { FINISH_DAY } from "./project";
import { Build } from "./scenes/build";
import { Context } from "./scenes/context";
import { APP_OPENS, Day14 } from "./scenes/day14";
import { Describe } from "./scenes/describe";
import { Morning } from "./scenes/morning";
import { Plan } from "./scenes/plan";
import { Report } from "./scenes/report";
import "./film.css";

/**
 * The film: seven scenes over one ground, with the narration beneath and a clock above. The ground
 * itself belongs to the stage around the film (`film-stage.css`), so the picture has no edge.
 *
 * Remotion's licence is not the AGPL; this site combines with it under the section 7 permission in
 * the repository's NOTICE file.
 */

const SCENES: Record<
  ChapterId,
  (props: { t: number; stage: Stage }) => React.ReactNode
> = {
  describe: Describe,
  context: Context,
  plan: Plan,
  report: Report,
  build: Build,
  morning: Morning,
  day14: Day14,
};
/** Seconds a scene is on screen before its start or after its end, where it hands over to its neighbour. */
const LEAD: Partial<Record<ChapterId, number>> = { build: 0.35, morning: 0.35 };
const TAIL: Partial<Record<ChapterId, number>> = {
  describe: 0.1,
  report: 0.7,
  build: 0.4,
  morning: APP_OPENS,
};
/** The last chapter begins on the customer's page, as it turns to day 14; its own scene is the app. */
const WAIT: Partial<Record<ChapterId, number>> = { day14: APP_OPENS };

function DayClock({ stage }: { stage: Stage }) {
  const { now, tall } = stage;
  const day = dayAt(now);
  const place = clockPlace(tall);
  const size = place.h;
  return (
    <div
      className="qf-clock"
      style={{
        left: place.x,
        top: place.y,
        fontSize: tall ? 50 : 42,
        opacity: 1 - ramp(now, CLOSING_AT, CLOSING_AT + 0.5),
      }}
    >
      <svg
        viewBox={`0 0 ${Q_VIEWBOX.width} ${Q_VIEWBOX.height}`}
        width={size * (Q_VIEWBOX.width / Q_VIEWBOX.height)}
        height={size}
      >
        <defs>
          <QGradient id="qf-clock" />
        </defs>
        <circle
          className="qf-clock-track"
          cx={Q_RING.cx}
          cy={Q_RING.cy}
          r={Q_RING.r}
          strokeWidth={Q_RING.stroke}
        />
        <path d={Q_TAIL} fill="url(#qf-clock)" />
        <path
          d={Q_RING_PATH}
          fill="none"
          stroke="url(#qf-clock)"
          strokeWidth={Q_RING.stroke}
          pathLength={1}
          strokeDasharray={`${mix(0.02, 1, day / FINISH_DAY)} 1`}
        />
      </svg>
      <b>{clockAt(now)}</b>
    </div>
  );
}

function Narration({ stage }: { stage: Stage }) {
  const { now, tall } = stage;
  const chapter = chapterAt(now);
  const t = now - chapter.from;
  const index = chapter.beats.reduce(
    (found, beat, i) => (t >= beat.at ? i : found),
    -1
  );
  const beat = chapter.beats[index];
  if (!beat) return null;
  const until = beat.until ?? chapter.beats[index + 1]?.at ?? chapter.seconds;
  const leaving = ramp(t, until - 0.28, until);
  return (
    <p
      className="qf-caption"
      style={{
        left: tall ? 44 : 62,
        right: tall ? 44 : 62,
        top: tall ? 1114 : 902,
        fontSize: tall ? 59 : 62,
        opacity: 1 - leaving,
      }}
    >
      {beat.line.split(" ").map((word, i) => {
        const share = ramp(
          t,
          beat.at + i * 0.055,
          beat.at + i * 0.055 + 0.42,
          out
        );
        return (
          <span
            key={`${beat.at}-${i}`}
            style={{
              opacity: share,
              transform: `translateY(${(1 - share) * 0.32}em)`,
            }}
          >
            {word}&nbsp;
          </span>
        );
      })}
    </p>
  );
}

export function Film() {
  const { fps, width, height } = useVideoConfig();
  const now = useCurrentFrame() / fps;
  const stage: Stage = { now, width, height, tall: height > width };
  const dusk = duskAt(now);
  return (
    <div
      className={stage.tall ? "qf qf-tall" : "qf"}
      style={{ "--dusk": `${(dusk * 100).toFixed(1)}%` } as React.CSSProperties}
    >
      {CHAPTERS.map((chapter) => {
        const t = now - chapter.from - (WAIT[chapter.id] ?? 0);
        if (
          t < -(LEAD[chapter.id] ?? 0) ||
          now >= chapter.from + chapter.seconds + (TAIL[chapter.id] ?? 0)
        )
          return null;
        const Scene = SCENES[chapter.id];
        return <Scene key={chapter.id} t={t} stage={stage} />;
      })}
      <DayClock stage={stage} />
      <p
        className="qf-example"
        style={{ opacity: 1 - ramp(now, CLOSING_AT, CLOSING_AT + 0.5) }}
      >
        Example project, all figures invented
      </p>
      <Narration stage={stage} />
    </div>
  );
}
