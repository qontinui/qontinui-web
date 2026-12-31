/**
 * One save of a project's configuration, and why it failed.
 */

import {
  httpClient,
  projectService,
  tokenManager,
} from "@/services/service-factory";
import { ApiConfig } from "@/services/api-config";
import { NO_CONNECTION_MESSAGE } from "@/services/http-client";
import type { components } from "@/lib/api-client/generated-types";
import { readBackendError } from "@/lib/errors/backend-error-message";
import type { Configuration } from "./local-copy";
import type { ActiveLock } from "./sync-websocket";

export type SaveFailureKind =
  | "offline"
  | "signed_out"
  | "locked"
  /** The server answered with a fault of its own. */
  | "server"
  /** No answer came back, so the save may or may not have landed. */
  | "unreachable"
  | "refused";

export interface SaveFailure {
  kind: SaveFailureKind;
  /** The reason in words, to read after "Not saved: ". No final full stop. */
  reason: string;
}

const REASONS: Record<Exclude<SaveFailureKind, "refused">, string> = {
  offline: "you are offline",
  signed_out: "you are signed out",
  locked: "someone else has locked this project",
  server: "the server had a problem",
  unreachable: "the server did not answer",
};

const saveFailure = (
  kind: Exclude<SaveFailureKind, "refused">
): SaveFailure => ({ kind, reason: REASONS[kind] });

/** Everything one save sends, taken together when the save starts. */
export interface SaveRequest {
  projectId: string;
  configuration: Configuration;
  expectedVersion: number;
}

export type SaveResult =
  | { outcome: "saved"; version: number }
  /** Refused because the server's version is not the expected one. */
  | { outcome: "conflict"; serverVersion: number | null }
  | { outcome: "failed"; failure: SaveFailure };

const failed = (failure: SaveFailure): SaveResult => ({
  outcome: "failed",
  failure,
});

/** The version a 409 names. The API spreads its detail at the top level. */
async function conflictVersion(response: Response): Promise<number | null> {
  try {
    const body = (await response.json()) as {
      current_version?: unknown;
      detail?: { current_version?: unknown };
    };
    const version = body.current_version ?? body.detail?.current_version;
    return typeof version === "number" ? version : null;
  } catch {
    return null;
  }
}

export function projectUrl({
  projectId,
  expectedVersion,
}: SaveRequest): string {
  return `${ApiConfig.API_BASE_URL}/api/v1/projects/${projectId}?expected_version=${expectedVersion}`;
}

/** Send one save. Never rejects: every way to fail is a result. */
export async function saveProject(request: SaveRequest): Promise<SaveResult> {
  let response: Response;
  try {
    response = await httpClient.fetch(projectUrl(request), {
      method: "PUT",
      body: JSON.stringify({ configuration: request.configuration }),
      // The coordinator retries, so that what it shows is what happens.
      maxRetries: 0,
    });
  } catch (error) {
    const offline =
      error instanceof Error && error.message === NO_CONNECTION_MESSAGE;
    return failed(saveFailure(offline ? "offline" : "unreachable"));
  }

  if (response.ok) {
    try {
      const { version } = (await response.json()) as { version?: unknown };
      if (typeof version === "number") return { outcome: "saved", version };
    } catch {
      // Falls through: saved, perhaps, but at a version nobody can name.
    }
    return failed(saveFailure("unreachable"));
  }
  if (response.status === 409) {
    return {
      outcome: "conflict",
      serverVersion: await conflictVersion(response),
    };
  }
  if (
    response.status === 401 ||
    (response.status === 403 && !tokenManager.getAccessToken())
  ) {
    return failed(saveFailure("signed_out"));
  }
  if (response.status === 423) return failed(saveFailure("locked"));
  if (response.status >= 500 || response.status === 429) {
    return failed(saveFailure("server"));
  }
  const { sentence } = await readBackendError(response);
  return failed({
    kind: "refused",
    reason: `the server refused it (${sentence.replace(/[.\s]+$/, "")})`,
  });
}

export interface ServerProject {
  version: number;
  configuration: Configuration | null;
}

/** What the server holds now; null when it cannot be read. */
export async function fetchServerProject(
  projectId: string
): Promise<ServerProject | null> {
  try {
    const { version, configuration } =
      await projectService.getProject(projectId);
    return { version, configuration: configuration ?? null };
  } catch {
    return null;
  }
}

/** The lock on the project now, null without one; undefined when unreadable. */
export async function fetchActiveLock(
  projectId: string
): Promise<ActiveLock | "no-project" | null | undefined> {
  try {
    const response = await httpClient.fetch(
      `${ApiConfig.API_BASE_URL}/api/v1/projects/${projectId}/sync-lock`,
      // The coordinator asks again.
      { maxRetries: 0 }
    );
    if (response.status === 403 || response.status === 404) return "no-project";
    if (!response.ok) return undefined;
    const lock = (await response.json()) as
      | components["schemas"]["ActiveLockInfo"]
      | null;
    return (
      lock && {
        lockId: lock.lock_id,
        operation: lock.operation,
        expiresAt: lock.expires_at,
      }
    );
  } catch {
    return undefined;
  }
}
