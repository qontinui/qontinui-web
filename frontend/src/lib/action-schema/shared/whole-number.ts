/**
 * A setting as the whole number, zero or more, that the qontinui library
 * accepts, or undefined when it is not set. An imported or hand-edited project
 * can hold it as text.
 */
export function toWholeNumber(value: unknown): number | undefined {
  const number =
    typeof value === "string" && value.trim() ? Number(value) : value;
  if (typeof number !== "number" || !Number.isFinite(number)) return undefined;
  return Math.max(0, Math.round(number));
}
