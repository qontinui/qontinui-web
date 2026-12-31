"use client";

import { useContext, useEffect, useMemo, useRef } from "react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";

/**
 * Warn before the page is left with unsaved work, by every route a reader
 * leaves by:
 *
 * - close/reload — the browser's own prompt (it writes its own words);
 * - an in-app link — a confirm, since the App Router never unloads the page
 *   and so the browser does not prompt;
 * - `router.push` and `router.replace`, from a button or a menu — the same
 *   confirm, from the router that `useGuardedRouter` gives the app's tree;
 * - the browser's back button — a `popstate` cannot be cancelled, so while
 *   any guard is armed the page sits one history entry deep (a copy of the
 *   current entry, marked as ours). Back lands on the page's own entry, the
 *   same URL, so nothing visible moves; the confirm then either restores the
 *   guard entry (stay) or finishes the trip (leave). A guard entry left behind
 *   once nothing is unsaved is skipped the same way, so it never costs the
 *   reader a dead press of Back.
 *
 * Known limits, each failing safe (nothing is lost that the device does not
 * keep):
 *
 * - a jump of several entries at once (a long-press on Back) lands on another
 *   URL before anything can ask, so it is not stopped;
 * - with nothing behind the page (a fresh tab), "leave" has nowhere to go
 *   back to, and the reader stays where they are;
 * - a guard that unmounts while its entry is on top (the editor replaced by
 *   an error state, say) leaves that entry behind: the next Back lands on the
 *   same URL once.
 *
 * Every mounted guard on a page shares one listener set and one history
 * entry, so two editors open at once ask once, in the words of the first
 * that is armed. `message` is what the in-app confirm says.
 *
 * `options` replaces that confirm by a dialog of the page's own.
 */
export function useLeaveGuard(
  active: boolean,
  message: string,
  options?: LeaveGuardOptions
) {
  const guard = useRef<Guard>({ active, message, options });

  useEffect(() => {
    guard.current.options = options;
  }, [options]);

  useEffect(() => {
    const entry = guard.current;
    mount(entry);
    return () => unmount(entry);
  }, []);

  useEffect(() => {
    guard.current.active = active;
    guard.current.message = message;
    if (active) armHistory();
  }, [active, message]);
}

export interface LeaveGuardOptions {
  /** Ask whether to leave. The page stays until it answers true. */
  ask: () => Promise<boolean>;
  /** Follow an in-app link, once the answer was to leave. */
  navigate: (href: string) => void;
  /** Whether a link leads to a place that keeps the unsaved work. */
  staysHere?: (url: URL) => boolean;
}

interface Guard {
  active: boolean;
  message: string;
  options?: LeaveGuardOptions;
}

/** Marks the history entry this module pushed. */
const GUARD_MARK = "__overviewLeaveGuard";

const guards = new Set<Guard>();
/** The URL the current history entry guards, while the current entry is a
 *  guard entry; null otherwise. */
let guardedHref: string | null = null;
/** Set while a confirmed Back is finishing its trip, so a trip that leaves
 *  the document is not asked about a second time by the browser. */
let leaving = false;
/** Set while a page's own dialog is open, so it opens once. */
let asking = false;
/** Set while `leaveUnasked` runs. */
let unasked = false;

/** Ask through the page's dialog, then leave by `leave`. */
async function askThenLeave(ask: () => Promise<boolean>, leave: () => void) {
  if (asking) return;
  asking = true;
  try {
    if (await ask()) leave();
  } finally {
    asking = false;
  }
}

/** Let the trip that starts now pass unasked. A trip with nowhere to go fires
 *  nothing that would clear the flag, so it lapses by itself: an unload prompt
 *  must not stay switched off. */
function startLeaving() {
  leaving = true;
  window.setTimeout(() => {
    leaving = false;
  }, 1000);
}

const armed = (): Guard | undefined =>
  [...guards].find((guard) => guard.active);

const isGuardState = (state: unknown): boolean =>
  typeof state === "object" &&
  state !== null &&
  (state as Record<string, unknown>)[GUARD_MARK] === true;

function pushGuardEntry() {
  // A copy of the current entry's state, so the router restoring it on a
  // later traversal finds everything it put there.
  const state = (window.history.state ?? {}) as Record<string, unknown>;
  window.history.pushState(
    { ...state, [GUARD_MARK]: true },
    "",
    window.location.href
  );
  guardedHref = window.location.href;
}

/** Go somewhere without a question: it was asked, or nothing is lost. */
export function leaveUnasked(leave: () => void) {
  const before = unasked;
  unasked = true;
  try {
    leave();
  } finally {
    unasked = before;
  }
}

/** Ask, for a way out that is not a trip to another page, such as signing out.
 *  True at once when nothing is unsaved. */
export async function mayLeave(): Promise<boolean> {
  const guard = armed();
  let leave = false;
  if (!guard) {
    if (!isUnsavedElsewhere()) return true;
    leave = window.confirm("Some of your changes are not saved. Go on?");
  } else if (guard.options) {
    await askThenLeave(guard.options.ask, () => {
      leave = true;
    });
  } else {
    leave = window.confirm(guard.message);
  }
  if (leave) startLeaving();
  return leave;
}

/** Let the page go, unload included, without a question. */
export function allowUnload() {
  startLeaving();
}

/** Whether something unsaved stays behind although its page is left. */
const unsavedElsewhere = new Set<() => boolean>();
const isUnsavedElsewhere = () =>
  [...unsavedElsewhere].some((unsaved) => unsaved());

