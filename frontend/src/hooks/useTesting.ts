/**
 * TanStack Query hooks for managing testing data
 *
 * Provides automatic caching, refetching, and optimistic updates for testing data.
 */

import { useEffect, useRef, useState } from "react";
import {
  hashKey,
  useIsFetching,
  useQuery,
  useMutation,
  useQueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { toast } from "sonner";
import { describeFailure } from "@/components/overview/LoadFailure";
import { isGoing } from "@/components/testing/utils";
import { useQueryRead, type QueryRead } from "@/hooks/use-query-read";
import type { AutomationSummary } from "@/services/automation-overview";
import { compareRuns } from "@/services/run-comparison";
import {
  automationOverviewService,
  testingService,
} from "@/services/service-factory";
import type {
  Deficiency,
  DeficiencyFilters,
  ListedTestRun,
  PaginatedResponse,
  TestRunFilters,
  TestRunOverview,
} from "@/services/testing-service";

// Query keys for organizing cache
export const testingKeys = {
  all: ["testing"] as const,
  runs: () => [...testingKeys.all, "runs"] as const,
  runsList: (filters?: TestRunFilters) =>
    [...testingKeys.runs(), "list", { filters }] as const,
  runDetail: (id: string) => [...testingKeys.runs(), "detail", id] as const,
  runSteps: (id: string) => [...testingKeys.runDetail(id), "steps"] as const,
  runDeficiencies: (id: string) =>
    [...testingKeys.runDetail(id), "deficiencies"] as const,
  runComparison: (run1Id: string, run2Id: string) =>
    [...testingKeys.runs(), "comparison", { run1Id, run2Id }] as const,
  deficiencies: () => [...testingKeys.all, "deficiencies"] as const,
  deficienciesList: (filters?: DeficiencyFilters) =>
    [...testingKeys.deficiencies(), "list", { filters }] as const,
  deficiency: (id: string) =>
    [...testingKeys.deficiencies(), "detail", id] as const,
  openDeficiencyCount: (projectId: string) =>
    [...testingKeys.deficiencies(), "open-count", projectId] as const,
  automations: (projectId: string) =>
    [...testingKeys.all, "automations", projectId] as const,
  failingSteps: (projectId: string) =>
    [...testingKeys.all, "failing-steps", projectId] as const,
  coverageTrends: (projectId: string, startDate?: string, endDate?: string) =>
    [
      ...testingKeys.all,
      "coverage-trends",
      { projectId, startDate, endDate },
    ] as const,
  reliabilityStats: (projectId: string, workflowId?: string) =>
    [
      ...testingKeys.all,
      "reliability-stats",
      { projectId, workflowId },
    ] as const,
  stateGraph: (projectId: string, workflowId: string) =>
    [...testingKeys.all, "state-graph", { projectId, workflowId }] as const,
};

function useRunRead<T>(
  hook: string,
  queryKey: QueryKey,
  read: () => Promise<T>,
  enabled: boolean,
  /**
   * After how many milliseconds a page that is looked at reads again. `false`
   * leaves it to a window that gets the focus and to a connection that returns.
   */
  readAgainAfter?: (data: T | undefined) => number | false
): QueryRead<T> {
  const query = useQuery<T>({
    queryKey,
    queryFn: async () => {
      try {
        return await read();
      } catch (error) {
        console.error(`[${hook}] Error reading test run data:`, error);
        throw error;
      }
    },
    enabled,
    // Without a connection a read fails, so that the page can say so. By
    // default it would wait in silence, and run when the connection is back;
    // the second option keeps the latter.
    networkMode: "always",
    refetchOnReconnect: true,
    // Not in a hidden window: that is the default of React Query.
    refetchInterval:
      readAgainAfter && ((read) => readAgainAfter(read.state.data)),
  });

  const result = useQueryRead(query, hashKey(queryKey));
  return { ...result, isLoading: enabled && result.isLoading };
}

/** One page of a list, and what the list shows while another one is read. */
export interface PageRead<T> extends QueryRead<PaginatedResponse<T>> {
  /** The answer of the last read that worked, also of another page or filter. */
  last: PaginatedResponse<T> | undefined;
}

/** A list that takes other filters keeps what it has until the next answer. */
function usePageRead<T>(read: QueryRead<PaginatedResponse<T>>): PageRead<T> {
  const [last, setLast] = useState(read.data);
  if (read.data !== undefined && read.data !== last) setLast(read.data);
  return { ...read, last: read.data ?? last };
}

/**
 * Hook to read one page of the runs of a project. The caller starts anew for
 * another project (`key`), otherwise `last` is still that of the old one.
 */
export function useTestRuns(
  filters: TestRunFilters & { project_id: string }
): PageRead<ListedTestRun> {
  return usePageRead(
    useRunRead(
      "useTestRuns",
      testingKeys.runsList(filters),
      () => testingService.getTestRuns(filters),
      true
    )
  );
}

/** How often a page that is left open reads the overview again. */
const WHILE_A_RUN_IS_GOING = 30_000;
const OTHERWISE = 5 * 60_000;

export const overviewInterval = (automations?: AutomationSummary[]) =>
  automations?.some(({ active_run }) => active_run !== null)
    ? WHILE_A_RUN_IS_GOING
    : OTHERWISE;

/**
 * Hook to read the automations of a project and how their last runs ended.
 * `isLive` keeps them up to date while the page is looked at.
 */
export function useAutomations(projectId: string, isLive = false) {
  return useRunRead(
    "useAutomations",
    testingKeys.automations(projectId),
    () => automationOverviewService.getAutomations(projectId),
    true,
    isLive ? overviewInterval : undefined
  );
}

/** Hook to read the steps that failed in the last runs of their automation */
export function useFailingSteps(projectId: string, interval: number) {
  return useRunRead(
    "useFailingSteps",
    testingKeys.failingSteps(projectId),
    () => automationOverviewService.getFailingSteps(projectId),
    true,
    () => interval
  );
}

/** Hook to count the deficiencies that nobody has dealt with yet */
export function useOpenDeficiencyCount(projectId: string, interval: number) {
  return useRunRead(
    "useOpenDeficiencyCount",
    testingKeys.openDeficiencyCount(projectId),
    async () => {
      const { total } = await testingService.getDeficiencies({
        project_id: projectId,
        status: "open",
        page_size: 1,
      });
      return total;
    },
    true,
    () => interval
  );
}

/** How often a page reads a run that has not ended. */
const WHILE_THE_RUN_IS_GOING = 10_000;

const runInterval = (run?: TestRunOverview) =>
  run && isGoing(run.status) ? WHILE_THE_RUN_IS_GOING : false;

/**
 * Hook to read what a test run says about itself: name, status, times, counts.
 * `isLive` follows a run that has not ended while the page is looked at.
 */
export function useTestRunOverview(id: string, isLive = false) {
  return useRunRead(
    "useTestRunOverview",
    testingKeys.runDetail(id),
    () => testingService.getTestRunOverview(id),
    !!id,
    isLive ? runInterval : undefined
  );
}

/**
 * Hook to read every step of a test run, with the state coverage
 */
export function useTestRunSteps(id: string) {
  return useRunRead(
    "useTestRunSteps",
    testingKeys.runSteps(id),
    () => testingService.getTestRunSteps(id),
    !!id
  );
}

/**
 * Hook to read every deficiency of a test run
 */
export function useTestRunDeficiencies(id: string) {
  return useRunRead(
    "useTestRunDeficiencies",
    testingKeys.runDeficiencies(id),
    () => testingService.getTestRunDeficiencies(id),
    !!id
  );
}

/**
 * Reads a list of a run again when the run says something else than before:
 * its status, or one of its counts. A read that is on its way may have begun
 * before that, so it is waited for and does not count.
 */
function useListOfChangingRun(listKey: QueryKey, run?: TestRunOverview) {
  const queryClient = useQueryClient();
  const isReading = useIsFetching({ queryKey: listKey, exact: true }) > 0;
  const list = hashKey(listKey);
  const says = run && [
    run.status,
    run.total_transitions,
    run.successful_transitions,
    run.deficiencies_found,
  ];
  const now = says?.join();
  const readFor = useRef<{ list: string; run: string } | null>(null);

  useEffect(() => {
    if (now === undefined) return;
    // The first read of a list begins together with that of its run.
    if (readFor.current?.list !== list) readFor.current = { list, run: now };
    if (readFor.current.run === now || isReading) return;
    readFor.current = { list, run: now };
    void queryClient.refetchQueries({
      predicate: ({ queryHash }) => queryHash === list,
    });
  }, [queryClient, list, now, isReading]);
}

/**
 * Hook for the page of one run: the run, its steps and its deficiencies, each
 * read apart. A run that has not ended is followed until its end; its lists
 * are read again only when there is something new.
 */
export function useTestRun(id: string) {
  const run = useTestRunOverview(id, true);
  const steps = useTestRunSteps(id);
  const deficiencies = useTestRunDeficiencies(id);
  useListOfChangingRun(testingKeys.runSteps(id), run.data);
  useListOfChangingRun(testingKeys.runDeficiencies(id), run.data);

  // What keeps the run from being read mostly keeps its lists as well, so one
  // press reads again whatever is missing.
  const retry = () => {
    for (const read of [run, steps, deficiencies]) {
      if (read.failure) read.retry();
    }
  };
  return { run: { ...run, retry }, steps, deficiencies };
}

/**
 * Hook to read two test runs with all of their steps, and to compare them. Its
 * data is always that of the two runs asked for: another pair starts with none.
 */
export function useTestRunComparison(run1Id: string, run2Id: string) {
  return useRunRead(
    "useTestRunComparison",
    testingKeys.runComparison(run1Id, run2Id),
    async () =>
      compareRuns(
        ...(await Promise.all([
          testingService.getRunWithSteps(run1Id),
          testingService.getRunWithSteps(run2Id),
        ]))
      ),
    !!run1Id && !!run2Id
  );
}

/**
 * Hook to read one page of the deficiencies of a project. As with
 * `useTestRuns`, the caller starts anew for another project (`key`).
 */
export function useDeficiencies(
  filters: DeficiencyFilters & { project_id: string }
): PageRead<Deficiency> {
  return usePageRead(
    useRunRead(
      "useDeficiencies",
      testingKeys.deficienciesList(filters),
      () => testingService.getDeficiencies(filters),
      true
    )
  );
}

/** Hook to read how many deficiencies the filters match */
export function useDeficiencyCount(
  filters: DeficiencyFilters & { project_id: string },
  enabled: boolean
) {
  const asked = { ...filters, page: 1, page_size: 1 };
  return useRunRead(
    "useDeficiencyCount",
    [...testingKeys.deficienciesList(asked), "count"],
    async () => (await testingService.getDeficiencies(asked)).total,
    enabled
  );
}

/** Hook to read one deficiency with its steps to reproduce */
export function useDeficiency(id: string) {
  return useRunRead(
    "useDeficiency",
    testingKeys.deficiency(id),
    () => testingService.getDeficiency(id),
    true
  );
}

/**
 * Hook to update a deficiency
 */
export function useUpdateDeficiency() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      id,
      data,
    }: {
      id: string;
      data: Partial<Deficiency>;
    }) => {
      return await testingService.updateDeficiency(id, data);
    },
    onSuccess: () => {
      // Invalidate deficiency lists to refetch
      queryClient.invalidateQueries({ queryKey: testingKeys.deficiencies() });

      // Update the specific deficiency in any test run details that contain it
      queryClient.invalidateQueries({ queryKey: testingKeys.runs() });
    },
  });
}

