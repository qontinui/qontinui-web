/**
 * What the "Your workspaces" section says after a choice. Pure.
 *
 * A notice is a statement about the list as it was read right after the
 * choice, so it carries what it was based on and is dropped once that changes.
 */

import {
  deviceNames,
  deviceStanding,
  hasConnected,
  joinNames,
  refusalText,
  workspaceName,
} from "@/lib/account-workspaces";
import {
  accountWorkspacesErrorCode,
  type AccountWorkspace,
  type AccountWorkspaceWrite,
} from "@/lib/api/operations/accountWorkspaces";

export interface NoticeText {
  tone: "success" | "warning" | "failure";
  text: string;
}

export interface Notice extends NoticeText {
  /** Name to show when the workspace is no longer in the list. */
  label: string;
  /** The {@link workspaceBasis} this was written from. */
  basis: string;
  /** Set when no list could be read: any later read outdates the notice. */
  unreadSince?: number;
}

/** Everything a notice may be about: the state, and each computer's standing. */
export function workspaceBasis(w: AccountWorkspace | undefined): string {
  if (!w) return "not in the list";
  return JSON.stringify([
    w.state,
    ...w.devices.map((d) => [d.device_id, deviceStanding(w, d).text]).sort(),
  ]);
}

export function noticeIsCurrent(
  notice: Notice,
  row: AccountWorkspace | undefined,
  dataUpdatedAt: number
): boolean {
  if (notice.unreadSince !== undefined && dataUpdatedAt > notice.unreadSince) {
    return false;
  }
  return notice.basis === workspaceBasis(row);
}

/** `read: false` when the list could not be read again after the choice. */
export type Reread =
  | { read: true; row: AccountWorkspace | undefined }
  | { read: false };

/** A saved yes: which computers it covers, from the list as read afterwards. */
export function acceptedNotice(name: string, reread: Reread): NoticeText {
  if (!reread.read) {
    return {
      tone: "warning",
      text: "Your choice was saved, but we could not read the list again to show which computers it covers.",
    };
  }
  const { row } = reread;
  if (row?.state !== "live") {
    return {
      tone: "warning",
      text: row
        ? "Your choice was saved, but this workspace has changed since."
        : "Your choice was saved, but this workspace is no longer in your list.",
    };
  }
  if (row.devices.length === 0) {
    return {
      tone: "success",
      text: `${name} is now allowed to use your computers. None is signed in to your account yet. This will cover the ones you add.`,
    };
  }
  const allowed: string[] = [];
  const excluded: string[] = [];
  for (const d of row.devices) {
    const { kind, reason } = deviceStanding(row, d);
    if (kind === "connected" || kind === "allowed") allowed.push(d.name);
    else excluded.push(`${d.name} (${reason})`);
  }
  const left =
    excluded.length > 0 ? `Not included: ${joinNames(excluded)}.` : "";
  return allowed.length > 0
    ? {
        tone: "success",
        text: `${name} is now allowed to use ${joinNames(allowed)}. ${left}`.trim(),
      }
    : {
        tone: "warning",
        text: `Your choice was saved, but it covers none of your computers right now. ${left}`,
      };
}

/** Tokens already handed out outlive the withdraw. */
export const ACCESS_ENDS =
  "Access already given to a computer can take up to 4 hours to end.";

/** `w` is the workspace as the dialog last showed it. */
export function withdrawnNotice(
  w: AccountWorkspace,
  write: AccountWorkspaceWrite
): NoticeText {
  const name = workspaceName(w);
  // Coord names only the computers whose own link it removed. One that was
  // connected through its home alone is cut off all the same.
  const cut = w.devices
    .filter((d) => d.connected)
    .map((d) => d.device_id)
    .filter((id) => !write.still_home_device_ids.includes(id));
  const gone = deviceNames(w, [
    ...new Set([...write.unbound_device_ids, ...cut]),
  ]);
  const stays = deviceNames(w, write.still_home_device_ids);
  const text = [`${name} is no longer allowed to use your computers.`];
  if (gone.length > 0) text.push(`Disconnected: ${joinNames(gone)}.`);
  if (gone.length === 0 && stays.length === 0) {
    text.push("None of them was connected.");
  } else {
    text.push(ACCESS_ENDS);
  }
  if (stays.length === 0) return { tone: "success", text: text.join(" ") };
  text.push(
    `Still listed in ${name}: ${joinNames(stays)}, because it is the only workspace ${
      write.still_home_device_ids.length === 1
        ? "that computer has"
        : "they have"
    }.`
  );
  return { tone: "warning", text: text.join(" ") };
}

/** A choice that certainly changed nothing. */
export function refusedNotice(accepted: boolean, err: unknown): NoticeText {
  // Refused to a former member only when there is nothing left to stop.
  return !accepted &&
    accountWorkspacesErrorCode(err) === "tenant_membership_required"
    ? {
        tone: "success",
        text: "There was nothing left to stop. You are no longer a member of this workspace, and it is not connected to your computers.",
      }
    : { tone: "failure", text: refusalText(err) };
}

/**
 * Whether the list shows the choice in effect.
 *
 * A withdraw is recognised by what it does. The state alone cannot say: a
 * workspace never accepted has no yes to take back, and reads the same after.
 * One the user is no longer a member of is listed only while there is something
 * left to stop, so for a withdraw its absence is the answer. A yes that expired
 * is still on record until it is taken back.
 */
export function showsChoice(
  accepted: boolean,
  row: AccountWorkspace | undefined
): boolean {
  if (accepted) return row?.state === "live";
  if (!row) return true;
  return (
    row.state !== "live" &&
    row.state !== "membership_ended" &&
    (row.accepted_at === null || row.withdrawn_at !== null) &&
    !hasConnected(row)
  );
}

/** What later reads show about a write whose answer never arrived. */
export function lostAnswerNotice(
  accepted: boolean,
  reread: Reread
): NoticeText {
  const lost = "We did not get an answer";
  if (!reread.read) {
    return {
      tone: "warning",
      text: `${lost}, so we cannot tell whether your choice was saved. Refresh the list before you try again.`,
    };
  }
  if (!reread.row && !accepted) {
    return {
      tone: "success",
      text: `${lost}, so we checked again: this workspace is no longer connected to your computers.`,
    };
  }
  if (!reread.row) {
    return {
      tone: "warning",
      text: `${lost}, and this workspace is no longer in your list, so we cannot tell whether your choice was saved.`,
    };
  }
  return showsChoice(accepted, reread.row)
    ? {
        tone: "success",
        text: `${lost}, so we checked again: your choice was saved.`,
      }
    : {
        tone: "warning",
        text: `${lost}, so we checked again: your choice is not saved so far. Try again in a moment.`,
      };
}
