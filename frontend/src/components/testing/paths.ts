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

/** The comparison of two runs of a project. It exists once, for both sets. */
export const comparisonPath = (
  projectId: string,
  earlierRunId: string,
  laterRunId: string
) =>
  `/qa-dashboard/compare?${new URLSearchParams({
    project_id: projectId,
    run1: earlierRunId,
    run2: laterRunId,
  })}`;
