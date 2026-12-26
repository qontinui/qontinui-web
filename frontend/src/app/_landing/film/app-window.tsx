import type { CSSProperties, ReactNode } from "react";

import { Desk, type DeskState } from "./desk";
import { mix, ramp } from "./kit";
import { PRODUCT } from "./project";

/** The example product in its browser window, at the size the film shows it full. */
export const appBox = (tall: boolean) =>
  tall
    ? { x: 40, y: 160, w: 1000, h: 926, font: 33, bar: 56, head: 100 }
    : { x: 170, y: 144, w: 1580, h: 722, font: 27, bar: 48, head: 104 };

/** Height of the window's top edge: the browser's bar, or the head of the customer's page once it is a screenshot there. */
export const topOf = (tall: boolean, page = 0) =>
  mix(appBox(tall).bar, appBox(tall).head, page);

export function AppWindow({
  tall,
  state,
  page = 0,
  crop = 0,
  className,
  style,
  children,
  ...data
}: {
  tall: boolean;
  state: DeskState;
  /** 0 to 1: from the app in its browser to the day's screenshot on the customer's page. */
  page?: number;
  /** Pixels cut off the top: a screenshot of the lower part of the screen. */
  crop?: number;
  className?: string;
  style?: CSSProperties;
  /** Drawn over the screen, in its own pixels. */
  children?: ReactNode;
  "data-hot"?: string;
  "data-house"?: number;
}) {
  const box = appBox(tall);
  const top = topOf(tall, page);
  const screen = box.h - box.bar;
  return (
    <div
      className="qf-app"
      style={{ width: box.w, height: top + screen - crop, ...style }}
      {...data}
    >
      <div className="qf-app-bar" style={{ height: top }}>
        <span
          className="qf-app-address"
          style={{ opacity: 1 - ramp(page, 0, 0.45) }}
        >
          <i />
          <i />
          <i />
          desk.halvorn.example
        </span>
        <span className="qf-app-page" style={{ opacity: ramp(page, 0.55, 1) }}>
          <b>{PRODUCT}</b> Day 14
          <em>Screenshot</em>
          <em>Timeline</em>
        </span>
      </div>
      <div className="qf-app-screen" style={{ height: screen - crop }}>
        <Desk
          state={{ ...state, compact: tall }}
          className={className}
          style={{ height: screen, marginTop: -crop, fontSize: box.font }}
        />
        {children}
      </div>
    </div>
  );
}
