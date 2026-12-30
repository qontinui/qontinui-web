"use client";

export const dynamic = "force-dynamic";

import { useParams } from "next/navigation";

import { projectPaths } from "@/components/testing/paths";
import { TestingDashboard } from "@/components/testing/TestingDashboard";

export default function ProjectTestingPage() {
  const { projectId } = useParams<{ projectId: string }>();
  return (
    <TestingDashboard projectId={projectId} paths={projectPaths(projectId)} />
  );
}
