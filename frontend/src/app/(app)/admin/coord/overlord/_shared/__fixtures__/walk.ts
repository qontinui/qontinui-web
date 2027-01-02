/**
 * What a person can do on a page, found by the marks of its controls and by
 * pressing them, so that a new button needs no new test. For tests only.
 */

import { act, fireEvent } from "@testing-library/react";
import { NAVIGATION_ONLY_ATTRIBUTE } from "@/components/console";

const LINK_TO_A_FORM = 'a[href*="add="]';
/** A control without the mark changes more than what is shown. */
const CHANGING = [
  ...["button", "input", "select", "textarea"].map(
    (control) => `${control}:not([${NAVIGATION_ONLY_ATTRIBUTE}])`
  ),
  LINK_TO_A_FORM,
].join();

const nameOf = (control: Element): string =>
  control.getAttribute("data-testid") ??
  control.getAttribute("aria-label") ??
  control.textContent;

/** What the page asked coord for is there a moment later. */
export const settled = () =>
  act(() => new Promise<void>((done) => setTimeout(done, 5)));

/** The controls in sight that change something, and the links to a form. */
export const changing = (): string[] =>
  [...document.querySelectorAll(CHANGING)].map(nameOf);

/**
 * Presses every button once, also those that appear meanwhile, and gives their
 * names. It fails as soon as one in sight changes something, and when one leads
 * to a form: by its address, or by the controls of the form.
 */
export async function pressAll(): Promise<string[]> {
  const pressed = new Map<string, string>();
  const keyOf = (button: Element) =>
    `${button.closest("li")?.id} ${nameOf(button)}`;
  for (;;) {
    const found = changing();
    if (found.length > 0) throw new Error(`Changes something: ${found}`);
    // From the end: first what the last press brought, then the other lists.
    const next = [...document.querySelectorAll("button:enabled")]
      .reverse()
      .find((button) => !pressed.has(keyOf(button)));
    if (!next) return [...pressed.values()];
    pressed.set(keyOf(next), nameOf(next));
    fireEvent.click(next);
    if (window.location.search.includes("add="))
      throw new Error(`Leads to a form: ${nameOf(next)}`);
    await settled();
  }
}

/** All that `part` says, without its buttons and its links to a form. */
export function textOf(part: HTMLElement): string {
  const copy = part.cloneNode(true) as HTMLElement;
  copy
    .querySelectorAll(`button, ${LINK_TO_A_FORM}`)
    .forEach((control) => control.remove());
  return copy.textContent;
}

/** The boxes in `part` that hold nothing and still take their place. */
export const emptyBoxes = (part: HTMLElement): string[] =>
  [...part.children]
    .filter((box) => !box.textContent && !box.matches(".empty\\:hidden:empty"))
    .map((box) => box.outerHTML);
