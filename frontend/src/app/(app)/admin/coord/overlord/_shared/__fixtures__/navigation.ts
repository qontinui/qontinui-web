/**
 * The address as Next hands it on: `useSearchParams` follows a call of
 * `history.replaceState`, unless its state carries the router's own mark. For
 * tests only.
 */

import { useSyncExternalStore } from "react";

let search = "";
const readers = new Set<() => void>();
const replace = window.history.replaceState.bind(window.history);

window.history.replaceState = (state, unused, url) => {
  replace({ ...state, __NA: true }, unused, url);
  if (state?.__NA) return;
  search = window.location.search;
  readers.forEach((read) => read());
};

/** The next page that is drawn has this address. */
export function arriveAt(url: string): void {
  replace({ __NA: true }, "", url);
  search = window.location.search;
}

/** Does the browser ask before this page is left? */
export function asksBeforeYouLeave(): boolean {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

function subscribe(read: () => void) {
  readers.add(read);
  return () => void readers.delete(read);
}

export const navigation = {
  useSearchParams: () =>
    new URLSearchParams(useSyncExternalStore(subscribe, () => search)),
};
