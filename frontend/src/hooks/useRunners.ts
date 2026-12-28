import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { runnerService } from "@/services/service-factory";
import type { Runner } from "@qontinui/shared-types";
import { isReachable, ONLINE_STATUS_FILTER } from "@/lib/runners/reachability";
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
  list: (status?: string) => [...runnerKeys.all, "list", status ?? ""] as const,
  online: () => [...runnerKeys.all, "online"] as const,
  registered: () => [...runnerKeys.all, "registered"] as const,
  sessions: (filters: DeviceConnectionFilters) =>
    [...runnerKeys.all, "sessions", filters] as const,
};

const REGISTERED_REFETCH_MS = 30000;

/**
 * Fetch every device paired to the account, reachable or not. The `/runners`
 * list, its counts and the session-history names all read this one query, so
 * they describe the same snapshot. A failed read keeps the last rows and keeps
 * polling, so the list recovers without a click.
 */
export function useRegisteredDevices() {
  return useQuery<RegisteredDevice[], Error>({
    queryKey: runnerKeys.registered(),
    queryFn: () => runnerService.getRunners(),
    refetchInterval: REGISTERED_REFETCH_MS,
    refetchIntervalInBackground: false,
  });
}

/**
 * Fetch online runners with auto-refresh. "Online" is `isReachable()`.
 */
export function useOnlineRunners(refetchInterval: number = 30000) {
  return useQuery<Runner[], Error>({
    queryKey: runnerKeys.online(),
    queryFn: async () =>
      (await runnerService.getRunners(ONLINE_STATUS_FILTER)).filter(
        isReachable
      ),
    refetchInterval: (query) => {
      // Stop auto-refresh if there's an error (server offline)
      if (query.state.error) return false;
      return refetchInterval;
    },
    refetchIntervalInBackground: false,
  });
}

/**
 * Fetch runner-session audit log with pagination.
 */
export function useRunnerSessions(filters: DeviceConnectionFilters = {}) {
  return useQuery<DeviceConnectionHistory, Error>({
    queryKey: runnerKeys.sessions(filters),
    queryFn: () => runnerService.getSessionHistory(filters),
  });
}

/**
 * Deregister a runner. Closes its WebSocket and removes it from the fleet.
 * `toasts: false` is for a caller that shows each device's outcome itself.
 */
export function useDeleteRunner({ toasts = true } = {}) {
  const queryClient = useQueryClient();

  return useMutation<void, Error, string>({
    mutationFn: (runnerId: string) => runnerService.deleteRunner(runnerId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: runnerKeys.all });
      if (toasts) toast.success("Runner deregistered");
    },
    onError: (error) => {
      if (toasts) toast.error(error.message || "Failed to deregister runner");
    },
  });
}
