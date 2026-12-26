"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import tapeData from "./tape-data.json";
import { TAPE_FIGURES, count, longDate } from "./tape-stats";

/**
 * The production tape: every commit to the B2B trade portal's main branch, by the hour it was
 * written (author time), drawn along the logo gradient. On a wide screen it is one bar per hour with
 * nights (22:00–06:00 Berlin) shaded; below 640 px, where an hour would be half a pixel, it is one
 * bar per day with weekends shaded. Pointing at a bar, tapping it, or stepping with the arrow keys
 * shows what was written then.
 *
 * The data is a frozen snapshot (`tape-data.json`, see its `source` and `as_of`), not a live read:
 * the repository it was counted from is private and has no public build record yet (plan
 * 2026-12-08-qontinui-io-landing-page-shows-the-factorys-built-products, D5).
 */

export interface TapeData {
  source: string;
  as_of: string;
  /** UTC epoch seconds of local midnight on the first day. */
  start_epoch: number;
  /** Berlin's offset for the whole window; it has no DST change. */
  utc_offset_seconds: number;
  counts: number[];
  /** One example subject per active hour, keyed by the hour's index. */
  samples: Record<string, string>;
}

const TAPE = tapeData as TapeData;
const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WEEKDAY_INITIAL = ["S", "M", "T", "W", "T", "F", "S"];
const MONTH = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
/** The logo gradient, as offsets along the chart and the colour tokens landing.css defines. */
const GRADIENT_STOPS: Array<[number, string]> = [
  [0, "--ql-cyan"],
  [0.3, "--ql-blue"],
  [0.58, "--ql-indigo"],
  [0.78, "--ql-violet"],
  [1, "--ql-magenta"],
];
/** Below this width an hour is under a pixel wide, so the tape draws days. */
const DAILY_BELOW_PX = 640;

/** The wall-clock date of an hour index, as a Date whose UTC fields read as Berlin time. */
export function localHour(data: TapeData, hourIndex: number): Date {
  return new Date(
    (data.start_epoch + data.utc_offset_seconds + hourIndex * 3600) * 1000
  );
}

