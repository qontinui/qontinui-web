/**
 * useCodeExecutionFiles Hook
 *
 * Lists a project's Python files for code execution actions, from
 * GET /api/v1/projects/{project_id}/files.
 */

import { useState, useCallback, useEffect, useRef } from "react";
import { PythonFile } from "@/components/code-execution/PythonFileBrowser";
import { httpClient } from "@/services/service-factory";
import { ApiConfig } from "@/services/api-config";
import { backendError } from "@/lib/errors/backend-error-message";

// Use empty string for relative URLs through Next.js proxy for proper cookie forwarding
const API_BASE_URL = ApiConfig.API_BASE_URL;

const NO_FILES: PythonFile[] = [];

interface ListFilesResponse {
  files: Array<{
    path: string;
    name: string;
    size_bytes: number;
    extension: string;
    modified_at: string | null;
  }>;
}

export interface UseCodeExecutionFilesOptions {
  /** Project ID */
  projectId?: string;
  /** Auto-load files on mount */
  autoLoad?: boolean;
  /** Enable auto-refresh (interval in ms) */
  autoRefresh?: number;
}

export function useCodeExecutionFiles(
  options: UseCodeExecutionFilesOptions = {}
) {
  const { projectId, autoLoad = true, autoRefresh } = options;

  const [loaded, setLoaded] = useState<{
    projectId?: string;
    files: PythonFile[];
  }>({ files: [] });
  // Another project's list is never shown, not even while this one loads.
  const files = loaded.projectId === projectId ? loaded.files : NO_FILES;
  // Only the newest request may change the state.
  const newestRequest = useRef(0);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /**
   * Fetch list of Python files from backend
   */
  const fetchFiles = useCallback(async () => {
    if (!projectId) {
      setError("No project ID provided");
      return;
    }

    const request = ++newestRequest.current;
    setIsLoading(true);
    setError(null);

    try {
      const response = await httpClient.fetch(
        `${API_BASE_URL}/api/v1/projects/${projectId}/files`
      );

      if (!response.ok) {
        throw await backendError(response);
      }

      const data: ListFilesResponse = await response.json();

      // Transform to PythonFile format
      const pythonFiles: PythonFile[] = data.files
        .filter((file) => file.extension === ".py")
        .map((file) => ({
          path: file.path,
          name: file.name,
          size: file.size_bytes,
          lastModified: file.modified_at,
          isValid: true, // Assume valid from server response
        }))
        .sort((a, b) => a.path.localeCompare(b.path));

      if (request !== newestRequest.current) return;
      setLoaded({ projectId, files: pythonFiles });
      setError(null);
    } catch (err: unknown) {
      if (request !== newestRequest.current) return;
      console.error("[useCodeExecutionFiles] Error fetching files:", err);
      const errorMessage =
        err instanceof Error ? err.message : "Failed to load Python files";
      setError(errorMessage);
      setLoaded({ projectId, files: [] });
    } finally {
      if (request === newestRequest.current) setIsLoading(false);
    }
  }, [projectId]);

  /**
   * Refresh file list
   */
  const refresh = useCallback(() => {
    fetchFiles();
  }, [fetchFiles]);

  // Auto-load on mount
  useEffect(() => {
    if (autoLoad && projectId) {
      fetchFiles();
    }
  }, [autoLoad, projectId, fetchFiles]);

  // Auto-refresh interval
  useEffect(() => {
    if (autoRefresh && autoRefresh > 0 && projectId) {
      const intervalId = setInterval(() => {
        fetchFiles();
      }, autoRefresh);

      return () => clearInterval(intervalId);
    }
    return undefined;
  }, [autoRefresh, projectId, fetchFiles]);

  return {
    files,
    isLoading,
    error,
    fetchFiles,
    refresh,
  };
}
