/** You are writing in a field that is not part of `element`: the focus stays there. */
export function writesOutside(element: HTMLElement | null): boolean {
  const active = document.activeElement;
  return (
    (active instanceof HTMLInputElement ||
      active instanceof HTMLTextAreaElement) &&
    !element?.contains(active)
  );
}
