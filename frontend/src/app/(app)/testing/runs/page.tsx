"use client";

export const dynamic = "force-dynamic";

import { Suspense } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { TestRunsList } from "@/components/testing/TestRunsList";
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
            <h1 className="text-lg font-semibold text-foreground">
              All Test Runs
            </h1>
          </div>
        </header>

        <main className="flex-1 overflow-y-auto p-6">
          <div className="mb-6">
            <p className="text-sm text-muted-foreground">
              View all historical test runs for this project
            </p>
          </div>

          <TestRunsList projectId={projectId || undefined} />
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
