/**
 * What the save line of the automation builder says, as plain data.
 */

import type { LoadingState } from "@/lib/project";
import type { SyncStatus } from "@/lib/sync";

export type SyncView =
  | { kind: "loading" | "switching" | "no-project" | "load-failed" }
  | { kind: "saved" | "saving" | "unsaved"; text: string }
  | {
      kind: "failed";
      /** "Not saved: <reason>." */
      text: string;
      action: "sign-in" | "wait-online" | "try-again";
      kept: string;
    }
  | { kind: "conflict" };

const twoDigits = (value: number) => String(value).padStart(2, "0");

/** "14:32", with the date before it when that was not today. */
export function savedTime(at: Date, now: Date): string {
  const time = `${twoDigits(at.getHours())}:${twoDigits(at.getMinutes())}`;
  if (at.toDateString() === now.toDateString()) return time;
  const date = at.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    ...(at.getFullYear() !== now.getFullYear() && { year: "numeric" }),
  });
  return `${date} ${time}`;
}

export const keptText = (keptLocally: boolean): string =>
  keptLocally
    ? "Your changes are kept on this computer."
    : "These changes are only in this tab. Keep it open.";

export function describeSync({
  status,
  loading,
  requestedProjectId,
  now,
}: {
  status: SyncStatus;
  loading: LoadingState;
  /** The project the page was asked for, before the load of it starts. */
  requestedProjectId: string | null;
  now: Date;
}): SyncView {
  if (loading === "saving-current") return { kind: "switching" };
  if (loading === "error") return { kind: "load-failed" };
  if (loading !== "idle" && loading !== "loaded") return { kind: "loading" };
  if (status.projectId === null) {
    return requestedProjectId !== null && loading === "idle"
      ? { kind: "loading" }
      : { kind: "no-project" };
  }
  if (status.state === "conflict") return { kind: "conflict" };
  if (status.failure && status.hasUnsavedEdits) {
    const { kind, reason } = status.failure;
    return {
      kind: "failed",
      text: `Not saved: ${reason}.`,
      action:
        kind === "signed_out"
          ? "sign-in"
          : kind === "offline"
            ? "wait-online"
            : "try-again",
      kept: keptText(status.keptLocally),
    };
  }
  if (status.state === "saving") return { kind: "saving", text: "Saving…" };
  if (status.hasUnsavedEdits) return { kind: "unsaved", text: "Not saved yet" };
  return {
    kind: "saved",
    text: status.lastSavedAt
      ? `Saved ${savedTime(status.lastSavedAt, now)}`
      : "Saved",
  };
}
