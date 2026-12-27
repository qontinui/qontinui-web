/**
 * How a connection says which branch of an IF or SWITCH it leaves.
 *
 * The lists under `main` belong to the branches, in the order of the connection
 * points the canvas draws. A single list is the exception in a workflow that is not
 * marked as a graph: there it leads to the next action, whichever branch was taken.
 */

import type { ActionOutputs } from "./export-schema";

interface BranchingAction {
  type: string;
  config?: unknown;
}

/** How many branches an action has: true and false, or the cases and the default. */
function branchCount(action: BranchingAction): number {
  if (action.type === "IF") return 2;
  if (action.type === "SWITCH") {
    const cases = (action.config as { cases?: unknown } | undefined)?.cases;
    return (Array.isArray(cases) ? cases.length : 0) + 1;
  }
  return 0;
}

/** Adds the empty lists that make a single list read as the first branch. */
export function withEveryBranch<C>(
  action: BranchingAction,
  main: C[][]
): C[][] {
  const count = branchCount(action);
  if (count === 0 || main.length === 0) return main;
  // A SWITCH without cases has one branch, and one list would not read as that
  const missing = Math.max(count, 2) - main.length;
  return [
    ...main,
    ...Array.from({ length: missing > 0 ? missing : 0 }, () => []),
  ];
}

/** The lists that lead from every branch of an action to the same connections. */
export function fromEveryBranch<C>(
  action: BranchingAction,
  connections: C[]
): C[][] {
  const count = Math.max(branchCount(action), 1);
  return Array.from({ length: count }, () => [...connections]);
}

/**
 * Whether a workflow with an IF or SWITCH is a plain list: the connections only say
 * that each action follows the one before it, whichever branch that one took.
 */
export function isList(
  actions: (BranchingAction & { id: string })[],
  connections: Record<string, ActionOutputs>
): boolean {
  return (
    actions.some((action) => branchCount(action) > 0) &&
    actions.every(({ id }, i) => {
      const next = actions[i + 1];
      const leaving = Object.entries(connections[id] ?? {}).flatMap(
        ([output, lists]) =>
          (Array.isArray(lists) ? lists : []).flatMap((list, position) =>
            list.map(({ action }) => `${output} ${position} ${action}`)
          )
      );
      return next
        ? leaving.length === 1 &&
            leaving[0] === `main 0 ${next.id}` &&
            connections[id]?.main?.length === 1
        : leaving.length === 0;
    })
  );
}
