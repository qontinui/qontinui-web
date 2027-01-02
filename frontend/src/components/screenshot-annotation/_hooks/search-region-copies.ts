/**
 * Where a StateImage keeps the copy of a search region annotation: on its first
 * pattern, or in its own list. A StateImage can be without patterns, and then
 * its own list is the only place.
 */
import type {
  Pattern,
  SearchRegion,
  StateImage,
} from "../../../contexts/automation-context/types";

/**
 * Whether pixels of an unknown display stay unknown on this StateImage. With a
 * monitor list they are taken to show its monitor.
 */
export const isFrameUnknownOn = (image: StateImage): true | undefined =>
  image.monitors === undefined ? true : undefined;

const byId = (id: string) => (region: SearchRegion) => region.id === id;

/**
 * The copy with this id: that of the first pattern, else that of the
 * StateImage's own list, else one that another pattern holds.
 */
export function findSearchRegion(
  image: StateImage,
  id: string
): SearchRegion | undefined {
  const [first, ...others] = image.patterns;
  return (
    first?.searchRegions.find(byId(id)) ??
    image.searchRegions?.find(byId(id)) ??
    others.flatMap((pattern) => pattern.searchRegions).find(byId(id))
  );
}

/** `list` with these regions, which replace those of the same id. */
function withRegions(
  list: SearchRegion[],
  regions: SearchRegion[]
): SearchRegion[] {
  const ids = new Set(regions.map((region) => region.id));
  return [...list.filter((region) => !ids.has(region.id)), ...regions];
}

/**
 * The StateImage with these copies. A copy that it has is written where it is.
 * A new one goes to the first pattern, unless there is none, or the regions are
 * all at StateImage level: a region on the pattern would hide those from the
 * search.
 */
export function writeSearchRegions(
  image: StateImage,
  regions: SearchRegion[]
): StateImage {
  const [first] = image.patterns;
  const own = image.searchRegions ?? [];
  const newGoesToOwn =
    !first || (first.searchRegions.length === 0 && own.length > 0);
  /** The index of the pattern to write to, or "own" for the StateImage. */
  const homeOf = ({ id }: SearchRegion): number | "own" => {
    if (first?.searchRegions.some(byId(id))) return 0;
    if (own.some(byId(id))) return "own";
    const holder = image.patterns.findIndex((pattern) =>
      pattern.searchRegions.some(byId(id))
    );
    if (holder >= 0) return holder;
    return newGoesToOwn ? "own" : 0;
  };

  const toOwn = regions.filter((region) => homeOf(region) === "own");
  const patterns: Pattern[] = image.patterns.map((pattern, index) => {
    const here = regions.filter((region) => homeOf(region) === index);
    return here.length > 0
      ? { ...pattern, searchRegions: withRegions(pattern.searchRegions, here) }
      : pattern;
  });
  return {
    ...image,
    patterns,
    ...(toOwn.length > 0 && { searchRegions: withRegions(own, toOwn) }),
  };
}

/** The StateImage without any copy of this id. */
export function removeSearchRegion(image: StateImage, id: string): StateImage {
  const keep = (region: SearchRegion) => region.id !== id;
  return {
    ...image,
    patterns: image.patterns.map((pattern) => ({
      ...pattern,
      searchRegions: pattern.searchRegions.filter(keep),
    })),
    ...(image.searchRegions && {
      searchRegions: image.searchRegions.filter(keep),
    }),
  };
}
