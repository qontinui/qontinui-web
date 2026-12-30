"use client";

import { useEffect, useRef, useState } from "react";
import { LoadFailureWithRetry } from "@/components/overview/LoadFailureWithRetry";
import { useTestRuns } from "@/hooks/useTesting";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { GitCompare } from "lucide-react";
import { format } from "date-fns";

/** Only the newest runs are offered. */
const RUNS_OFFERED = 50;

interface ComparisonSelectorProps {
  projectId: string;
  /** The two runs that are compared now, `null` before there are any. */
  comparedRun1Id: string | null;
  comparedRun2Id: string | null;
  onCompare: (run1Id: string, run2Id: string) => void;
}

export function ComparisonSelector({
  projectId,
  comparedRun1Id,
  comparedRun2Id,
  onCompare,
}: ComparisonSelectorProps) {
  const [picked1Id, setRun1Id] = useState(comparedRun1Id);
  const [picked2Id, setRun2Id] = useState(comparedRun2Id);

  // The browser's own Back changes what is compared, and the boxes follow.
  useEffect(() => {
    setRun1Id(comparedRun1Id);
    setRun2Id(comparedRun2Id);
  }, [comparedRun1Id, comparedRun2Id]);

  const read = useTestRuns({ project_id: projectId, page_size: RUNS_OFFERED });
  const runsData = read.data;
  const titleRef = useRef<HTMLDivElement>(null);

  const runs = runsData?.items || [];
  const offered = (id: string | null) =>
    runs.find((run) => run.id === id)?.id ?? "";
  const run1Id = offered(picked1Id);
  const run2Id = offered(picked2Id);
  // A box has no name to show for a run that is compared but not offered.
  const emptyBox = (id: string | null, request: string) =>
    id && runsData ? `Not among the newest ${RUNS_OFFERED} runs` : request;

  const handleCompare = () => {
    if (run1Id && run2Id) {
      onCompare(run1Id, run2Id);
    }
  };

  const handleQuickComparison = (type: "previous" | "baseline") => {
    if (runs.length < 2) return;

    if (type === "previous") {
      // Compare most recent with second most recent
      const run1 = runs[1];
      const run2 = runs[0];
      if (run1 && run2) {
        setRun1Id(run1.id);
        setRun2Id(run2.id);
        onCompare(run1.id, run2.id);
      }
    } else if (type === "baseline") {
      // Compare most recent with oldest
      const run1 = runs[runs.length - 1];
      const run2 = runs[0];
      if (run1 && run2) {
        setRun1Id(run1.id);
        setRun2Id(run2.id);
        onCompare(run1.id, run2.id);
      }
    }
  };

  return (
    <Card className="bg-surface-raised/50 border-border-subtle/50">
      <CardHeader>
        <CardTitle ref={titleRef} className="text-xl flex items-center gap-2">
          <GitCompare className="w-5 h-5" />
          Compare Test Runs
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <LoadFailureWithRetry
          what="the runs"
          read={read}
          focusAfterwards={titleRef}
        />
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-2">
            <p className="text-sm text-text-muted">Baseline Run</p>
            <Select value={run1Id} onValueChange={setRun1Id}>
              <SelectTrigger className="bg-surface-canvas/50 border-border-default">
                <SelectValue
                  placeholder={emptyBox(picked1Id, "Select baseline run")}
                />
              </SelectTrigger>
              <SelectContent>
                {runs.map((run) => (
                  <SelectItem key={run.id} value={run.id}>
                    {run.workflow_name} -{" "}
                    {format(new Date(run.start_time), "MMM dd, yyyy HH:mm")}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <p className="text-sm text-text-muted">Comparison Run</p>
            <Select value={run2Id} onValueChange={setRun2Id}>
              <SelectTrigger className="bg-surface-canvas/50 border-border-default">
                <SelectValue
                  placeholder={emptyBox(picked2Id, "Select comparison run")}
                />
              </SelectTrigger>
              <SelectContent>
                {runs.map((run) => (
                  <SelectItem key={run.id} value={run.id}>
                    {run.workflow_name} -{" "}
                    {format(new Date(run.start_time), "MMM dd, yyyy HH:mm")}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Button
            onClick={handleCompare}
            disabled={!run1Id || !run2Id || run1Id === run2Id}
            className="bg-brand-primary text-black hover:bg-brand-primary/80"
          >
            <GitCompare className="w-4 h-4 mr-2" />
            Compare Runs
          </Button>

          {runs.length >= 2 && (
            <>
              <Button
                onClick={() => handleQuickComparison("previous")}
                variant="outline"
                className="border-border-default hover:border-brand-primary hover:text-brand-primary"
              >
                Compare with Previous
              </Button>

              {runs.length > 2 && (
                <Button
                  onClick={() => handleQuickComparison("baseline")}
                  variant="outline"
                  className="border-border-default hover:border-brand-primary hover:text-brand-primary"
                >
                  Compare with Baseline
                </Button>
              )}
            </>
          )}
        </div>

        {run1Id === run2Id && run1Id && (
          <div className="text-sm text-yellow-400 bg-yellow-500/10 p-2 rounded">
            Please select two different test runs to compare
          </div>
        )}
      </CardContent>
    </Card>
  );
}
