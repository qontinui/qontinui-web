/**
 * Compile-time checks on `api.ts`, for `npm run type-check`: vitest does not
 * check types, and the type-check leaves test files out. Nothing imports this.
 */

import { writeSettings } from "./api";

/** The settings of an unnamed project can't be replaced. */
export const settingsNeedAPin = [
  // @ts-expect-error -- no options at all
  () => writeSettings({}),
  // @ts-expect-error -- options that name no project
  () => writeSettings({}, {}),
];
