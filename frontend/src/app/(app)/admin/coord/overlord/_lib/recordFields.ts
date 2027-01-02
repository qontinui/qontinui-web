/**
 * Reading what runs wrote into coord's ledger. Any field may be missing or have
 * another type; it then reads as not recorded.
 */

import { isObj, str } from "../flow/_lib/overlordFlowStatus";

export type Fields = Record<string, unknown>;

export function fieldsOf(value: unknown): Fields {
  return isObj(value) ? value : {};
}

export function listOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function textsOf(value: unknown): string[] {
  return listOf(value).flatMap((v) => str(v) ?? []);
}

/** The first of these fields that holds a text. */
export function firstText(
  fields: Fields,
  names: readonly string[]
): string | null {
  for (const name of names) {
    const text = str(fields[name])?.trim();
    if (text) return text;
  }
  return null;
}

/** All the texts in a value: one line for each part, its own parts side by side. */
export function textIn(value: unknown, between = "\n"): string | null {
  if (!Array.isArray(value) && !isObj(value)) return str(value)?.trim() || null;
  const parts = Object.values(value).flatMap((part) => textIn(part, " ") ?? []);
  return parts.join(between) || null;
}
