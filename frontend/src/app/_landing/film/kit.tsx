import type { CSSProperties, ReactNode } from "react";

import { hueAt } from "../q-mark";

/**
 * Shared pieces of the film. Every scene is a pure function of the time, in seconds: seeking,
 * pausing and rendering a still all give the same picture. Nothing here or in the scenes imports
 * Remotion; only `composition.tsx` does.
 */

export interface Stage {
  /** Seconds since the film began. */
  now: number;
  width: number;
  height: number;
  /** The portrait cut, for phones. */
  tall: boolean;
}

/** The clock's Q in the upper left corner; the lens of chapter 2 leaves from here. */
export const clockPlace = (tall: boolean) =>
  tall ? { x: 40, y: 36, h: 104 } : { x: 60, y: 34, h: 88 };

export type Ease = (x: number) => number;
export const linear: Ease = (x) => x;
export const out: Ease = (x) => 1 - (1 - x) ** 3;
export const inOut: Ease = (x) =>
  x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2;
export const into: Ease = (x) => x ** 3;
/** Overshoots a little and settles. */
export const settle: Ease = (x) => 1 + 2.2 * (x - 1) ** 3 + 1.2 * (x - 1) ** 2;

/** 0 before `from`, 1 after `to`, eased between. */
export function ramp(
  t: number,
  from: number,
  to: number,
  ease: Ease = inOut
): number {
  if (t <= from) return 0;
  if (t >= to) return 1;
  return ease((t - from) / (to - from));
}
export const mix = (a: number, b: number, share: number) => a + (b - a) * share;
/** Up over [a, b], holds, down over [c, d]. */
export const during = (t: number, a: number, b: number, c: number, d: number) =>
  ramp(t, a, b, out) * (1 - ramp(t, c, d, into));

/** The same pseudo-random number for the same seed, every time. */
export function chance(seed: number): number {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

/** Text typed at a person's uneven pace: how many characters stand after `seconds`. */
export function typedCount(
  text: string,
  seconds: number,
  total: number
): number {
  if (seconds <= 0) return 0;
  if (seconds >= total) return text.length;
  let sum = 0;
  const cost = [...text].map((ch, i) => {
    const c =
      (ch === " " ? 0.7 : /[.,]/.test(ch) ? 3.2 : 1) * (0.65 + chance(i) * 0.7);
    sum += c;
    return c;
  });
  let left = (seconds / total) * sum;
  let n = 0;
  for (const c of cost) {
    if (left < c) break;
    left -= c;
    n += 1;
  }
  return n;
}

export function Caret({
  now,
  on = true,
  color,
}: {
  now: number;
  on?: boolean;
  color?: string;
}) {
  return (
    <i
      className="qf-caret"
      style={{
        opacity: on && Math.floor(now * 1.9) % 2 === 0 ? 1 : 0,
        background: color ?? "var(--ql-blue)",
      }}
    />
  );
}

/** A sheet of paper lying on the blueprint: every page the customer sees is one. */
export function Sheet({
  style,
  children,
  className = "",
}: {
  style?: CSSProperties;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`qf-sheet ${className}`} style={style}>
      {children}
    </div>
  );
}

/** The visitor's pointer in the film; `down` runs 0 → 1 → 0 over a click. */
export function Pointer({
  x,
  y,
  down = 0,
  opacity = 1,
}: {
  x: number;
  y: number;
  down?: number;
  opacity?: number;
}) {
  return (
    <div
      className="qf-pointer"
      style={{
        transform: `translate(${x}px, ${y}px) scale(${1 - down * 0.14})`,
        opacity,
      }}
    >
      {down > 0 ? (
        <span
          className="qf-pointer-ring"
          style={{ transform: `scale(${0.4 + down})`, opacity: 1 - down * 0.5 }}
        />
      ) : null}
      <svg viewBox="0 0 34 44" width={46} height={60}>
        <path d="M3 3 L3 34 L11.5 26.5 L17 39.5 L23.2 36.8 L17.6 24 L29 23 Z" />
      </svg>
    </div>
  );
}

/** Position on a path of timed stops, eased between them. */
export function along(
  t: number,
  stops: ReadonlyArray<readonly [number, number, number]>
): { x: number; y: number } {
  const first = stops[0];
  if (!first) return { x: 0, y: 0 };
  let [, x, y] = first;
  for (let i = 1; i < stops.length; i += 1) {
    const from = stops[i - 1];
    const to = stops[i];
    if (!from || !to) continue;
    const share = ramp(t, from[0], to[0], inOut);
    if (share > 0) {
      x = mix(from[1], to[1], share);
      y = mix(from[2], to[2], share);
    }
  }
  return { x, y };
}
/** A click at time `at`: 0 → 1 → 0. */
export const press = (t: number, at: number) =>
  during(t, at - 0.12, at, at + 0.06, at + 0.34);

export function Tick({
  size = 34,
  share = 1,
  hue = 0.3,
}: {
  size?: number;
  share?: number;
  hue?: number;
}) {
  return (
    <svg
      className="qf-tick"
      viewBox="0 0 34 34"
      width={size}
      height={size}
      style={{ "--c": hueAt(hue) } as CSSProperties}
    >
      <circle
        cx={17}
        cy={17}
        r={15.5}
        style={{ transform: `scale(${ramp(share, 0, 0.5, settle)})` }}
      />
      <path
        d="M10 17.5 L15 22.5 L24.5 12"
        pathLength={1}
        strokeDasharray={1}
        strokeDashoffset={1 - ramp(share, 0.35, 1, out)}
      />
    </svg>
  );
}

export const hueVar = (hue: number, extra?: CSSProperties): CSSProperties =>
  ({ "--c": hueAt(hue), ...extra }) as CSSProperties;
