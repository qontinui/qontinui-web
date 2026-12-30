"use client";

import Link from "next/link";
import { BarChart3, FileText } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  overviewInterval,
  useAutomations,
  useOpenDeficiencyCount,
} from "@/hooks/useTesting";

import { AutomationsOverview } from "./AutomationsOverview";
import { FailingSteps } from "./FailingSteps";
import type { TestingPaths } from "./paths";
import { CHOOSE_PROJECT } from "./utils";

interface TestingDashboardProps {
  /** Null when the page knows none, as with an imported configuration. */
  projectId: string | null;
  paths: TestingPaths;
}

/** What `/testing` and `/projects/<projectId>/testing` show. */
export function TestingDashboard({ projectId, paths }: TestingDashboardProps) {
  return (
    <div className="h-[calc(100vh-44px)] flex flex-col bg-background overflow-hidden">
      {projectId === null ? (
        <>
          <Header />
          <p className="p-12 text-center text-muted-foreground">
            {CHOOSE_PROJECT}
          </p>
        </>
      ) : (
        <DashboardOfProject
          key={projectId}
          projectId={projectId}
          paths={paths}
        />
      )}
    </div>
  );
}

function Header({ children }: { children?: React.ReactNode }) {
  return (
    <header className="flex items-center justify-between px-6 py-3 border-b border-border shrink-0">
      <h1 className="text-lg font-semibold text-foreground">
        Your automations
      </h1>
      <div className="flex items-center gap-3">{children}</div>
    </header>
  );
}

function DashboardOfProject({
  projectId,
  paths,
}: {
  projectId: string;
  paths: TestingPaths;
}) {
  const automations = useAutomations(projectId, true);
  // The rest of the page keeps pace with the list.
  const interval = overviewInterval(automations.data);
  const deficiencies = useOpenDeficiencyCount(projectId, interval);
  const deficiencyLink = deficiencies.failure
    ? "Deficiencies"
    : deficiencies.data === 1
      ? "1 open deficiency"
      : deficiencies.data
        ? `${deficiencies.data} open deficiencies`
        : null;

  return (
    <>
      <Header>
        <Button asChild variant="outline" size="sm">
          <Link href={paths.runs} data-testid="testing-page-all-runs-btn">
            <FileText className="w-4 h-4 mr-2" />
            All runs
          </Link>
        </Button>
        {deficiencyLink && (
          <Button asChild variant="outline" size="sm">
            <Link
              href={paths.deficiencies}
              data-testid="testing-page-deficiencies-btn"
            >
              <BarChart3 className="w-4 h-4 mr-2" />
              {deficiencyLink}
            </Link>
          </Button>
        )}
      </Header>
      <main className="flex-1 space-y-8 overflow-y-auto px-6 py-4">
        <AutomationsOverview
          projectId={projectId}
          read={automations}
          paths={paths}
        />
        <FailingSteps
          projectId={projectId}
          runHref={paths.run}
          interval={interval}
        />
      </main>
    </>
  );
}
