/**
 * TanStack Query hooks for managing extractions
 */

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { extractionService } from "@/services/service-factory";
import type { ExtractionSessionCreate } from "@/services/extraction-service";

// Query keys for organizing cache
export const extractionKeys = {
  all: ["extractions"] as const,
  lists: () => [...extractionKeys.all, "list"] as const,
  list: (projectId: string) => [...extractionKeys.lists(), projectId] as const,
};

/**
 * Hook to fetch all extractions for a project
 */
export function useExtractions(projectId: string, enabled = true) {
  return useQuery({
    queryKey: extractionKeys.list(projectId),
    queryFn: async () => {
      try {
        const data = await extractionService.getExtractions(projectId);
        return data;
      } catch (error) {
        console.error("[useExtractions] Error fetching extractions:", error);
        throw error;
      }
    },
    enabled: enabled && !!projectId,
    placeholderData: (previousData) => previousData,
  });
}

/**
 * Hook to create a new extraction
 */
export function useCreateExtraction() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      projectId,
      data,
    }: {
      projectId: string;
      data: ExtractionSessionCreate;
    }) => {
      const result = await extractionService.createExtraction(projectId, data);
      return result;
    },
    onSuccess: (_newExtraction, { projectId }) => {
      // Invalidate and refetch extractions list for this project
      queryClient.invalidateQueries({
        queryKey: extractionKeys.list(projectId),
      });
    },
  });
}
