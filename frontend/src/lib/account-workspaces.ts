/**
 * What the "Your workspaces" section says about each workspace and computer.
 * Pure: the component renders these, and the tests read them.
 */

import {
  accountWorkspacesErrorCode,
  type AccountWorkspace,
  type AccountWorkspaceDevice,
} from "@/lib/api/operations/accountWorkspaces";
import { httpStatusOf } from "@/components/admin/coord/httpStatus";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** `value` when a person could read it as a name. */
function readable(value: string | null): string | null {
  const text = value?.trim();
  return text && !UUID.test(text) ? text : null;
}

/** The workspace's name. Never an id. */
export function workspaceName(w: AccountWorkspace): string {
  return readable(w.display_name) ?? readable(w.slug) ?? "Unnamed workspace";
}

/**
 * The workspace's short name, when it adds something to {@link workspaceName}.
 * Display names are free text and need not be unique; short names are, so this
 * tells a familiar workspace from another one calling itself the same.
 */
export function workspaceShortName(w: AccountWorkspace): string | null {
  const slug = readable(w.slug);
  return slug !== null && slug !== workspaceName(w) ? slug : null;
}

/** Name and short name together, for places that must tell twins apart. */
export function workspaceLabel(w: AccountWorkspace): string {
  const shortName = workspaceShortName(w);
  return shortName ? `${workspaceName(w)} (${shortName})` : workspaceName(w);
}

/** Waiting for the user's yes: a new workspace, or a yes that expired. */
export function needsAnswer(w: AccountWorkspace): boolean {
  return w.state === "awaiting_acceptance" || w.state === "lapsed";
}

/** Whether the workspace can reach any of the user's computers right now. */
export function hasConnected(w: AccountWorkspace): boolean {
  return w.devices.some((d) => d.connected);
}

/** Waiting for an answer, with nothing connected: a no only keeps it that way. */
export function canDecline(w: AccountWorkspace): boolean {
  return needsAnswer(w) && !hasConnected(w);
}

/** Those waiting for an answer first, then those that may be in use, then the rest. */
export function sortWorkspaces(
  workspaces: readonly AccountWorkspace[]
): AccountWorkspace[] {
  const rank = (w: AccountWorkspace) =>
    needsAnswer(w)
      ? 0
      : w.state === "live" || w.state === "membership_ended"
        ? 1
        : 2;
  return [...workspaces].sort(
    (a, b) =>
      rank(a) - rank(b) || workspaceName(a).localeCompare(workspaceName(b))
  );
}

/**
 * The user's choice covers this computer, and it is not connected. When it
 * will connect is not known here, so nothing says it will.
 */
export function allowedNotConnected(
  w: AccountWorkspace,
  d: AccountWorkspaceDevice
): boolean {
  return (
    w.state === "live" && !d.connected && d.bindable && d.autobind === "account"
  );
}

export interface DeviceStanding {
  kind: "connected" | "allowed" | "off" | "unknown";
  text: string;
  /** Why it is left out, to follow its name in a sentence. */
  reason?: string;
}

const UNBOUND_REASONS: Record<string, Omit<DeviceStanding, "kind">> = {
  operator_unbind: {
    text: "Removed by an operator",
    reason: "removed by an operator",
  },
  owner_declined: {
    text: "Declined on that computer",
    reason: "declined on that computer",
  },
  owner_withdrew: {
    // Said of every computer, whether or not it was connected at the time.
    text: "You turned this workspace off",
    reason: "you turned this workspace off",
  },
};

/** Where one computer stands in one workspace. */
export function deviceStanding(
  w: AccountWorkspace,
  d: AccountWorkspaceDevice
): DeviceStanding {
  if (d.connected) return { kind: "connected", text: "Connected" };
  if (d.unbound_reason !== null) {
    const known = UNBOUND_REASONS[d.unbound_reason];
    return known
      ? { kind: "off", ...known }
      : {
          kind: "unknown",
          text: "Disconnected, reason unknown",
          reason: "reason unknown",
        };
  }
  if (!d.paired) {
    return {
      kind: "off",
      text: "Not signed in to your account",
      reason: "not signed in to your account",
    };
  }
  if (d.autobind === "off") {
    return {
      kind: "off",
      text: "Automatic connection is off on this computer",
      reason: "automatic connection is off on it",
    };
  }
  if (allowedNotConnected(w, d)) {
    return { kind: "allowed", text: "Allowed, not connected yet" };
  }
  // A workspace in use, with nothing said about why this computer is out.
  if (w.state === "live") {
    return {
      kind: "unknown",
      text: "Not connected, reason unknown",
      reason: "reason unknown",
    };
  }
  return { kind: "off", text: "Not connected" };
}

/** "a", "a and b", "a, b and c". */
export function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * The names of `ids` among a workspace's computers. An id the page has no name
 * for (a computer since signed out) is counted, never printed.
 */
export function deviceNames(
  w: AccountWorkspace,
  ids: readonly string[]
): string[] {
  const known = ids.flatMap(
    (id) => w.devices.find((d) => d.device_id === id)?.name ?? []
  );
  const rest = ids.length - known.length;
  if (rest === 0) return known;
  const noun = rest === 1 ? "computer" : "computers";
  return [
    ...known,
    known.length > 0 ? `${rest} other ${noun}` : `${rest} ${noun}`,
  ];
}

const SIGN_IN_AGAIN =
  "Sign out, sign in again as yourself, and then try again.";

/**
 * A 401. The service answers it for an expired sign-in, but also when it could
 * not look the account up, where signing in again would not help.
 */
const SIGN_IN_UNCONFIRMED =
  "Your sign-in could not be confirmed. Try again in a moment, or sign in again.";

/** Why the list could not be read, and what to do. */
export function readFailureText(err: unknown): string {
  switch (accountWorkspacesErrorCode(err)) {
    case "account_consent_route_missing":
      return "This page is newer than the service behind it. Try again later.";
    case "account_credential_required":
    case "operator_principal_required":
      return `This sign-in cannot show them. ${SIGN_IN_AGAIN}`;
  }
  return httpStatusOf(err) === 401
    ? SIGN_IN_UNCONFIRMED
    : "Something went wrong while loading them.";
}

/** Why a choice was not saved. Only for a write that certainly changed nothing. */
export function refusalText(err: unknown): string {
  switch (accountWorkspacesErrorCode(err)) {
    case "account_credential_required":
    case "operator_principal_required":
    case "non_interactive_write_forbidden":
      return `Nothing was changed. This sign-in cannot make this choice. ${SIGN_IN_AGAIN}`;
    case "tenant_membership_required":
      return "Nothing was changed. You are no longer a member of this workspace.";
    case "membership_start_unknown":
      return "Nothing was changed. You have no role in this workspace yet. Ask one of its administrators to give you one.";
    case "membership_changed":
      return "Nothing was changed. Your role in this workspace changed at the same moment. Try again.";
    case "account_consent_route_missing":
      return "Nothing was changed. This is not available yet. Try again later.";
  }
  return httpStatusOf(err) === 401
    ? `Nothing was changed. ${SIGN_IN_UNCONFIRMED}`
    : "Nothing was changed. The choice could not be saved. Try again.";
}
