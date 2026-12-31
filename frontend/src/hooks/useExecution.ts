/**
 * TanStack Query hooks for managing unified execution data
 *
 * Provides automatic caching, refetching, and optimistic updates for execution data.
 * This replaces the testing-focused hooks with a unified execution model.
 */

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useQueryRead } from "@/hooks/use-query-read";
import {
  getExecutionRun,
  getExecutionTree,
  getIssue,
  listActions,
  listIssues,
  updateIssue,
} from "@/services/execution-service";
import type {
  IssueStatus,
  IssueSeverity,
  ExecutionIssueUpdate,
} from "@/types/generated/execution";

// =============================================================================
// Query Keys
// =============================================================================

export const executionKeys = {
  all: ["execution"] as const,
  // Runs
  runs: () => [...executionKeys.all, "runs"] as const,
  runDetail: (id: string) => [...executionKeys.runs(), "detail", id] as const,
  runTree: (id: string) => [...executionKeys.runDetail(id), "tree"] as const,
  // Actions
  actions: () => [...executionKeys.all, "actions"] as const,
  runActions: (runId: string, params?: { limit?: number; offset?: number }) =>
    [...executionKeys.actions(), "run", runId, params] as const,
  // Issues
  issues: () => [...executionKeys.all, "issues"] as const,
  issuesList: (filters?: ExecutionIssueFilters) =>
    [...executionKeys.issues(), "list", { filters }] as const,
  issueDetail: (id: string) =>
    [...executionKeys.issues(), "detail", id] as const,
};

// =============================================================================
// Filter Types
// =============================================================================

export interface ExecutionIssueFilters {
  project_id?: string;
  run_id?: string;
  status?: IssueStatus;
  severity?: IssueSeverity;
  limit?: number;
  offset?: number;
}

// =============================================================================
// Execution Run Hooks
// =============================================================================

/** Hook to read a run: how it ended, why, and how many of its steps failed */
export function useExecutionRun(id: string) {
  const query = useQuery({
    queryKey: executionKeys.runDetail(id),
    queryFn: () => getExecutionRun(id),
    networkMode: "always", // Without a connection it fails instead of waiting
    refetchOnReconnect: true,
  });
  return useQueryRead(query, id);
}

/** Hook to read the steps of a run as a tree */
export function useExecutionTree(id: string) {
  const query = useQuery({
    queryKey: executionKeys.runTree(id),
    queryFn: () => getExecutionTree(id),
    networkMode: "always",
    refetchOnReconnect: true,
  });
  return useQueryRead(query, id);
}

/**
 * Hook to fetch actions for a specific run
 */
export function useRunActions(
  runId: string,
  params?: { limit?: number; offset?: number },
  enabled = true
) {
  return useQuery({
    queryKey: executionKeys.runActions(runId, params),
    queryFn: async () => {
      try {
        return await listActions(runId, params);
      } catch (error) {
        console.error("[useRunActions] Error fetching actions:", error);
        throw error;
      }
    },
    enabled: enabled && !!runId,
    placeholderData: (previousData) => previousData,
  });
}

// =============================================================================
// Issue Hooks
// =============================================================================

/**
 * Hook to fetch issues with optional filters
 */
export function useExecutionIssues(filters?: ExecutionIssueFilters) {
  return useQuery({
    queryKey: executionKeys.issuesList(filters),
    queryFn: async () => {
      try {
        return await listIssues(filters || {});
      } catch (error) {
        console.error("[useExecutionIssues] Error fetching issues:", error);
        throw error;
      }
    },
    placeholderData: (previousData) => previousData,
    staleTime: 30000,
  });
}

/**
 * Hook to fetch a single issue by ID
 */
export function useExecutionIssue(id: string, enabled = true) {
  return useQuery({
    queryKey: executionKeys.issueDetail(id),
    queryFn: async () => {
      try {
        return await getIssue(id);
      } catch (error) {
        console.error("[useExecutionIssue] Error fetching issue:", error);
        throw error;
      }
    },
    enabled: enabled && !!id,
    placeholderData: (previousData) => previousData,
  });
}

/**
 * Hook to update an issue
 */
export function useUpdateExecutionIssue() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      id,
      data,
    }: {
      id: string;
      data: ExecutionIssueUpdate;
    }) => {
      return await updateIssue(id, data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: executionKeys.issues() });
      queryClient.invalidateQueries({ queryKey: executionKeys.runs() });
    },
  });
}
