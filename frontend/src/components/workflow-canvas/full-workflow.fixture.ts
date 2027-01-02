/**
 * A workflow with every member of `Workflow` and `Connection` set. A member
 * added to either type does not compile here until this fixture has it, so the
 * canvas tests cover it too. The type check skips test files, not this one.
 */

import {
  createAction,
  type Action,
  type Connection,
  type Workflow,
} from "@/lib/action-schema/action-types";

function typing(id: string, x: number): Action {
  return createAction("TYPE", { text: `text ${id}` }, [x, 100], {
    id,
    name: `Type ${id}`,
  });
}

export function fullConnection(
  action: string,
  label: string
): Required<Connection> {
  return {
    action,
    type: "main",
    index: 1,
    label,
    condition: {
      type: "variable",
      variable: "n",
      operator: "equals",
      value: 1,
    },
    weight: 40,
    description: `why ${label}`,
  };
}

export const fullWorkflow: Required<Workflow> = {
  id: "wf-full",
  name: "Everything set",
  version: "2.3.0",
  format: "graph",
  actions: [typing("a", 100), typing("b", 400), typing("c", 700)],
  connections: {
    a: {
      main: [[fullConnection("b", "first"), fullConnection("c", "second")]],
      error: [[{ ...fullConnection("c", "failed"), type: "error" }]],
    },
    b: { main: [[fullConnection("c", "then")]] },
  },
  category: "Setup",
  description: "What it is for",
  initialScreenshotId: "shot-1",
  initialStateIds: ["state-1"],
  variables: { local: { n: 1 }, process: { p: "q" }, global: { g: true } },
  settings: { timeout: 5000 },
  metadata: { author: "me", viewMode: "graph" },
  tags: ["one", "two"],
  expectations: { success_criteria: { type: "all_actions_pass" } },
};
