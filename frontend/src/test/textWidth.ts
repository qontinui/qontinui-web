import { vi } from "vitest";

/**
 * jsdom measures no text: there, everything fits. After this, no text does,
 * until the mocks are restored.
 */
export function textIsWiderThanItsPlace() {
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(1000);
}
