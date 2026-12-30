"use client";

export const dynamic = "force-dynamic";

import { Suspense } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { globalPaths } from "@/components/testing/paths";
import { TestRunsList } from "@/components/testing/TestRunsList";
import { CHOOSE_PROJECT } from "@/components/testing/utils";
import { RequireProject } from "@/components/require-project";
import { useActiveProjectId, withProject } from "@/hooks/use-active-project-id";
import { ArrowLeft } from "lucide-react";

function TestRunsPageContent() {
  const router = useRouter();
  const projectId = useActiveProjectId();

  return (
    <RequireProject pageName="Test Runs">
      <div className="h-[calc(100vh-44px)] flex flex-col bg-background overflow-hidden">
        <header className="flex items-center justify-between px-6 py-3 border-b border-border shrink-0">
          <div className="flex items-center gap-3">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => router.push(withProject("/testing", projectId))}
              data-testid="testing-page-runs-back-btn"
            >
              <ArrowLeft className="w-4 h-4 mr-1" />
              Back
            </Button>
            <h1 className="text-lg font-semibold text-foreground">All runs</h1>
          </div>
        </header>

        <main className="flex-1 overflow-y-auto p-6">
          {projectId === null ? (
            <p className="p-12 text-center text-muted-foreground">
              {CHOOSE_PROJECT}
            </p>
          ) : (
            <TestRunsList
              projectId={projectId}
              runHref={globalPaths(projectId).run}
            />
          )}
        </main>
      </div>
    </RequireProject>
  );
}

export default function TestRunsPage() {
  return (
    <Suspense fallback={null}>
      <TestRunsPageContent />
    </Suspense>
  );
}
