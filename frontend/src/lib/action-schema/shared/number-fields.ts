/** The finite number a saved field holds, or undefined when it holds none. */
export function finiteNumber(value: unknown): number | undefined {
  // An imported or hand-edited project can hold the number as text.
  const number =
    typeof value === "string" && value.trim() ? Number(value) : value;
  return typeof number === "number" && Number.isFinite(number)
    ? number
    : undefined;
}

/**
 * The same for a duration or a count. The qontinui library refuses an action
 * where one has a fraction, and a negative one has no meaning there.
 */
export function wholeNumber(value: unknown): number | undefined {
  const number = finiteNumber(value);
  return number === undefined ? undefined : Math.max(0, Math.round(number));
}
