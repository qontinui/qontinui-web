/** How a registered repo's mirror status is shown: its label, tone and detail. */

import type { MirrorState, MirrorStatus } from "@/components/sessions/types";

/** Also the `Badge` variant of the same name. */
export type MirrorTone = "success" | "warning" | "destructive" | "secondary";

const TONES: Record<MirrorStatus, MirrorTone> = {
  synced: "success",
  drifting: "warning",
  stale: "warning",
  error: "destructive",
  deleted: "destructive",
  unknown: "secondary",
};

const TONE_CLASSES: Record<MirrorTone, string> = {
  success: "border-green-500/40 text-green-400 bg-green-500/5",
  warning: "border-yellow-500/40 text-yellow-300 bg-yellow-500/5",
  destructive: "border-red-500/40 text-red-300 bg-red-500/5",
  secondary: "border-border text-muted-foreground bg-muted/10",
};

/** A status this build does not know keeps its own text, in the neutral tone. */
export function mirrorStatusView(status: string): {
  label: string;
  tone: MirrorTone;
} {
  const tone = Object.hasOwn(TONES, status)
    ? TONES[status as MirrorStatus]
    : "secondary";
  return { label: status || "unknown", tone };
}

/** The classes of an outline badge in `tone`. */
export function mirrorToneClass(tone: MirrorTone): string {
  return TONE_CLASSES[tone];
}

/** Why the mirror is in error or stale, when coord said. */
export function mirrorTitle(mirror: MirrorState | null): string | undefined {
  return mirror?.error || mirror?.fetch_error || undefined;
}
