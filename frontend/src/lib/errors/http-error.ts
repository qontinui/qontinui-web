/**
 * The typed rejection of the site's HTTP client.
 */

import { REFUSAL_ORIGIN_HEADER, REQUEST_ID_HEADER } from "./response-headers";

/**
 * Responses and thrown errors that settled a request the HTTP client had
 * already sent more than once. Kept beside the objects rather than on them,
 * because a `Response` and a `TypeError` from `fetch` have no field for it.
 */
const repeatedOutcomes = new WeakSet<object>();

/** Record that the HTTP client repeated the request `outcome` settled. */
export function markAlreadyRepeated(outcome: unknown): void {
  if (typeof outcome === "object" && outcome !== null) {
    repeatedOutcomes.add(outcome);
  }
}

/** Whether the HTTP client already repeated the request `outcome` settled. */
export function wasAlreadyRepeated(outcome: unknown): boolean {
  if (outcome instanceof HttpError) return outcome.alreadyRepeated;
  return (
    typeof outcome === "object" &&
    outcome !== null &&
    repeatedOutcomes.has(outcome)
  );
}

export interface HttpErrorFacts {
  status: number;
  /** The backend's `X-Request-ID`, or `null` when the answer had none. */
  requestId: string | null;
  /**
   * Who answered, from the refusal-origin header (`"web"`: the web backend
   * itself; `"runner"`: the runner, through the runner proxy). `null` means
   * unknown, never "somebody else".
   */
  answeredBy: string | null;
  /** The HTTP client already sent this request more than once. */
  alreadyRepeated: boolean;
}

/**
 * A non-2xx answer. The message is exactly
 * `<METHOD> <url> failed: <status> - <body>`: `httpStatusOf` / `httpBodyOf`
 * (`components/admin/coord/httpStatus.ts`) and other readers parse that text.
 *
 * Not `BackendError` (`./backend-error-message`), whose message is the rendered
 * sentence.
 */
export class HttpError extends Error implements HttpErrorFacts {
  readonly status: number;
  readonly requestId: string | null;
  readonly answeredBy: string | null;
  readonly alreadyRepeated: boolean;

  /** `request` is the call's `<METHOD> <url>`. */
  constructor(request: string, body: string, facts: HttpErrorFacts) {
    super(`${request} failed: ${facts.status} - ${body}`);
    this.name = "HttpError";
    this.status = facts.status;
    this.requestId = facts.requestId;
    this.answeredBy = facts.answeredBy;
    this.alreadyRepeated = facts.alreadyRepeated;
  }
}

/** The {@link HttpError} for a non-2xx `response`. Consumes the body. */
export async function httpErrorFrom(
  response: Response,
  request: string
): Promise<HttpError> {
  const body = await response.text().catch(() => "Unknown error");
  // A stand-in response may have no headers; the facts are then unknown.
  const header = (name: string) => response.headers?.get(name) ?? null;
  return new HttpError(request, body, {
    status: response.status,
    requestId: header(REQUEST_ID_HEADER),
    answeredBy: header(REFUSAL_ORIGIN_HEADER),
    alreadyRepeated: wasAlreadyRepeated(response),
  });
}
