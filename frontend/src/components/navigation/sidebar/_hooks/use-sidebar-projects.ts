import { useCallback } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useAutomation } from "@/contexts/automation-context";
import { useProjects, useCreateProject } from "@/hooks/use-projects";
import { getProjectLoader } from "@/lib/project";
import { toast } from "sonner";
import { createLogger } from "@/lib/logger";

const logger = createLogger("UnifiedSidebar");

export function useSidebarProjects(propProjectId?: string | null) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { projectId: contextProjectId } = useAutomation();
  const { data: projects = [], isLoading: projectsLoading } = useProjects();
  const createProject = useCreateProject();

  const projectId =
    propProjectId ?? searchParams?.get("project") ?? contextProjectId ?? null;

  const currentProject = projects.find((p) => p.id === projectId) ?? null;

  const handleProjectChange = useCallback(
    async (newProjectId: string) => {
      // It saves the open project first, and stays there if that fails.
      const result = await getProjectLoader().switchTo(newProjectId);
      if (!result.ok && result.chooseAt) {
        router.push(result.chooseAt);
        return;
      }
      if (!result.ok) {
        toast.error("The project was not switched", {
          description: result.reason,
        });
        return;
      }
      const url = new URL(window.location.href);
      url.searchParams.set("project", newProjectId);
      router.push(url.pathname + url.search);
    },
    [router]
  );

  const handleCreateProject = useCallback(async () => {
    try {
      const newProject = await createProject.mutateAsync({
        name: `New Automation ${new Date().toLocaleDateString()}`,
        description: "A new automation workflow",
        configuration: {},
      });
      toast.success("Project created successfully");
      await handleProjectChange(newProject.id);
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
