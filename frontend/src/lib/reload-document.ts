/** Reload the current document. Its own module so tests can mock the reload. */
export function reloadDocument(): void {
  window.location.reload();
}