/**
 * Hook to fetch coverage trends over time
 */
export function useCoverageTrends(
  projectId: string,
  startDate?: string,
  endDate?: string,
  enabled = true
) {
  return useQuery({
    queryKey: testingKeys.coverageTrends(projectId, startDate, endDate),
    queryFn: async () => {
      try {
        return await testingService.getCoverageTrends(
          projectId,
          startDate,
          endDate
        );
      } catch (error) {
        console.error(
          "[useCoverageTrends] Error fetching coverage trends:",
          error
        );
        throw error;
      }
    },
    enabled: enabled && !!projectId,
    placeholderData: (previousData) => previousData,
    staleTime: 60000, // Coverage trends are less volatile, cache for 1 minute
  });
}

/**
 * Hook to fetch reliability statistics
 */
export function useReliabilityStats(
  projectId: string,
  workflowId?: string,
  enabled = true
) {
  return useQuery({
    queryKey: testingKeys.reliabilityStats(projectId, workflowId),
    queryFn: async () => {
      try {
        return await testingService.getReliabilityStats(projectId, workflowId);
      } catch (error) {
        console.error(
          "[useReliabilityStats] Error fetching reliability stats:",
          error
        );
        throw error;
      }
    },
    enabled: enabled && !!projectId,
    placeholderData: (previousData) => previousData,
    staleTime: 60000,
  });
}

