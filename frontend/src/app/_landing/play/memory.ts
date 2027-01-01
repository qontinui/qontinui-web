import { VERSION } from "./figures";
import { STOPS, follow, isTeam, type Decisions } from "./game";

/**
 * The game of this browser tab: the list of decisions and the version of the figures, in session
 * storage. It survives a reload, goes with the tab, and is sent to nobody. Nothing of it goes into the
 * address.
 */
const KEY = "qontinui:play";

const isList = (value: unknown): value is Decisions =>
  Array.isArray(value) &&
  value.every(
    (decision, i) =>
      Array.isArray(decision) &&
      decision.length === 2 &&
      STOPS.includes(decision[0]) &&
      (i === 0
        ? decision[0] === 0
        : decision[0] > (value[i - 1] as [number])[0]) &&
      Array.isArray(decision[1]) &&
      decision[1].every((choice) => typeof choice === "string")
  );
/** Only a game that comes out of the page's own buttons is played again. */
function isPlayable(decisions: Decisions): boolean {
  const [first] = decisions;
  const [team] = first?.[1] ?? [];
  if (first?.[1].length !== 1 || team === undefined || !isTeam(team)) {
    return false;
  }
  // `follow` adds the stops after the last decision, too.
  const followed = follow(decisions).decisions.slice(0, decisions.length);
  return JSON.stringify(followed) === JSON.stringify(decisions);
}

export type Remembered =
  | { kind: "game"; decisions: Decisions }
  /** Played with figures that have been corrected since. */
  | { kind: "older" }
  | { kind: "nothing" };

/**
 * Read after the page's script has started. It only reads: React may run the start of a screen twice, and
 * both times have to find the same. An older game goes when the page begins a new one (`forget`).
 */
export function remembered(): Remembered {
  try {
    const text = sessionStorage.getItem(KEY);
    if (text === null) return { kind: "nothing" };
    const kept: unknown = JSON.parse(text);
    if (typeof kept !== "object" || kept === null) return { kind: "nothing" };
    const { version, decisions } = kept as Record<string, unknown>;
    if (version !== VERSION) return { kind: "older" };
    return isList(decisions) && isPlayable(decisions)
      ? { kind: "game", decisions }
      : { kind: "nothing" };
  } catch {
    // Switched off, or not ours: a new game.
    return { kind: "nothing" };
  }
}
/** False when the browser keeps nothing; then the page does not say that it does. */
export function remember(decisions: Decisions): boolean {
  try {
    sessionStorage.setItem(
      KEY,
      JSON.stringify({ version: VERSION, decisions })
    );
    return true;
  } catch {
    return false;
  }
}
export function forget(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Nothing was kept.
  }
}
