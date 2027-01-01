import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { runnerService } from "@/services/service-factory";
import type {
  DeviceConnectionFilters,
  DeviceConnectionHistory,
  RegisteredDevice,
} from "@/types/runner";
import { toast } from "sonner";

/**
 * React Query hooks for the unified runner endpoint surface.
 */

// Query keys
export const runnerKeys = {
  all: ["runners"] as const,
  registered: () => [...runnerKeys.all, "registered"] as const,
  sessions: (filters: DeviceConnectionFilters) =>
    [...runnerKeys.all, "sessions", filters] as const,
};

const REGISTERED_REFETCH_MS = 30000;

/**
 * Fetch every device paired to the account, reachable or not. The `/runners`
 * list, its counts and the session-history names all read this one query, so
 * they describe the same snapshot.
 */
export function useRegisteredDevices() {
  return useQuery<RegisteredDevice[], Error>({
    queryKey: runnerKeys.registered(),
    queryFn: () => runnerService.getRunners(),
    refetchInterval: (query) =>
      query.state.error ? false : REGISTERED_REFETCH_MS,
    refetchIntervalInBackground: false,
    retry: 1,
    retryDelay: 1000,
  });
}

/**
 * Fetch runner-session audit log with pagination.
 */
export function useRunnerSessions(
  filters: DeviceConnectionFilters = {},
  { refetchMs }: { refetchMs?: number } = {}
) {
  return useQuery<DeviceConnectionHistory, Error>({
    queryKey: runnerKeys.sessions(filters),
    queryFn: () => runnerService.getSessionHistory(filters),
    refetchInterval: (query) =>
      refetchMs === undefined || query.state.error ? false : refetchMs,
    refetchIntervalInBackground: false,
    retry: 1,
    retryDelay: 1000,
  });
}

/**
 * Deregister a runner. Closes its WebSocket and removes it from the fleet.
 */
export function useDeleteRunner() {
  const queryClient = useQueryClient();

  return useMutation<void, Error, string>({
    mutationFn: (runnerId: string) => runnerService.deleteRunner(runnerId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: runnerKeys.all });
      toast.success("Runner deregistered");
    },
    onError: (error) => {
      toast.error(error.message || "Failed to deregister runner");
    },
  });
}
