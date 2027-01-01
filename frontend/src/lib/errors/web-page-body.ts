/**
 * What an error message says when the body of a failed answer is a web page.
 * It starts with `<` on purpose: readers that turn a body into a sentence
 * (`plainSentence`) refuse such a body and say the status instead.
 */
export const WEB_PAGE_BODY = "<a web page instead of an answer>";

/**
 * The body of a failed answer, fit for an error message. A gateway in front of
 * the backend answers a timeout with its whole web page, and pages print these
 * messages. Every other body comes back unchanged.
 */
export function withoutWebPage(body: string): string {
  return /^\s*<(!doctype\s+html|html)[\s>]/i.test(body) ? WEB_PAGE_BODY : body;
}
