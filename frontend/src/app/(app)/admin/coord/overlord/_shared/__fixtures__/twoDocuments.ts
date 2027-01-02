/**
 * Coord with both documents of the overlord, each in a fake of its own. For tests
 * only:
 *
 *   vi.mock("@/lib/api/operations/coordPromptDocuments", async () => {
 *     const { routes } = await import("../_shared/__fixtures__/twoDocuments");
 *     return routes;
 *   });
 */

import { vi } from "vitest";
import * as rules from "../../_rules/__fixtures__/fakeCoord";
import { COMMENTS_DOCUMENT } from "../../_rules/_lib/ruleModel";

const comments = await vi.importActual<typeof rules>(
  "../../_rules/__fixtures__/fakeCoord?comments"
);

export const coord = { rules: rules.coord, comments: comments.coord };

type Routes = typeof rules.routes;
type Route = (kind: string, name: string, ...rest: unknown[]) => unknown;

/** Each request goes to the document that it names. */
export const routes = Object.fromEntries(
  Object.keys(rules.routes).map((route) => {
    const answer: Route = (kind, name, ...rest) => {
      const fake = name === COMMENTS_DOCUMENT ? comments : rules;
      return (fake.routes[route as keyof Routes] as Route)(kind, name, ...rest);
    };
    return [route, answer];
  })
) as Routes;
