/**
 * Gives the focus to what has come when the element that had it has left the
 * page. Otherwise it would fall to the body, and the keyboard would start at
 * the top. A focus that the reader has moved meanwhile stays where it is.
 */
export function passFocusOn(target: () => HTMLElement | null) {
  // What has come is in the page only when React has finished this change.
  queueMicrotask(() => {
    if (document.activeElement !== document.body) return;
    const element = target();
    if (element === null) return;
    // A heading takes the focus only with it; a button does without.
    if (element.tabIndex < 0 && !element.hasAttribute("tabindex"))
      element.tabIndex = -1;
    element.focus();
  });
}
