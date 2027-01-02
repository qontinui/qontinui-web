"use client";

/** The coloured line at the top of a page: who must act, in one sentence. */

import type { ReactNode } from "react";
import { HealthStrip } from "@/components/console";
import type { Tone } from "./planState";

const LEVEL = {
  red: "red",
  amber: "amber",
  grey: "neutral",
  green: "green",
} as const satisfies Record<Tone, string>;

const MARK: Record<Tone, string> = {
  red: "✕ ",
  amber: "",
  grey: "",
  green: "✓ ",
};

export function ToneStrip({
  tone,
  headline,
  detail,
  "data-testid": testId,
}: {
  tone: Tone;
  headline: string;
  /** What stands small under it. */
  detail?: ReactNode;
  "data-testid": string;
}) {
  return (
    <HealthStrip
      level={LEVEL[tone]}
      headline={
        <>
          {`${MARK[tone]}${headline}`}
          {detail && (
            <span className="mt-0.5 block text-xs font-normal text-muted-foreground [overflow-wrap:anywhere]">
              {detail}
            </span>
          )}
        </>
      }
      data-testid={testId}
    />
  );
}
