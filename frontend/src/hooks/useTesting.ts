/**
 * TanStack Query hooks for managing testing data
 *
 * Provides automatic caching, refetching, and optimistic updates for testing data.
 */

import { useState } from "react";
import {
  hashKey,
  useQuery,
  useMutation,
  useQueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { toast } from "sonner";
import { describeFailure } from "@/components/overview/LoadFailure";
import { testingService } from "@/services/service-factory";
import type {
  Deficiency,
  TestRunFilters,
  DeficiencyFilters,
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

/**
 * Hook to fetch test runs with optional filters
 */
export function useTestRuns(filters?: TestRunFilters) {
  return useQuery({
    queryKey: testingKeys.runsList(filters),
    queryFn: async () => {
      try {
        return await testingService.getTestRuns(filters);
      } catch (error) {
        console.error("[useTestRuns] Error fetching test runs:", error);
        throw error;
      }
    },
    enabled: !!filters?.project_id, // Only fetch when project_id is provided
    placeholderData: (previousData) => previousData,
    staleTime: 30000, // Consider data stale after 30 seconds
  });
}

/**
 * One read of a run page. What was read stays when a later read fails, and a
 * failure stays until the next read has ended.
 */
export interface RunRead<T> {
  data: T | undefined;
  /** Why the last read failed. */
  failure: Error | null;
  /** The first read runs: there is neither data nor a failure to show. */
  isLoading: boolean;
  /** The last read failed, and the next one runs. */
  isRetrying: boolean;
  retry: () => void;
}

function useRunRead<T>(
  hook: string,
  queryKey: QueryKey,
  read: () => Promise<T>,
  enabled: boolean
): RunRead<T> {
  const query = useQuery({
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
  });

  // React Query forgets the error of a query without data as soon as the next
  // read starts, so the failure of the last read that ended is kept here.
  const key = hashKey(queryKey);
  const [last, setLast] = useState<{ key: string; failure: Error | null }>({
    key,
    failure: null,
  });
  const kept = last.key === key ? last.failure : null;
  const failure = query.isPending ? kept : query.error;
  if (last.key !== key || last.failure !== failure) setLast({ key, failure });

  return {
    data: query.data,
    failure,
    isLoading: enabled && query.data === undefined && failure === null,
    isRetrying: failure !== null && query.fetchStatus !== "idle",
    retry: () => void query.refetch(),
  };
}

/**
 * Hook to read what a test run says about itself: name, status, times, counts
 */
export function useTestRunOverview(id: string) {
  return useRunRead(
    "useTestRunOverview",
    testingKeys.runDetail(id),
    () => testingService.getTestRunOverview(id),
    !!id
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
 * Hook to compare two test runs. Its data is always that of the two runs asked
 * for: another pair starts with none.
 */
export function useTestRunComparison(run1Id: string, run2Id: string) {
  return useRunRead(
    "useTestRunComparison",
    testingKeys.runComparison(run1Id, run2Id),
    () => testingService.compareTestRuns(run1Id, run2Id),
    !!run1Id && !!run2Id
  );
}

/**
 * Hook to fetch deficiencies with optional filters
 */
export function useDeficiencies(filters?: DeficiencyFilters) {
  return useQuery({
    queryKey: testingKeys.deficienciesList(filters),
    queryFn: async () => {
      try {
        return await testingService.getDeficiencies(filters);
      } catch (error) {
        console.error("[useDeficiencies] Error fetching deficiencies:", error);
        throw error;
      }
    },
    placeholderData: (previousData) => previousData,
    staleTime: 30000,
  });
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
