/**
 * A find action's own search overrides live in `config.searchOptions`, where the
 * qontinui library's action models declare them. They used to be written flat on
 * the config (`config.timeout`, `config.similarity`), which the library drops,
 * so saved projects can still hold the flat form.
 */

/** `timeout` is in milliseconds, `similarity` is 0 to 1. */
export type FindOverrideKey = "timeout" | "similarity";

type Config = Record<string, unknown>;

/** Action types whose flat fields were overrides of the search. */
const FLAT_OVERRIDES: Record<string, FindOverrideKey[]> = {
  FIND: ["timeout", "similarity"],
  FIND_STATE: ["similarity"],
};

function searchOptionsOf(config: Config): Config {
  return (config.searchOptions as Config | null | undefined) ?? {};
}

/** The override's value, or undefined when it is not set. */
export function getFindOverride(
  config: Config,
  key: FindOverrideKey
): number | undefined {
  const value = searchOptionsOf(config)[key] ?? config[key];
  // An imported or hand-edited project can hold the number as text.
  const number =
    typeof value === "string" && value.trim() ? Number(value) : value;
  if (typeof number !== "number" || !Number.isFinite(number)) return undefined;
  // The library refuses an action whose timeout is negative or has a fraction.
  return key === "timeout" ? Math.max(0, Math.round(number)) : number;
}

/** The `searchOptions` with the override set, or removed for undefined. */
export function withFindOverride(
  config: Config,
  key: FindOverrideKey,
  value: number | undefined
): Config | undefined {
  const { [key]: _previous, ...rest } = searchOptionsOf(config);
  const next = value === undefined ? rest : { ...rest, [key]: value };
  return Object.keys(next).length > 0 ? next : undefined;
}

/** Move flat overrides into `searchOptions`, in place. A set option wins. */
export function moveFlatFindOverrides(type: string, config: Config): void {
  for (const key of FLAT_OVERRIDES[type] ?? []) {
    const value = getFindOverride(config, key);
    const isSet = searchOptionsOf(config)[key] != null;
    delete config[key];
    if (value !== undefined && !isSet) {
      config.searchOptions = withFindOverride(config, key, value);
    }
  }
}