/**
 * Hook to fetch state graph data for visualization
 */
export function useStateGraph(
  projectId: string,
  workflowId: string,
  enabled = true
) {
  return useQuery({
    queryKey: testingKeys.stateGraph(projectId, workflowId),
    queryFn: async () => {
      try {
        return await testingService.getStateGraph(projectId, workflowId);
      } catch (error) {
        console.error("[useStateGraph] Error fetching state graph:", error);
        throw error;
      }
    },
    enabled: enabled && !!projectId && !!workflowId,
    placeholderData: (previousData) => previousData,
    staleTime: 120000, // State graph is expensive to compute, cache for 2 minutes
  });
}

/**
 * Says why an export failed. The hooks do it, not the pages: the page may be
 * gone by then.
 */
const reportFailedExport = (what: string) => (error: Error) => {
  console.error("Export failed:", error);
  toast.error(`Couldn't export ${what}.`, {
    description: describeFailure(error.message),
  });
};

/**
 * Hook to export test run data. A failure is reported in a toast.
 */
export function useExportTestRun() {
  return useMutation({
    networkMode: "always", // Without a connection it fails instead of waiting
    onError: reportFailedExport("the run"),
    mutationFn: async ({
      id,
      format,
    }: {
      id: string;
      format: "json" | "csv" | "pdf";
    }) => {
      const blob = await testingService.exportTestRun(id, format);

      // Trigger download
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `test-run-${id}.${format}`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    },
  });
}

/**
 * Hook to export deficiencies data. A failure is reported in a toast.
 */
export function useExportDeficiencies() {
  return useMutation({
    networkMode: "always", // Without a connection it fails instead of waiting
    onError: reportFailedExport("the deficiencies"),
    mutationFn: async ({
      filters,
      format,
    }: {
      filters: DeficiencyFilters;
      format: "json" | "csv";
    }) => {
      const blob = await testingService.exportDeficiencies(filters, format);

      // Trigger download
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `deficiencies-export.${format}`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    },
  });
}
