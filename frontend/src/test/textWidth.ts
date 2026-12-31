import { vi } from "vitest";

/**
 * jsdom measures no text: there, everything fits. After this, text that is
 * clamped to its lines, or truncated to one, does not, until the mocks are
 * restored. Text that is shown whole always fits, as in a browser. A test may
 * change what it gets back, as a new width of the page does.
 */
export function textIsWiderThanItsPlace(
  isCut = { lines: true, sentence: false }
) {
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(
    function (this: Element) {
      return isCut.lines && this.matches(".line-clamp-2") ? 1000 : 0;
    }
  );
  vi.spyOn(Element.prototype, "scrollWidth", "get").mockImplementation(
    function (this: Element) {
      return isCut.sentence && this.matches(".truncate") ? 1000 : 0;
    }
  );
  return isCut;
}
