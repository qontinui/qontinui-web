/**
 * What the sync status of the automation builder says, as plain data: one save
 * line, and beside it a notice for what waits or needs an answer.
 */

import type { LoadingState } from "@/lib/project";
import type { SyncStatus } from "@/lib/sync";
import { KEPT_PER_PROJECT } from "@/lib/sync/dropped-versions";

export type SyncView =
  | { kind: "loading" | "switching" | "leaving" | "no-project" }
  | { kind: "load-failed"; text: string; canOpenServer: boolean }
  | { kind: "saved" | "saving" | "unsaved"; text: string }
  | {
      kind: "failed";
      /** "Not saved: <reason>." */
      text: string;
      action: "sign-in" | "wait-online" | "try-again";
      /** Null while a copy of the latest edit is still being written. */
      kept: string | null;
    };

export type NoticeAction =
  | "try-again"
  | "check-again"
  | "keep-mine"
  | "load-other"
  | "use-leftover"
  | "keep-current"
  | "restore"
  | "delete-kept";

export interface SyncNotice {
  id:
    | "lock"
    | "locked"
    | "conflict"
    | "leftover"
    | "dropped"
    | "updated"
    | "reload-failed";
  text: string;
  /** Whether it stands in the way of saving, or of the newest version. */
  problem: boolean;
  actions: { action: NoticeAction; label: string }[];
}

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
  localUnreadable,
  requestedProjectId,
  onlyInThisTab,
  now,
}: {
  status: SyncStatus;
  loading: LoadingState;
  /** Whether unsaved work on this computer is what could not be loaded. */
  localUnreadable: boolean;
  /** The project the page was asked for, before the load of it starts. */
  requestedProjectId: string | null;
  /** Whether no copy of the unsaved edits could be written. */
  onlyInThisTab: boolean;
  now: Date;
}): SyncView {
  if (loading === "saving-current") return { kind: "switching" };
  if (loading === "error") {
    const why = localUnreadable
      ? ": this computer may hold unsaved work of it, which cannot be read"
      : "";
    return {
      kind: "load-failed",
      text: `This project could not be loaded${why}. Changes here will not be saved.`,
      canOpenServer: localUnreadable,
    };
  }
  if (loading !== "idle" && loading !== "loaded") return { kind: "loading" };
  if (status.projectId === null) {
    return requestedProjectId !== null && loading === "idle"
      ? { kind: "loading" }
      : { kind: "no-project" };
  }
  // Then a notice says what the save waits for.
  const waits =
    status.lock !== null ||
    status.state === "conflict" ||
    status.failure?.kind === "locked";
  if (waits && status.hasUnsavedEdits) {
    return { kind: "unsaved", text: "Not saved yet" };
  }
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
      kept:
        status.keptLocally || onlyInThisTab ? keptText(!onlyInThisTab) : null,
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

/**
 * The notices that are due now. They share one line with the save line, so one
 * that can wait does so until the more urgent one is dealt with.
 */
export function describeNotices(
  status: SyncStatus,
  onlyInThisTab: boolean,
  now: Date
): SyncNotice[] {
  const { lock, dropped, updatedElsewhereAt } = status;
  const orOnlyHere = (text: string) => (onlyInThisTab ? keptText(false) : text);
  const waits = orOnlyHere(
    "Your edits are saved when it ends, or you are asked."
  );
  if (lock) {
    const what =
      lock.operation === "import_states"
        ? "An import is running"
        : "Another change is running";
    return [
      {
        id: "lock",
        text: `${what} until about ${savedTime(lock.expiresAt, now)}. ` + waits,
        problem: true,
        actions: [],
      },
    ];
  }
  if (status.state === "conflict") {
    return [
      {
        id: "conflict",
        problem: true,
        ...(status.unownedWork
          ? {
              text: "This computer has work saved under this project's name.",
              actions: [
                { action: "keep-mine", label: "Use it" },
                { action: "load-other", label: "Keep the server's version" },
              ],
            }
          : {
              text: `Changed elsewhere. ${orOnlyHere("The version you do not choose is kept.")}`,
              actions: [
                { action: "keep-mine", label: "Keep mine" },
                { action: "load-other", label: "Load the other version" },
              ],
            }),
      },
    ];
  }
  if (status.failure && status.hasUnsavedEdits) {
    if (status.failure.kind !== "locked") return [];
    return [
      {
        id: "locked",
        text: `Someone else has locked this project. ${waits}`,
        problem: true,
        actions: [{ action: "try-again", label: "Try again" }],
      },
    ];
  }
  if (status.reloadFailed) {
    return [
      {
        id: "reload-failed",
        text: "Changed elsewhere. The newer version could not be loaded.",
        problem: true,
        actions: [{ action: "check-again", label: "Try again" }],
      },
    ];
  }
  if (status.leftoverWork) {
    return [
      {
        id: "leftover",
        text: "Another tab left unsaved work in this project.",
        problem: false,
        actions: [
          { action: "use-leftover", label: "Use it" },
          { action: "keep-current", label: "Keep the current version" },
        ],
      },
    ];
  }
  const notices: SyncNotice[] = [];
  if (updatedElsewhereAt) {
    notices.push({
      id: "updated",
      text: `Updated: changed elsewhere at ${savedTime(updatedElsewhereAt, now)}`,
      problem: false,
      actions: [],
    });
  }
  if (dropped) {
    notices.push({
      id: "dropped",
      text: `${dropped.whose === "mine" ? "Your" : "The other"} version is kept here. Only the newest ${KEPT_PER_PROJECT} are.`,
      problem: false,
      actions: [
        { action: "restore", label: "Restore" },
        { action: "delete-kept", label: "Delete it" },
      ],
    });
  }
  return notices;
}
