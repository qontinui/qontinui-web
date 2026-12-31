/** What a person is told when their sign-in was not checked, only not refused. */
export const SIGN_IN_UNCHECKED_MESSAGE =
  "We could not check your sign-in. Try again in a few seconds.";

/** What a person is told when the backend refused the sign-in they completed. */
export const SIGN_IN_REFUSED_MESSAGE =
  "Your sign-in was not accepted. Please try again.";

/**
 * Whether an error body says the backend could not check the sign-in (its
 * Cognito keys were unreadable), as opposed to any other 503.
 */
export function isSignInUncheckedBody(body: string): boolean {
  return body.includes("cognito_sign_in_unavailable");
}

/** Longest wait a `Retry-After` can ask the boot gate for. */
const MAX_RETRY_AFTER_MS = 30_000;

/**
 * A `/users/me` answer that was not a success. Carries the status, so a caller
 * decides on it and never on the message, which embeds the response body.
 */
export class UserFetchError extends Error {
  constructor(
    readonly status: number,
    body: string,
    /** The answer's `Retry-After`, or 0 when it named none. */
    readonly retryAfterMs = 0
  ) {
    super(`Failed to get user info: ${status} - ${body}`);
    this.name = "UserFetchError";
  }

  /** The server checked the credentials and refused them. */
  get isRefusal(): boolean {
    return this.status === 401 || this.status === 403;
  }
}

/** `Retry-After` (seconds or an HTTP date) in ms, bounded; 0 when unusable. */
export function retryAfterMs(header: string | null): number {
  if (!header) return 0;
  const ms = /^\s*\d+\s*$/.test(header)
    ? Number(header) * 1000
    : Date.parse(header) - Date.now();
  return Number.isNaN(ms) ? 0 : Math.min(Math.max(ms, 0), MAX_RETRY_AFTER_MS);
}