/** Ask before the tab is closed or reloaded while `unsaved` holds, on whatever
 *  page of the app that is, from now on. */
export function guardUnload(unsaved: () => boolean) {
  if (typeof window === "undefined") return;
  if (unsavedElsewhere.size === 0) {
    window.addEventListener("beforeunload", (event) => {
      if (isUnsavedElsewhere()) askToUnload(event);
    });
  }
  unsavedElsewhere.add(unsaved);
}

/** The router for everything a page's guard has to hear of. */
export function useGuardedRouter() {
  const router = useContext(AppRouterContext);
  return useMemo(() => {
    if (!router) return router;
    const guarded =
      (go: typeof router.push): typeof router.push =>
      (href, options) => {
        const guard = unasked ? undefined : armed();
        const url = new URL(href, window.location.href);
        if (
          !guard ||
          // The page's own address, whatever it writes into it
          (url.origin === window.location.origin &&
            (url.pathname === window.location.pathname ||
              guard.options?.staysHere?.(url)))
        ) {
          go(href, options);
        } else if (guard.options) {
          void askThenLeave(guard.options.ask, () =>
            leaveUnasked(() => go(href, options))
          );
        } else if (window.confirm(guard.message)) {
          go(href, options);
        }
      };
    return {
      ...router,
      push: guarded(router.push),
      replace: guarded(router.replace),
    };
  }, [router]);
}

/** Make sure a guard entry is on top while something is armed. */
function armHistory() {
  leaving = false;
  if (guardedHref !== null) {
    // Some router writes (a refresh, a replace) rewrite the current entry
    // without the mark. Re-arming puts it back, so a reload or a later Back
    // onto this entry still knows it for ours; between re-arms the page
    // itself is unaffected, since `guardedHref` drives Back while mounted.
    const state = window.history.state as Record<string, unknown> | null;
    if (window.location.href === guardedHref && !isGuardState(state))
      window.history.replaceState(
        { ...(state ?? {}), [GUARD_MARK]: true },
        "",
        window.location.href
      );
    return;
  }
  if (isGuardState(window.history.state)) {
    // Already there — this page was reached by traversing onto one.
    guardedHref = window.location.href;
    return;
  }
  pushGuardEntry();
}

function onPopState(event: PopStateEvent) {
  leaving = false;
  if (isGuardState(event.state)) {
    // Forward onto a guard entry: it guards again.
    guardedHref = window.location.href;
    return;
  }
  if (guardedHref === null) return;
  const left = guardedHref;
  guardedHref = null;
  // Several entries at once: already somewhere else, nothing to stop.
  if (window.location.href !== left) return;
  const guard = armed();
  if (guard?.options) {
    // The dialog takes time, so the guard entry goes back on top meanwhile.
    // Leaving then passes both it and the page's own entry.
    pushGuardEntry();
    void askThenLeave(guard.options.ask, () => {
      guardedHref = null;
      startLeaving();
      window.history.go(-2);
    });
    return;
  }
  if (guard && !window.confirm(guard.message)) {
    pushGuardEntry();
    return;
  }
  // Finish the trip Back started (also how a spent guard entry is skipped).
  startLeaving();
  window.history.back();
}

function onBeforeUnload(event: BeforeUnloadEvent) {
  if (armed()) askToUnload(event);
}

function askToUnload(event: BeforeUnloadEvent) {
  if (leaving) return;
  event.preventDefault();
  event.returnValue = "";
}

function onClick(event: MouseEvent) {
  const guard = armed();
  if (!guard) return;
  // A modified or non-primary click opens another tab: this page stays.
  if (
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  )
    return;
  const anchor = (event.target as Element | null)?.closest?.("a[href]");
  if (!anchor || (anchor as HTMLAnchorElement).target === "_blank") return;
  // A link to a place on this same page leaves nothing.
  if (
    withoutHash((anchor as HTMLAnchorElement).href) ===
    withoutHash(window.location.href)
  )
    return;
  if (guard.options) {
    const { ask, navigate, staysHere } = guard.options;
    const url = new URL((anchor as HTMLAnchorElement).href);
    const inApp = url.origin === window.location.origin;
    if (inApp && staysHere?.(url)) return;
    event.preventDefault();
    event.stopPropagation();
    void askThenLeave(ask, () => {
      if (inApp) {
        leaveUnasked(() => navigate(url.pathname + url.search + url.hash));
      } else {
        startLeaving();
        window.location.assign(url.href);
      }
    });
    return;
  }
  if (!window.confirm(guard.message)) {
    event.preventDefault();
    event.stopPropagation();
  }
}

const withoutHash = (href: string) => href.split("#")[0];

function onPageShow() {
  leaving = false;
}

function mount(guard: Guard) {
  if (guards.size === 0) {
    window.addEventListener("beforeunload", onBeforeUnload);
    window.addEventListener("popstate", onPopState);
    window.addEventListener("pageshow", onPageShow);
    document.addEventListener("click", onClick, true);
    // Arrived on a guard entry (Back from the next page, or a reload): Back
    // from here should skip it rather than land on the same page.
    if (isGuardState(window.history.state)) guardedHref = window.location.href;
  }
  guards.add(guard);
}

function unmount(guard: Guard) {
  guards.delete(guard);
  if (guards.size > 0) return;
  window.removeEventListener("beforeunload", onBeforeUnload);
  window.removeEventListener("popstate", onPopState);
  window.removeEventListener("pageshow", onPageShow);
  document.removeEventListener("click", onClick, true);
  guardedHref = null;
  leaving = false;
  // A dialog that went with its page never answers.
  asking = false;
}
