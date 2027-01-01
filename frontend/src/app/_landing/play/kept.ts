import type { Figures } from "./figures";

/** Makes a value and everything in it unchangeable: a change throws instead of spoiling later answers. */
export function freezeDeep<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(freezeDeep);
  }
  return value;
}

/**
 * Keeps what was worked out with the same figures, and goes when they go. Above `most` entries the one
 * that was not asked for the longest makes room, so a page that stays open does not keep growing.
 *
 * Each limit is above what one whole game needs with every desk opened at every stop and with its
 * advice, so that a game never works anything out twice. On the server our own figures live as long as
 * the process, but it only calculates the first answers and never replays a visitor's list.
 */
export class Kept<T> {
  private readonly byFigures = new WeakMap<Figures, Map<string, T>>();
  constructor(readonly most: number) {}

  size(f: Figures): number {
    return this.byFigures.get(f)?.size ?? 0;
  }
  get(f: Figures, key: string, workOut: () => T): T {
    const kept = this.byFigures.get(f) ?? new Map<string, T>();
    this.byFigures.set(f, kept);
    const known = kept.get(key);
    const value = known === undefined ? workOut() : known;
    // A map lists its entries in the order in which they came: this one is the newest again.
    kept.delete(key);
    kept.set(key, value);
    for (const oldest of kept.keys()) {
      if (kept.size <= this.most) break;
      kept.delete(oldest);
    }
    return value;
  }
}
