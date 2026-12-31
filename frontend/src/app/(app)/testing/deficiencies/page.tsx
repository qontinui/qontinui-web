"use client";

export const dynamic = "force-dynamic";

import { Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { DeficiencyList } from "@/components/testing/DeficiencyList";
import { WhoseDeficiencies } from "@/components/testing/WhoseDeficiencies";
import { RequireProject } from "@/components/require-project";
import { useActiveProjectId, withProject } from "@/hooks/use-active-project-id";
import { ArrowLeft } from "lucide-react";

function DeficienciesPageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const projectId = useActiveProjectId();
  const testRunId = searchParams.get("run");

  return (
    <RequireProject pageName="Deficiencies">
      <div className="h-[calc(100vh-44px)] flex flex-col bg-background overflow-hidden">
        <header className="flex items-center justify-between px-6 py-3 border-b border-border shrink-0">
          <div className="flex items-center gap-3">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => router.push(withProject("/testing", projectId))}
              data-testid="testing-page-deficiencies-back-btn"
            >
              <ArrowLeft className="w-4 h-4 mr-1" />
              Back
            </Button>
            <h1 className="text-lg font-semibold text-foreground">
              Deficiency Management
            </h1>
          </div>
        </header>

        <main className="flex-1 overflow-y-auto p-6">
          {projectId === null ? (
            <p>Choose a project to see its deficiencies.</p>
          ) : (
            <>
              <WhoseDeficiencies
                isOneRun={!!testRunId}
                allHref={withProject("/testing/deficiencies", projectId)}
              />
              <DeficiencyList
                projectId={projectId}
                testRunId={testRunId || undefined}
              />
            </>
          )}
        </main>
      </div>
    </RequireProject>
  );
}

export default function DeficienciesPage() {
  return (
    <Suspense fallback={null}>
      <DeficienciesPageContent />
    </Suspense>
  );
}
