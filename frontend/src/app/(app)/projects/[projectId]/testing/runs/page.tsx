"use client";

export const dynamic = "force-dynamic";

import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, FlaskConical } from "lucide-react";

import { projectPaths } from "@/components/testing/paths";
import { TestRunsList } from "@/components/testing/TestRunsList";
import { Button } from "@/components/ui/button";

export default function ProjectRunsPage() {
  const { projectId } = useParams<{ projectId: string }>();

  return (
    <div className="h-[calc(100vh-44px)] flex flex-col bg-background overflow-hidden">
      <header className="flex items-center justify-between px-6 py-3 border-b border-border shrink-0">
        <div className="flex items-center gap-3">
          <Button asChild variant="ghost" size="sm">
            <Link href={`/projects/${projectId}/testing`}>
              <ArrowLeft className="w-4 h-4 mr-1" />
              Back
            </Link>
          </Button>
          <h1 className="text-lg font-semibold text-foreground">All runs</h1>
        </div>
        <Button asChild variant="outline" size="sm">
          <Link href={`/projects/${projectId}/testing/integration`}>
            <FlaskConical className="w-4 h-4 mr-2" />
            Integration Tests
          </Link>
        </Button>
      </header>

      <main className="flex-1 overflow-y-auto p-6">
        <TestRunsList
          projectId={projectId}
          runHref={projectPaths(projectId).run}
        />
      </main>
    </div>
  );
}