function pad(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

function dayName(d: Date): string {
  return `${WEEKDAY[d.getUTCDay()]} ${d.getUTCDate()} ${MONTH[d.getUTCMonth()]}`;
}

/** "Sat 15 Nov, 03:00–04:00" for an hour index. */
export function hourLabel(data: TapeData, hourIndex: number): string {
  const d = localHour(data, hourIndex);
  const h = d.getUTCHours();
  return `${dayName(d)}, ${pad(h)}:00–${pad((h + 1) % 24)}:00`;
}

/** "Sat 15 Nov" for a day index. */
export function dayLabel(data: TapeData, dayIndex: number): string {
  return dayName(localHour(data, dayIndex * 24));
}

/** Commits per day, and the first example subject of each day. */
export function dailyBins(data: TapeData): {
  counts: number[];
  samples: Array<string | undefined>;
} {
  const days = Math.ceil(data.counts.length / 24);
  const counts = Array.from({ length: days }, (_, day) =>
    data.counts.slice(day * 24, day * 24 + 24).reduce((a, b) => a + b, 0)
  );
  const samples = Array.from({ length: days }, (_, day) => {
    for (let h = day * 24; h < day * 24 + 24; h++) {
      const s = data.samples[String(h)];
      if (s) return s;
    }
    return undefined;
  });
  return { counts, samples };
}

type Mode = "hour" | "day";

interface Geometry {
  mode: Mode;
  width: number;
  base: number;
  top: number;
  barWidth: number;
  scale: number;
}

const F = TAPE_FIGURES;
/** The chart's accessible name and resting value, built from the same data as the bars. */
const TAPE_LABEL =
  "Commits to the B2B portal's main branch by the time they were written. Arrow keys step through the chart.";
const TAPE_SUMMARY = `${count(F.commits)} commits from ${longDate(F.firstCommit, false)} to ${longDate(F.lastCommit)}: commits on ${F.activeDays} of ${F.days} days, ${F.nightPercent}% of them between 22:00 and 06:00, up to ${F.maxPerHour} in one hour.`;

export function ProductionTape() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const modeRef = useRef<Mode | null>(null);
  const [geometry, setGeometry] = useState<Geometry | null>(null);
  /** The slider's own position, moved only by the keyboard; null is the resting summary. */
  const [selected, setSelected] = useState<number | null>(null);
  /** The bar under the pointer, for the visual tooltip only; it never changes the slider's value. */
  const [hover, setHover] = useState<number | null>(null);
  const daily = useMemo(() => dailyBins(TAPE), []);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const frame = frameRef.current;
    if (!canvas || !frame) return;
    const width = frame.clientWidth;
    if (!width) return;
    const ctx =
      typeof canvas.getContext === "function" ? canvas.getContext("2d") : null;
    if (!ctx) return;
    const mode: Mode = width < DAILY_BELOW_PX ? "day" : "hour";
    const values = mode === "day" ? daily.counts : TAPE.counts;
    const n = values.length;
    const max = Math.max(1, ...values);
    // The height is the stylesheet's (a container query on the frame, so the server render and the client
    // agree and nothing shifts at hydration); drawing never resizes what the ResizeObserver watches.
    const height = canvas.clientHeight || (mode === "day" ? 170 : 230);
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const css = getComputedStyle(canvas);
    const token = (name: string) => css.getPropertyValue(name).trim();
    // Where the visitor sets the colours, the canvas's own text colour is theirs too; the rest follows it.
    const forced = window.matchMedia("(forced-colors: active)").matches;
    const ink = css.color;
    const inkOfWeekend = forced ? ink : token("--ql-indigo-ink");
    const axisHeight = mode === "day" ? 26 : 40;
    const top = 6;
    const base = height - axisHeight;
    const barWidth = width / n;
    const scale = (base - top - 8) / max;
    const hoursPerBar = mode === "day" ? 24 : 1;

    // Shading: nights (22:00 to 06:00) by the hour, weekends by the day.
    ctx.fillStyle = forced ? ink : token("--ql-night");
    ctx.globalAlpha = forced ? 0.2 : 1;
    if (mode === "hour") {
      ctx.fillRect(0, top, 6 * barWidth, base - top);
      for (let day = 0; day * 24 < n; day++) {
        const from = day * 24 + 22;
        const to = Math.min(n, day * 24 + 30);
        if (from < n)
          ctx.fillRect(
            from * barWidth,
            top,
            (to - from) * barWidth,
            base - top
          );
      }
    } else {
      for (let day = 0; day < n; day++) {
        const wd = localHour(TAPE, day * 24).getUTCDay();
        if (wd === 0 || wd === 6)
          ctx.fillRect(day * barWidth, top, barWidth, base - top);
      }
    }
    ctx.globalAlpha = 1;

    const gradient = ctx.createLinearGradient(0, 0, width, 0);
    for (const [offset, name] of GRADIENT_STOPS) {
      const colour = token(name);
      if (colour) gradient.addColorStop(offset, colour);
    }
    ctx.fillStyle = gradient;
    const gap =
      mode === "day" ? Math.max(1, barWidth * 0.18) : barWidth > 2.2 ? 0.6 : 0;
    values.forEach((count, i) => {
      if (!count) return;
      const h = Math.max(2, count * scale);
      ctx.fillRect(
        i * barWidth + gap / 2,
        base - h,
        Math.max(0.8, barWidth - gap),
        h
      );
    });
    ctx.fillRect(0, base, width, 2);

    // One tick per day; a label per day when there is room, else one a week from the first day.
    const days = Math.ceil((n * hoursPerBar) / 24);
    const dayWidth = width / days;
    const perDayLabels = dayWidth >= 30;
    ctx.font = `500 11px ${token("--ql-font-mono")}`;
    for (let day = 0; day < days; day++) {
      const x = day * dayWidth;
      const d = localHour(TAPE, day * 24);
      const weekday = d.getUTCDay();
      const weekend = weekday === 0 || weekday === 6;
      ctx.fillStyle = forced ? ink : token("--ql-rule-2");
      ctx.fillRect(Math.round(x), base + 2, 1, 6);
      if (!perDayLabels && day % 7 !== 0) continue;
      const showMonth = !perDayLabels || day === 0 || d.getUTCDate() === 1;
      const label = showMonth
        ? `${d.getUTCDate()} ${MONTH[d.getUTCMonth()]}`
        : String(d.getUTCDate());
      ctx.fillStyle = weekend ? inkOfWeekend : ink;
      if (perDayLabels) {
        ctx.textAlign = "center";
        ctx.fillText(label, x + dayWidth / 2, base + 21);
      } else {
        // The last label ends at the chart's edge instead of running over it.
        const fits = x + 2 + ctx.measureText(label).width <= width;
        ctx.textAlign = fits ? "left" : "right";
        ctx.fillText(label, fits ? x + 2 : width, base + 21);
      }
      if (perDayLabels) {
        ctx.fillText(
          WEEKDAY_INITIAL[weekday] ?? "",
          x + dayWidth / 2,
          base + 35
        );
      }
    }

    if (modeRef.current !== mode) {
      // An index means an hour in one mode and a day in the other; drop it on a switch.
      modeRef.current = mode;
      setSelected(null);
      setHover(null);
    }
    setGeometry({ mode, width, base, top, barWidth, scale });
  }, [daily]);

  useEffect(() => {
    draw();
    const frame = frameRef.current;
    if (!frame || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => draw());
    observer.observe(frame);
    if (document.fonts?.ready) void document.fonts.ready.then(draw);
    return () => observer.disconnect();
  }, [draw]);

  const values = geometry?.mode === "day" ? daily.counts : TAPE.counts;
  const last = values.length - 1;

  const indexAt = (clientX: number): number | null => {
    const canvas = canvasRef.current;
    if (!canvas || !geometry) return null;
    const x = clientX - canvas.getBoundingClientRect().left;
    if (x < 0 || x > geometry.width) return null;
    return Math.min(last, Math.max(0, Math.floor(x / geometry.barWidth)));
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLCanvasElement>) => {
    const big = geometry?.mode === "day" ? 7 : 24;
    const step =
      event.key === "ArrowLeft"
        ? -1
        : event.key === "ArrowRight"
          ? 1
          : event.key === "PageUp"
            ? -big
            : event.key === "PageDown"
              ? big
              : 0;
    let next: number | null = null;
    if (step !== 0)
      next = Math.min(last, Math.max(0, (selected ?? last) + step));
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = last;
    else if (event.key === "Escape") {
      setSelected(null);
      return;
    }
    if (next === null) return;
    event.preventDefault();
    setSelected(next);
    setHover(null);
  };

  let tip: {
    x: number;
    y: number;
    when: string;
    count: number;
    sample?: string;
  } | null = null;
  const shown = hover ?? selected;
  const labelAt = (i: number) =>
    geometry?.mode === "day" ? dayLabel(TAPE, i) : hourLabel(TAPE, i);
  const sampleAt = (i: number) =>
    geometry?.mode === "day" ? daily.samples[i] : TAPE.samples[String(i)];
  /** What the tooltip shows, for someone who hears it. */
  const spoken = (i: number) => {
    const commits = values[i] ?? 0;
    const sample = sampleAt(i);
    if (commits === 1)
      return `${labelAt(i)}: 1 commit${sample ? `, ${sample}` : ""}`;
    return `${labelAt(i)}: ${commits} commits${sample ? `, one of them ${sample}` : ""}`;
  };
  const valueText = selected === null ? TAPE_SUMMARY : spoken(selected);
  if (shown !== null && geometry) {
    const active = shown;
    const count = values[active] ?? 0;
    const barX = (active + 0.5) * geometry.barWidth;
    tip = {
      x:
        geometry.width < 340
          ? geometry.width / 2
          : Math.min(geometry.width - 162, Math.max(162, barX)),
      y: geometry.base - (count ? Math.max(2, count * geometry.scale) : 0),
      when: labelAt(active),
      count,
      sample: sampleAt(active),
    };
  }

  return (
    <div className="ql-tape-frame" ref={frameRef}>
      <canvas
        ref={canvasRef}
        tabIndex={0}
        role="slider"
        aria-label={TAPE_LABEL}
        aria-valuemin={0}
        aria-valuemax={last}
        aria-valuenow={selected ?? last}
        aria-valuetext={valueText}
        onPointerMove={(e) => setHover(indexAt(e.clientX))}
        onPointerDown={(e) => setHover(indexAt(e.clientX))}
        onPointerLeave={(e) => {
          if (e.pointerType === "mouse") setHover(null);
        }}
        onKeyDown={onKeyDown}
        onBlur={() => {
          setSelected(null);
          setHover(null);
        }}
        data-ui-bridge-id="landing-production-tape"
      />
      {tip && geometry ? (
        <>
          <div
            className="ql-tape-cursor"
            style={{
              left: ((shown ?? 0) + 0.5) * geometry.barWidth,
              height: geometry.base,
            }}
          />
          <div
            className="ql-tape-tip"
            style={{ left: tip.x, top: tip.y }}
            aria-hidden="true"
          >
            <b>{tip.when}</b>
            {tip.count
              ? ` · ${tip.count} ${tip.count === 1 ? "commit" : "commits"}`
              : " · no commits"}
            {tip.count && tip.sample ? <q>{tip.sample}</q> : null}
          </div>
        </>
      ) : null}
    </div>
  );
}
