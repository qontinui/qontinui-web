/**
 * Where you are on the Rules page. The address keeps it, so that a link or a
 * reload leads to the same rule:
 *
 *   ?heading=<first question of a heading>   the list on the right
 *   ?rule=<id>                               an open rule
 *   ?rule=<id>&version=<n>                   and how it read in that version
 *   ?add=new                                 the form for a new rule
 *   ?add=<comment id>                        the same, filled in from your comment
 */

export interface Place {
  heading: string | null;
  rule: string | null;
  version: number | null;
  add: string | null;
}

/** `add` for a rule that is made of nothing. */
export const NEW = "new";

const NOWHERE: Place = { heading: null, rule: null, version: null, add: null };

export function placeOf(address: Pick<URLSearchParams, "get">): Place {
  const version = Number(address.get("version"));
  return {
    heading: address.get("heading") || null,
    rule: address.get("rule") || null,
    version: Number.isInteger(version) && version > 0 ? version : null,
    add: address.get("add") || null,
  };
}

/** `search` with this place in it instead of the one it names; the rest stays. */
export function withPlace(search: string, place: Partial<Place>): string {
  const params = new URLSearchParams(search);
  for (const [name, value] of Object.entries({ ...NOWHERE, ...place })) {
    if (value === null) params.delete(name);
    else params.set(name, String(value));
  }
  const query = params.toString();
  return query && `?${query}`;
}

/** The id of the element that shows an entry. */
export const entryElement = (id: string) => `overlord-rule-${id}`;
