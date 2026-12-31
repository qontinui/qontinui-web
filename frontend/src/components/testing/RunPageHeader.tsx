"use client";

import { useRouter } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { TestRunOverview } from "@/services/testing-service";

import { ExportRunButton } from "./ExportRunButton";

interface RunPageHeaderProps {
  runId: string;
  /** Left out until the run is read. */
  run?: TestRunOverview;
  /** The list that "Back" leads to. */
  runsHref: string;
}

/** The head of both pages of a run. */
export function RunPageHeader({ runId, run, runsHref }: RunPageHeaderProps) {
  const router = useRouter();
  return (
    <header className="flex items-center justify-between px-6 py-3 border-b border-border shrink-0">
      <div className="flex items-center gap-3">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => router.push(runsHref)}
          data-testid="testing-page-run-details-back-btn"
        >
          <ArrowLeft className="w-4 h-4 mr-1" />
          Back
        </Button>
        <h1 className="text-lg font-semibold text-foreground">
          Test Run Details
        </h1>
      </div>
      {run && <ExportRunButton runId={runId} />}
    </header>
  );
}
