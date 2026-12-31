/**
 * useProjectLoader Hook
 *
 * Single Responsibility: React hook for project loading.
 * Delegates core logic to ProjectLoaderService.
 */

import { useEffect, useState, useCallback, useRef } from "react";
import { useSearchParams } from "next/navigation";
import { useAutomationStore } from "@/stores/automation";
import { getProjectLoader, type LoadingContext } from "@/lib/project";
import { projectLogger } from "@/lib/project-logger";
import { toast } from "sonner";

interface UseProjectLoaderResult {
  /** Current project ID from backend (can be UUID string or numeric string) */
  projectId: string | null;
  /** Project ID from URL (string) */
  projectIdFromUrl: string | null;
  /**
   * Whether a project is being loaded that is not on the page yet. While one is
   * only loaded again it stays there: a fallback in place of the page would
   * throw away what the user has typed and not confirmed yet.
   */
  isLoading: boolean;
  /** Last error that occurred during loading */
  error: string | null;
  /** Manually trigger a reload of the current project */
  reloadProject: () => Promise<void>;
  /** Full loading context from state machine */
  loadingContext: LoadingContext;
}

export function useProjectLoader(): UseProjectLoaderResult {
  const searchParams = useSearchParams();
  const loader = getProjectLoader();

  // Get context project ID from store
  const contextProjectId = useAutomationStore((state) => state.projectId);

  // Track loading context
  const [loadingContext, setLoadingContext] = useState<LoadingContext>(
    loader.getContext()
  );

  // What this effect last asked for, so it asks once per address
  const lastRequestRef = useRef<string | null>(null);

  // Extract project ID and force-reload flag from URL
  const projectIdFromUrl = searchParams?.get("project") || null;
  const forceBackend = searchParams?.get("forceBackend") === "true";

  projectLogger.urlHandler("Extracted project ID from URL", {
    projectIdFromUrl,
    contextProjectId,
    loaderState: loadingContext.state,
  });

  // Subscribe to loader state changes
  useEffect(() => {
    const unsubscribe = loader.subscribe((context) => {
      setLoadingContext(context);

      // Show toast on error
      if (context.state === "error" && context.error) {
        // One toast, however many components of the page use this hook
        toast.error("Failed to load project", { id: "project-load-failed" });
      }
    });

    return unsubscribe;
  }, [loader]);

  // Load project when URL or context changes
  useEffect(() => {
    const projectIdToLoad = projectIdFromUrl || contextProjectId;

    if (!projectIdToLoad) {
      projectLogger.urlHandler("No project ID to load", {
        projectIdFromUrl,
        contextProjectId,
      });
      return;
    }

    const request = `${projectIdToLoad}|${forceBackend}`;
    if (lastRequestRef.current === request) return;
    lastRequestRef.current = request;

    projectLogger.urlHandler("Triggering project load", {
      projectIdToLoad,
      source: projectIdFromUrl ? "url" : "context",
      forceBackend,
    });

    // forceBackend=true in the URL: the server's version is the newer one
    void loader.load(projectIdToLoad, { force: forceBackend });
  }, [projectIdFromUrl, contextProjectId, loader, forceBackend]);

  // Manual reload function
  const reloadProject = useCallback(async () => {
    const projectIdToReload = projectIdFromUrl || contextProjectId;
    if (projectIdToReload) {
      await loader.load(projectIdToReload, { force: true });
    }
  }, [projectIdFromUrl, contextProjectId, loader]);

  return {
    projectId: loader.getLoadedProjectId(),
    projectIdFromUrl,
    isLoading:
      loader.getLoadedProjectId() !== loadingContext.projectId &&
      loadingContext.state !== "idle" &&
      loadingContext.state !== "loaded" &&
      loadingContext.state !== "error",
    error: loadingContext.error,
    reloadProject,
    loadingContext,
  };
}
