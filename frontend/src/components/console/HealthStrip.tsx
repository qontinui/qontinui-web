"use client";

/**
 * HealthStrip — the one derived traffic-light row a list surface opens with.
 *
 * **Enforces R1 — "Health strip first."**
 * See `frontend/docs/console-ui-style-guide.md` §2 R1 and §3.2.
 *
 * Generalised out of `MergePipeline.tsx`'s own `HealthStrip` by plan
 * `2026-08-16-coord-console-ui-unification-pipeline-style.md` Phase 1. The
 * merge pipeline's version took `PipelineRow[]` and derived the health itself;
 * this one takes the ALREADY-DERIVED verdict, because R1's load-bearing clause
 * is *"derived from data already on the page, never a second fetch"* — and the
 * only way a shared primitive can hold that clause is by not being able to
 * fetch at all. It renders `{level, headline, detail, badges[]}` and nothing
 * else.
 *
 * The badge cluster is right-aligned mono counts, and a badge may be clickable
 * (the merge pipeline's "needs attention N" jumps to that filter). A clickable
 * badge is a real `<button>` wrapping the badge in `display: contents`, so the
 * affordance is in the accessibility tree without changing the layout.
 */

import { Fragment, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { NAVIGATION_ONLY_PROPS } from "./navigationOnly";

/** Traffic-light level. Same vocabulary as `prPipeline`'s `HealthLevel`. */
export type HealthStripLevel = "green" | "amber" | "red";

/**
 * The strip's own level beside the traffic light: `neutral` is information
 * only. A page that merely loaded has nothing to call green.
 */
type StripLevel = HealthStripLevel | "neutral";

/** Dot treatment per level. Green pulses; a steady dot reads as stale. */
const LIGHT_CLASS: Record<StripLevel, string> = {
  green: "bg-green-500 shadow-[0_0_8px_rgba(34,197,94,0.8)] animate-pulse",
  amber: "bg-amber-500 shadow-[0_0_8px_rgba(245,158,11,0.8)]",
  red: "bg-red-500 shadow-[0_0_8px_rgba(239,68,68,0.9)]",
  neutral: "bg-muted-foreground",
};

const HEADLINE_CLASS: Record<StripLevel, string> = {
  green: "text-foreground",
  amber: "text-amber-200",
  red: "text-red-200",
  neutral: "text-foreground",
};

const BORDER_CLASS: Record<StripLevel, string> = {
  green: "border-border",
  amber: "border-amber-500/35",
  red: "border-red-500/40",
  neutral: "border-border",
};

/**
 * Badge tone. Note this is NOT the R3 attention palette: a count badge is a
 * measurement of the whole surface, not a row whose owner we are naming.
 * `attention` is the one tone that borrows red, and only for the count of rows
 * that genuinely need a human. `waiting` borrows amber for a count that is a
 * signal but not content red — e.g. an infrastructure refusal the strip must
 * name without implying a code failure.
 */
export type HealthBadgeTone = "default" | "muted" | "waiting" | "attention";

const BADGE_TONE_CLASS: Record<HealthBadgeTone, string> = {
  default: "",
  muted: "text-muted-foreground",
  waiting: "text-amber-200 border-amber-500/35",
  attention: "text-red-200 border-red-500/35",
};

export interface HealthBadge {
  /** React key, and the badge's stable identity. */
  key: string;
  /** Full badge content, e.g. `queue 3`. Mono by construction. */
  label: ReactNode;
  tone?: HealthBadgeTone;
  /** Makes the badge a real button (e.g. "show me those rows"). */
  onClick?: () => void;
  /**
   * The press only filters, jumps or opens a view — it changes no state. Marks
   * the button `NAVIGATION_ONLY_PROPS`, so it stays live in presentation mode
   * (plan `2026-10-23-console-presentation-spaces` D3.2). A CLAIM about the
   * handler: leave it unset for anything that writes. Ignored without
   * `onClick`.
   */
  navigationOnly?: boolean;
  title?: string;
  "data-testid"?: string;
}

export interface HealthStripProps {
  /** `neutral` = information only: nothing is owed, nothing is vouched for. */
  level: StripLevel;
  /** One sentence: "is this healthy?", answerable without reading a row. */
  headline: ReactNode;
  /** The signals behind the verdict, plain language. Optional. */
  detail?: ReactNode;
  /** Right-aligned mono count cluster. */
  badges?: HealthBadge[];
  className?: string;
  "data-testid"?: string;
}

export function HealthStrip({
  level,
  headline,
  detail,
  badges,
  className,
  "data-testid": testId,
}: HealthStripProps) {
  return (
    <div
      className={[
        "flex items-center gap-3 rounded-lg border bg-card/30 px-4 py-2.5 flex-wrap",
        BORDER_CLASS[level],
        className ?? "",
      ]
        .filter(Boolean)
        .join(" ")}
      data-testid={testId}
      data-health-level={level}
      // Every surface that mounts a strip polls behind it, so the headline
      // and the counts change with no other announcement. `role="status"`
      // (polite + atomic) is what makes that audible; it never interrupts.
      role="status"
    >
      {/* One item of the strip: on a phone a long headline would otherwise
          wrap as a whole and leave the light alone on the line above it. */}
      <span className="flex min-w-0 gap-3 text-[13px]">
        <span
          className={`mt-[calc((1lh-0.625rem)/2)] h-2.5 w-2.5 rounded-full shrink-0 ${LIGHT_CLASS[level]}`}
          aria-hidden
        />
        <span className={`min-w-0 font-semibold ${HEADLINE_CLASS[level]}`}>
          {headline}
        </span>
      </span>
      {detail && (
        <span className="text-xs text-muted-foreground">{detail}</span>
      )}
      {badges && badges.length > 0 && (
        // `flex-wrap`: the cluster is ONE flex item of the strip above, so
        // without it the badges are a single unbreakable line that runs off a
        // phone-width screen — measured clipped at 390px on
        // /admin/coord/pipeline. Wrapping changes nothing where they fit. The
        // same goes for the text inside one badge wider than the strip.
        <span className="ml-auto flex flex-wrap items-center gap-2">
          {badges.map((b) => {
            const badge = (
              <Badge
                variant="outline"
                className={[
                  "font-mono text-[11px] max-w-full whitespace-normal [overflow-wrap:anywhere]",
                  BADGE_TONE_CLASS[b.tone ?? "default"],
                  b.onClick ? "cursor-pointer" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
                title={b.title}
                data-testid={b["data-testid"]}
              >
                {b.label}
              </Badge>
            );
            return b.onClick ? (
              <button
                key={b.key}
                {...(b.navigationOnly ? NAVIGATION_ONLY_PROPS : {})}
                type="button"
                onClick={b.onClick}
                className="contents"
              >
                {badge}
              </button>
            ) : (
              // A Fragment, not a wrapper element: an unclickable badge must
              // be a DIRECT child of the flex cluster or it inherits no gap.
              <Fragment key={b.key}>{badge}</Fragment>
            );
          })}
        </span>
      )}
    </div>
  );
}
