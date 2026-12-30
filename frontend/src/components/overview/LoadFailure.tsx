/**
 * How an overview page or a test run page says a read failed. The reader is a
 * business leader or runs an automation, so the first line is a plain sentence
 * about what is missing and what to do; the raw error (status code, proxy body)
 * is kept, folded away, for whoever they forward the screen to.
 */

import {
  NO_CONNECTION_MESSAGE,
  REQUEST_TIMEOUT_MESSAGE,
} from "@/services/http-client";

/** What browsers say when a request got no answer that the page may read, as
 *  from a service that is down. */
const NO_ANSWER_MESSAGES = [
  "Failed to fetch",
  "NetworkError when attempting to fetch resource.",
  "Load failed",
];

/** A plain-language cause for the common failure shapes `httpClient`
 *  reports (`"<METHOD> <path> failed: <status> - <body>"`). A caller holding
 *  the answer's status passes it: a `ResourceError`'s message is the server's
 *  own sentence and names no status. `forbidden` is said of a 403 about
 *  something other than one project's information. */
export function describeFailure(
  message: string,
  httpStatus?: number,
  forbidden = "Your account doesn't have access to this project's information."
): string {
  if (message === NO_CONNECTION_MESSAGE)
    return "This device has no internet connection. Check the connection, then try again.";
  if (message === REQUEST_TIMEOUT_MESSAGE)
    return "The service took too long to answer. It may be starting up. Try again in a minute.";
  const status =
    httpStatus !== undefined
      ? String(httpStatus)
      : /failed: (\d{3})\b/.exec(message)?.[1];
  if (status === "401")
    return "Your session has expired. Sign in again to see it.";
  if (status === "403") return forbidden;
  if (status === "422")
    return "The service refused the request. This is a fault in Qontinui, not in your data.";
  if (status?.startsWith("5") || NO_ANSWER_MESSAGES.includes(message))
    return "The service that holds this information isn't responding right now. Try again in a few minutes.";
  return "Something went wrong while loading it. Try again in a few minutes.";
}

export function LoadFailure({
  what,
  message,
  forbidden,
  uiBridgeId,
  announce = true,
  announcement = 0,
}: {
  /** What could not be loaded, e.g. "the project's description". */
  what: string;
  /** The raw error message. */
  message: string;
  /** Said of a 403, where it is not about one project's information. */
  forbidden?: string;
  uiBridgeId?: string;
  /**
   * Interrupt a screen reader (`role="alert"`). Page-level failures do;
   * per-section ones pass false so several failures are not announced one
   * after another.
   */
  announce?: boolean;
  /** A new number has the two sentences announced again. */
  announcement?: number;
}) {
  return (
    <div
      className="border-l-2 border-destructive pl-4"
      data-ui-bridge-id={uiBridgeId}
    >
      {/* The key makes a new alert. The details stay out of it: they keep the
          focus and stay open. */}
      <div key={announcement} role={announce ? "alert" : "status"}>
        <p className="text-[15px] leading-relaxed text-foreground">
          Couldn&rsquo;t load {what}.
        </p>
        <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
          {describeFailure(message, undefined, forbidden)}
        </p>
      </div>
      <details className="mt-2 text-xs text-muted-foreground">
        <summary className="inline-block cursor-pointer select-none rounded-sm py-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          Technical details
        </summary>
        <p className="mt-1 break-all font-mono">{message}</p>
      </details>
    </div>
  );
}
