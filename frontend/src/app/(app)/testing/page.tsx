"use client";

export const dynamic = "force-dynamic";

import { Suspense } from "react";

import { RequireProject } from "@/components/require-project";
import { globalPaths } from "@/components/testing/paths";
import { TestingDashboard } from "@/components/testing/TestingDashboard";
import { useActiveProjectId } from "@/hooks/use-active-project-id";

function TestingPageContent() {
  const projectId = useActiveProjectId();
  return (
    <RequireProject pageName="Test Runs">
      <TestingDashboard projectId={projectId} paths={globalPaths(projectId)} />
    </RequireProject>
  );
}

export default function TestingPage() {
  return (
    <Suspense fallback={null}>
      <TestingPageContent />
    </Suspense>
  );
}
