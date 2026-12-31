/**
 * Vitest Setup File
 *
 * Global test setup and configuration for all unit/integration tests
 */

import { expect, afterEach, beforeAll, vi } from "vitest";
import { cleanup, configure } from "@testing-library/react";
import * as matchers from "@testing-library/jest-dom/matchers";
import { testTimeouts } from "./ciTimeouts";
import { loadReadinessTargets } from "./readinessTargets";

// Extend Vitest's expect with jest-dom matchers
expect.extend(matchers);

// Presentation readiness evidence (src/test/readinessEvidence.ts): in a file
// that proves a presentation-ready route, load that route's page module
// unmocked before the tests run, so the page check can tell the page's own
// component from a stand-in. Every other file: nothing. readinessTargets.ts
// imports no app module, so it cannot pre-empt a test file's vi.mock calls.
beforeAll(loadReadinessTargets);

// Testing Library's async utilities -- waitFor, findBy*, findAllBy* -- give up
// after asyncUtilTimeout, 1000 ms by default. A page that debounces its input
// before fetching (the coord gates list waits SEARCH_DEBOUNCE_MS) leaves well
// under a second for the fetch and the re-render, and under parallel CPU
// contention that is not enough: the assertion reads the pre-search state and
// fails while the same file passes in isolation. 5s absorbs the contention
// slowdown locally, and 15s that of a loaded CI host: the same factor of three
// as testTimeout's 20s and 60s (ciTimeouts.ts holds all four). With real
// timers a condition that never comes true still fails, well inside
// testTimeout. (Under vi.useFakeTimers() the bound is a faked timer, so it
// fires only as the test advances time -- as it did at 1000 ms.)
// src/test/asyncUtilTimeout.test.ts pins the values.
configure({ asyncUtilTimeout: testTimeouts(process.env).asyncUtilMs });

// Cleanup after each test
afterEach(() => {
  cleanup();
});

// Pin the DEFAULT locale of number formatting to en-US: Intl.NumberFormat and
// Number/BigInt.prototype.toLocaleString. Production formats with the reader's
// locale (`Intl.NumberFormat(undefined, …)`, `n.toLocaleString()`), and the
// tests assert en-US output ("$19.28", "1.5"). Node takes its default from the
// host's ICU locale, which on Windows ignores LANG/LC_ALL, so on a non-en-US
// box (measured: en-DE, "US$19.28", "1,5") those assertions failed for no code
// reason. Only the "runtime default" spellings are pinned -- an omitted locale
// or `[]`; an explicit locale passes through, and `null` still throws as it
// does natively. A Proxy keeps the constructor faithful (new.target,
// subclassing, `name`, `length`, statics).
const TEST_NUMBER_LOCALE = "en-US";
const pinLocale = (locales: unknown) =>
  locales === undefined || (Array.isArray(locales) && locales.length === 0)
    ? TEST_NUMBER_LOCALE
    : locales;
Intl.NumberFormat = new Proxy(Intl.NumberFormat, {
  construct: (target, [locales, options], newTarget) =>
    Reflect.construct(target, [pinLocale(locales), options], newTarget),
  apply: (target, self, [locales, options]) =>
    Reflect.apply(target, self, [pinLocale(locales), options]),
});
for (const proto of [Number.prototype, BigInt.prototype] as const) {
  const native = proto.toLocaleString;
  Object.defineProperty(proto, "toLocaleString", {
    ...Object.getOwnPropertyDescriptor(proto, "toLocaleString"),
    value: function (this: unknown, locales?: unknown, options?: unknown) {
      return Reflect.apply(native, this, [pinLocale(locales), options]);
    },
  });
}

// Mock window.matchMedia (required by many UI components). A file that opts into
// `// @vitest-environment node` has no window to mock it on.
if (typeof window !== "undefined") {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

// Mock IntersectionObserver (required by some UI components)
global.IntersectionObserver = class IntersectionObserver {
  constructor() {}
  disconnect() {}
  observe() {}
  takeRecords() {
    return [];
  }
  unobserve() {}
} as unknown;

// Mock ResizeObserver (required by some UI components)
global.ResizeObserver = class ResizeObserver {
  constructor() {}
  disconnect() {}
  observe() {}
  unobserve() {}
} as unknown;

// jsdom doesn't implement PointerEvent capture APIs or scrollIntoView, but
// Radix UI (Select, Popover, etc.) calls them unconditionally on pointer events.
// Without these, every Radix-driven interaction in a test throws
// `target.hasPointerCapture is not a function` and aborts the test file.
if (typeof Element !== "undefined") {
  if (!Element.prototype.hasPointerCapture) {
    Element.prototype.hasPointerCapture = () => false;
  }
  if (!Element.prototype.setPointerCapture) {
    Element.prototype.setPointerCapture = () => {};
  }
  if (!Element.prototype.releasePointerCapture) {
    Element.prototype.releasePointerCapture = () => {};
  }
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => {};
  }
}

// Keep cancelAnimationFrame callable after a file's jsdom is torn down. Teardown
// closes the window (dropping pending frames) and deletes the globals it copied
// from it, but Redux Toolkit's autoBatch enhancer, which recharts uses, leaves a
// 100 ms Node timer that then calls a bare cancelAnimationFrame. When the worker
// is still alive by then, that ReferenceError fails the shard with every test
// passing. The no-op sits on globalThis's prototype, so jsdom's own function
// wins while a test runs and only a late caller reaches this one. The timer then
// goes on to notify any subscriber still attached; cleanup() above has already
// unmounted the rendered ones. src/test/lateAnimationFrameCancel.test.ts pins it.
if (typeof window !== "undefined") {
  Object.defineProperty(
    Object.getPrototypeOf(globalThis),
    "cancelAnimationFrame",
    { configurable: true, writable: true, value: () => {} }
  );
}

// Suppress console errors in tests (optional - can be removed if you want to see them)
// global.console.error = vi.fn();
// global.console.warn = vi.fn();
