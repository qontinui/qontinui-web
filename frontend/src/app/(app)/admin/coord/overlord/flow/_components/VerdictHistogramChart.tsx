"use client";

/**
 * What each round found, over time — one stacked bar per round, oldest first, for
 * `/admin/coord/overlord/flow`.
 *
 * Built the way the console's other count charts are (`plans/ThroughputPanel`,
 * `spawns/_components/SpawnRateChart`, recorded under the style guide's
 * §3.8): Recharts inside a `CollapsiblePanel`, colours from `@/config/theme`,
 * and the whole series mirrored in a visually-hidden table so every count is
 * reachable without the canvas — and assertable in jsdom, where Recharts'
 * responsive container measures zero.
 *
 * What it says it covers, and what it does not:
 *
 * - **Each bar is one pass's own stored histogram** (coord's
 *   `verdict_series`), so a FILTERED pass (`--only` / `--tab`) is a short bar
 *   because it screened fewer terminals, not because fewer sessions existed.
 *   The caption counts them, and the tooltip and table name each bar's scope.
 *   A scope or mode this build does not recognise is "not known" there, and the
 *   caption never claims every pass screened every terminal while one is.
 * - **The verdict vocabulary is open** (contract §2), so three verdicts get
 *   categorical slots (`chartCategorical`, fixed order — a slot follows the
 *   verdict, never its rank), UNKNOWN gets its own muted series, and every
 *   other verdict folds into a neutral "other". The tooltip and the table
 *   carry each pass's full breakdown.
 */

import { BarChart3 } from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Rectangle,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { CollapsiblePanel } from "@/components/console";
import type { BarShapeProps } from "recharts";
import { chartCategorical, colors } from "@/config/theme";
import { NOT_KNOWN, clock, counted, shortTime } from "../../_lib/words";
import {
  CAPPED_READ_NOTE,
  CHARTED_VERDICTS,
  OTHER_SERIES,
  UNKNOWN_SERIES,
  insetSegment,
  modeWords,
  scopeCounts,
  scopeWords,
  type HistogramPoint,
} from "../_lib/overlordFlowStatus";
import { stateWords } from "../_lib/tabWords";
import { PanelTitle } from "./PanelTitle";

/** Series in stack order (bottom first), each with its fixed colour. */
const SERIES: ReadonlyArray<{ key: string; name: string; color: string }> = [
  ...CHARTED_VERDICTS.map((v, i) => ({
    key: v,
    name: stateWords(v),
    color: chartCategorical[i] ?? colors.text.tertiary,
  })),
  { key: OTHER_SERIES, name: "other states", color: colors.text.tertiary },
  {
    key: UNKNOWN_SERIES,
    name: stateWords(UNKNOWN_SERIES),
    color: colors.text.muted,
  },
];

interface TooltipPayload {
  payload?: HistogramPoint & Record<string, unknown>;
}

function PassTooltip({
  now,
  active,
  payload,
}: {
  now: number;
  active?: boolean;
  payload?: TooltipPayload[];
}) {
  const point = active ? payload?.[0]?.payload : undefined;
  if (!point) return null;
  return (
    <div
      className="rounded-md border px-2 py-1.5 text-[11px] space-y-0.5"
      style={{
        backgroundColor: colors.surface.raised,
        borderColor: colors.border.default,
      }}
    >
      <div className="font-medium">{clock(point.startedAt, now)}</div>
      <div className="text-muted-foreground">
        {scopeWords(point.scope)} · {modeWords(point.mode)} ·{" "}
        {counted(point.total, "tab", "tabs")}
      </div>
      {point.breakdown.map(([state, n]) => (
        <div key={state} className="tabular-nums">
          {n} {state}
        </div>
      ))}
    </div>
  );
}

