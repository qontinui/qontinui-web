import { useCallback } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useAutomation } from "@/contexts/automation-context";
import { useActiveProjectId } from "@/hooks/use-active-project-id";
import { useProjects, useCreateProject } from "@/hooks/use-projects";
import { getProjectLoader } from "@/lib/project";
import { toast } from "sonner";
import { createLogger } from "@/lib/logger";

const logger = createLogger("UnifiedSidebar");

/** What an address names that belongs to one project. */
const OF_ONE_PROJECT = [
  "run",
  "run1",
  "run2",
  "runId",
  "automation",
  "workflow",
];

/**
 * The same page for another project. The runs and the automation in its address
 * belong to the old one and would be shown under the new one's name; the page
 * of a run gives way to the list of runs.
 */
function addressForProject(address: URL, projectId: string): string {
  const { searchParams } = address;
  for (const name of OF_ONE_PROJECT) searchParams.delete(name);
  searchParams.set("project", projectId);
  const path = address.pathname
    .replace(/^\/projects\/[^/]+/, `/projects/${projectId}`)
    .replace(/\/testing\/runs\/[^/]+$/, "/testing/runs");
  return path + address.search;
}

export function useSidebarProjects(propProjectId?: string | null) {
  const router = useRouter();
  const activeProjectId = useActiveProjectId();
  const {
    projectId: contextProjectId,
    setProjectId: setContextProjectId,
    setProjectName,
  } = useAutomation();
  const { data: projects = [], isLoading: projectsLoading } = useProjects();
  const createProject = useCreateProject();

  const projectId = propProjectId ?? activeProjectId;

  // An address under /projects/<id> names its project itself.
  const shownProjectId =
    usePathname()?.match(/^\/projects\/([^/]+)/)?.[1] ?? activeProjectId;

  const currentProject = projects.find((p) => p.id === projectId) ?? null;

  const handleProjectChange = useCallback(
    async (newProjectId: string) => {
      const loader = getProjectLoader();
      const success = await loader.load(newProjectId, {
        currentProjectId: contextProjectId,
      });

      if (!success) {
        toast.error("Failed to load project");
        return;
      }

      const newProject = projects.find((p) => p.id === newProjectId);
      setContextProjectId(newProjectId);
      if (newProject) {
        setProjectName(newProject.name);
      }
      const url = new URL(window.location.href);
      if (newProjectId === shownProjectId) {
        url.searchParams.set("project", newProjectId);
        router.push(url.pathname + url.search);
      } else {
        router.push(addressForProject(url, newProjectId));
      }
    },
    [
      contextProjectId,
      projects,
      setContextProjectId,
      setProjectName,
      router,
      shownProjectId,
    ]
  );

  const handleCreateProject = useCallback(async () => {
    try {
      const newProject = await createProject.mutateAsync({
        name: `New Automation ${new Date().toLocaleDateString()}`,
        description: "A new automation workflow",
        configuration: {},
      });
      handleProjectChange(newProject.id);
      toast.success("Project created successfully");
    } catch (error: unknown) {
      logger.error("Failed to create project:", error);
      toast.error(
        error instanceof Error ? error.message : "Failed to create project"
      );
    }
  }, [createProject, handleProjectChange]);

  return {
    projectId,
    projects,
    currentProject,
    projectsLoading,
    handleProjectChange,
    handleCreateProject,
  };
}
