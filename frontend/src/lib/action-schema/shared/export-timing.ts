/**
 * An action's `base` and `execution` settings as the qontinui library's `Action`
 * model reads them. Its whole numbers refuse a fraction, and one refused field
 * makes the library refuse the action.
 */

import { wholeNumber } from "./number-fields";
import { getRetryCount } from "./retry-count";
import type { BaseActionSettings, ExecutionSettings } from "./timing-config";

type Settings = Record<string, unknown>;

const PAUSES = ["pauseBeforeBegin", "pauseAfterEnd"];
const EXECUTION_NUMBERS = ["timeout", "retryCount"];
const REPETITION_NUMBERS = ["count", "pauseBetween"];

function isSettings(value: unknown): value is Settings {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The settings that hold a value, with those named in `numbers` made whole. */
function settingsWithValue(saved: unknown, numbers: string[]): Settings {
  if (!isSettings(saved)) return {};
  return Object.fromEntries(
    Object.entries(saved)
      .map(([key, value]) => [
        key,
        numbers.includes(key) ? wholeNumber(value) : value,
      ])
      .filter(([, value]) => value !== undefined && value !== null)
  );
}

function unlessEmpty<T extends object>(settings: T): T | undefined {
  return Object.keys(settings).length > 0 ? settings : undefined;
}

/** The action's `base` settings, or undefined when none holds a value. */
export function exportedBase(action: object): BaseActionSettings | undefined {
  const { base } = action as { base?: unknown };
  return unlessEmpty(settingsWithValue(base, PAUSES));
}

/**
 * The action's `execution` settings, or undefined when none holds a value.
 * Templates and imported files can hold `timeout`, `retryCount` and
 * `continueOnError` flat on the action, and saved projects the retry count in
 * `expectations`; a value in `execution` wins over them.
 */
export function exportedExecution(
  action: object
): ExecutionSettings | undefined {
  const { execution, timeout, continueOnError } = action as Settings;
  const { repetition, ...own } = settingsWithValue(
    execution,
    EXECUTION_NUMBERS
  );
  const repeats = unlessEmpty(
    settingsWithValue(repetition, REPETITION_NUMBERS)
  );
  return unlessEmpty({
    ...settingsWithValue(
      { timeout, retryCount: getRetryCount(action), continueOnError },
      EXECUTION_NUMBERS
    ),
    ...own,
    ...(repeats && { repetition: repeats }),
  });
}