export function VerdictHistogramChart({
  points,
  windowWords,
  now,
  truncated,
  reading = false,
  capped = false,
}: {
  /** `null` = the series has not been read (or could not be): nothing is drawn. */
  points: HistogramPoint[] | null;
  windowWords: string;
  now: number;
  /** coord's `verdict_series_truncated`; `undefined` = it did not say. */
  truncated?: boolean;
  /** No read has answered yet, so `points === null` says nothing about coord. */
  reading?: boolean;
  /** coord's `truncated`: the passes behind this series were themselves capped. */
  capped?: boolean;
}) {
  const scopes = points ? scopeCounts(points) : { filtered: 0, unknown: 0 };
  // Recharts reads flat keys, so each bar's counts are spread onto it.
  const data = points?.map((p) => ({ ...p, ...p.counts })) ?? [];
  return (
    <CollapsiblePanel
      title={<PanelTitle>What the rounds found</PanelTitle>}
      titleAs="h2"
      icon={<BarChart3 className="h-4 w-4 text-muted-foreground" aria-hidden />}
      summary={
        <span className="text-xs normal-case tracking-normal text-muted-foreground">
          {reading
            ? "reading…"
            : points === null
              ? NOT_KNOWN
              : `${truncated === true ? "the newest " : ""}${counted(points.length, "round", "rounds")} in ${windowWords}`}
        </span>
      }
      storageKey="coord-overlord-flow-histogram-open"
      data-testid="overlord-flow-histogram"
    >
      {reading ? (
        <p
          className="text-sm text-muted-foreground m-0"
          data-testid="overlord-flow-histogram-reading"
        >
          Reading the records…
        </p>
      ) : points === null ? (
        <p
          className="text-sm text-muted-foreground italic m-0"
          data-testid="overlord-flow-histogram-unknown"
        >
          Not known: what the rounds found could not be read.
        </p>
      ) : points.length === 0 ? (
        <p
          className="text-sm text-muted-foreground italic m-0"
          data-testid="overlord-flow-histogram-empty"
        >
          No round in {windowWords}, so there is nothing to draw.
        </p>
      ) : (
        <div className="space-y-1">
          <div className="h-48 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={data}
                margin={{ top: 4, right: 4, bottom: 0, left: -20 }}
              >
                <CartesianGrid
                  strokeDasharray="3 3"
                  stroke={colors.border.subtle}
                  vertical={false}
                />
                <XAxis
                  dataKey="startedAt"
                  stroke={colors.text.muted}
                  style={{ fontSize: "10px" }}
                  tickFormatter={(v: unknown) =>
                    typeof v === "string" ? shortTime(v, now) : ""
                  }
                  minTickGap={24}
                />
                <YAxis
                  allowDecimals={false}
                  stroke={colors.text.muted}
                  style={{ fontSize: "10px" }}
                />
                <Tooltip
                  isAnimationActive={false}
                  cursor={{ fill: colors.surface.hover }}
                  content={<PassTooltip now={now} />}
                />
                <Legend wrapperStyle={{ fontSize: "11px" }} />
                {SERIES.map((s) => (
                  <Bar
                    key={s.key}
                    dataKey={s.key}
                    name={s.name}
                    stackId="verdicts"
                    fill={s.color}
                    maxBarSize={28}
                    isAnimationActive={false}
                    // Stacked fills are separated by a 2px gap and never
                    // touch (dataviz mark spec). The gap is TRANSPARENT, not a
                    // painted stroke: every segment below the bar's top gives
                    // up up to 2px of its own top edge, never shrinking below
                    // 1px (`insetSegment`), so whatever the panel behind the
                    // chart is (a translucent card over the canvas) shows
                    // through, and no stroke colour can mismatch it. The
                    // topmost NON-ZERO segment keeps its full height, so the
                    // bar's total still reads true, and only it gets the
                    // rounded top — whichever verdict it is.
                    shape={(props: BarShapeProps) => {
                      const top =
                        (props.payload as HistogramPoint | undefined)
                          ?.topSeries === s.key;
                      const rect = insetSegment(props.y, props.height, top);
                      return (
                        <Rectangle
                          x={props.x}
                          y={rect.y}
                          width={props.width}
                          height={rect.height}
                          fill={s.color}
                          radius={top ? [2, 2, 0, 0] : 0}
                        />
                      );
                    }}
                  />
                ))}
              </BarChart>
            </ResponsiveContainer>
          </div>
          {/* The box hides it: a hidden table would still widen the page. The outer one
              holds it in its place: without it, the window would scroll as well. */}
          <div className="relative">
            <div className="sr-only">
              <table data-testid="overlord-flow-histogram-table">
                <caption>
                  Each round in {windowWords}, the oldest first, and how many
                  tabs it found in each state
                </caption>
                <thead>
                  <tr>
                    <th scope="col">round</th>
                    <th scope="col">which tabs</th>
                    <th scope="col">looked or acted</th>
                    <th scope="col">number of tabs</th>
                    <th scope="col">what it found</th>
                  </tr>
                </thead>
                <tbody>
                  {points.map((p) => (
                    <tr
                      key={p.passId}
                      data-testid="overlord-flow-histogram-pass"
                      data-pass-id={p.passId}
                    >
                      <th scope="row">{clock(p.startedAt, now)}</th>
                      <td>{scopeWords(p.scope)}</td>
                      <td>{modeWords(p.mode)}</td>
                      <td data-series="total">{p.total}</td>
                      <td data-series="breakdown">
                        {p.breakdown.length === 0
                          ? "nothing recorded"
                          : p.breakdown
                              .map(([v, n]) => `${n} ${v}`)
                              .join(" · ")}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          <p
            className="text-[11px] text-muted-foreground m-0"
            data-testid="overlord-flow-histogram-caption"
          >
            Each bar is one round.
            {capped && ` ${CAPPED_READ_NOTE}`}
            {truncated === true &&
              ` Only the newest ${points.length} rounds are drawn.`}
            {truncated === undefined &&
              " It is not known whether older rounds are missing here."}
            {scopes.filtered > 0 &&
              ` ${scopes.filtered} of the ${points.length} rounds looked at some of the tabs only. That makes a bar shorter.`}
            {scopes.unknown > 0 &&
              ` For ${scopes.unknown} of the ${points.length} rounds it is not known which tabs were looked at.`}
            {scopes.filtered === 0 &&
              scopes.unknown === 0 &&
              " Every round looked at all open tabs."}{" "}
            Point at a bar to see every state.
          </p>
        </div>
      )}
    </CollapsiblePanel>
  );
}
