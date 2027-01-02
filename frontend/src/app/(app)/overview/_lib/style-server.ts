/** The backend's style routes, for tests: `window.fetch` answered per path
 *  below `/api/v1/overview`, with every request recorded. */

import { vi } from "vitest";

export type Answer = Response | object;
/** An answer, or several given one after another; the last one stays. */
export type Answers = Record<string, Answer | Answer[]>;

/** As the backend's error handler writes it: the fields at the top level. */
export function refusal(
  status: number,
  error: string,
  more: { reason?: string; retry_after_seconds?: number } = {}
): Response {
  return new Response(
    JSON.stringify({
      error,
      message: "raw words",
      ...more,
      timestamp: 1798848617.13,
      path: "http://localhost/api/v1/overview/style",
    }),
    { status, headers: { "Content-Type": "application/json" } }
  );
}

/** From the text itself: jsdom's `Blob` is not the one `Response` reads. */
export const file = (body: string, type: string): Response =>
  new Response(body, { headers: { "Content-Type": type } });

export function serveStyle(answers: Answers) {
  const asked: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        "http://localhost"
      );
      const path = url.pathname.replace("/api/v1/overview", "");
      asked.push(path);
      const given = answers[path];
      const answer = Array.isArray(given)
        ? given.length > 1
          ? given.shift()
          : given[0]
        : given;
      if (answer === undefined) throw new TypeError("Failed to fetch");
      return answer instanceof Response
        ? answer.clone()
        : new Response(JSON.stringify(answer), {
            headers: { "Content-Type": "application/json" },
          });
    })
  );
  return { asked, answers };
}

/** Everything is on screen at once: jsdom lays nothing out. */
export function stubOnScreen() {
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private readonly tell: IntersectionObserverCallback) {}
      observe(target: Element) {
        this.tell(
          [{ isIntersecting: true, target } as IntersectionObserverEntry],
          this as unknown as IntersectionObserver
        );
      }
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    }
  );
}
