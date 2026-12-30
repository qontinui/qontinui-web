import { withProject } from "@/hooks/use-active-project-id";

/** Where one of the two sets of testing pages keeps its pages. */
export interface TestingPaths {
  runs: string;
  run: (id: string) => string;
  deficiencies: string;
}

/** The pages below `/testing`: the project stands behind the `?`. */
export const globalPaths = (projectId: string | null): TestingPaths => ({
  runs: withProject("/testing/runs", projectId),
  // A run says itself which project it belongs to.
  run: (id) => `/testing/runs/${id}`,
  deficiencies: withProject("/testing/deficiencies", projectId),
});

/** The pages of one project, which stands in their path. */
export const projectPaths = (projectId: string): TestingPaths => ({
  runs: `/projects/${projectId}/testing/runs`,
  run: (id) => `/projects/${projectId}/testing/runs/${id}`,
  deficiencies: `/projects/${projectId}/testing/deficiencies`,
});

/**
 * The comparison of two runs. It exists once, for both sets. Two runs are
 * enough to open it; the rest says where to choose others.
 */
export const comparisonPath = (names: {
  project: string;
  /** The id of the automation, or its name where it has none. */
  automation?: string | null;
  run1: string | null;
  run2: string | null;
}) => {
  const { project, automation, run1, run2 } = names;
  const query = new URLSearchParams({ project });
  if (automation) query.set("automation", automation);
  if (run1) query.set("run1", run1);
  if (run2) query.set("run2", run2);
  return `/testing/compare?${query}`;
};
