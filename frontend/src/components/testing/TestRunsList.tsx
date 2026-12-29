"use client";

import { useState } from "react";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { format } from "date-fns";
import { useRouter } from "next/navigation";
import type { TestRunFilters } from "@/services/testing-service";
import { ExportRunButton } from "./ExportRunButton";
import { RunStatusBadge } from "./RunStatusBadge";
import { formatRunDuration } from "./utils";

interface TestRunsListProps {
  projectId?: string;
  workflowId?: string;
}

export function TestRunsList({ projectId, workflowId }: TestRunsListProps) {
  const router = useRouter();
  const [filters, setFilters] = useState<TestRunFilters>({
    project_id: projectId,
    workflow_id: workflowId,
    page: 1,
    page_size: 10,
    sort_by: "created_at",
    sort_order: "desc",
  });

  const [statusFilter, setStatusFilter] = useState<string>("all");

  const { data, isLoading, error } = useTestRuns(filters);

  const handlePageChange = (newPage: number) => {
    setFilters((prev) => ({ ...prev, page: newPage }));
  };

  const handleStatusFilterChange = (value: string) => {
    setStatusFilter(value);
    setFilters((prev) => ({
      ...prev,
      status:
        value === "all"
          ? undefined
          : (value as "running" | "completed" | "failed"),
      page: 1,
    }));
  };

  if (isLoading) {
    return (
      <Card className="bg-surface-raised/50 border-border-subtle/50">
        <CardContent className="p-12 text-center">
          <div className="text-text-muted">Loading test runs...</div>
        </CardContent>
      </Card>
    );
  }

  if (error) {
    return (
      <Card className="bg-surface-raised/50 border-border-subtle/50">
        <CardContent className="p-12 text-center">
          <div className="text-red-400">
            Error loading test runs: {error.message}
          </div>
        </CardContent>
      </Card>
    );
  }

  const runs = data?.items || [];
  const totalPages = data?.total_pages || 1;
  const currentPage = data?.page || 1;

  return (
    <Card className="bg-surface-raised/50 border-border-subtle/50">
      <CardHeader>
        <div className="flex items-center justify-between">
          <CardTitle className="text-xl">Test Runs</CardTitle>
          <div className="flex items-center gap-2">
            <Select
              value={statusFilter}
              onValueChange={handleStatusFilterChange}
            >
              <SelectTrigger className="w-[150px] bg-surface-canvas/50 border-border-default">
                <SelectValue placeholder="Filter by status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Status</SelectItem>
                <SelectItem value="completed">Completed</SelectItem>
                <SelectItem value="failed">Failed</SelectItem>
                <SelectItem value="running">Running</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {runs.length === 0 ? (
          <div className="text-center py-12 text-text-muted">
            No test runs found. Run your first test to see results here.
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow className="border-border-subtle/50">
                    <TableHead>Status</TableHead>
                    <TableHead>Workflow</TableHead>
                    <TableHead>Started</TableHead>
                    <TableHead>Duration</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {runs.map((run) => (
                    <TableRow
                      key={run.id}
                      className="border-border-subtle/50 hover:bg-surface-raised/30 cursor-pointer"
                      onClick={() => router.push(`/testing/runs/${run.id}`)}
                    >
                      <TableCell>
                        <RunStatusBadge status={run.status} />
                      </TableCell>
                      <TableCell>
                        <div className="font-medium">{run.workflow_name}</div>
                      </TableCell>
                      <TableCell>
                        <div className="text-sm text-text-muted">
                          {format(
                            new Date(run.start_time),
                            "MMM dd, yyyy HH:mm"
                          )}
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="text-sm">
                          {formatRunDuration(run.duration_seconds)}
                        </div>
                      </TableCell>
                      <TableCell className="text-right">
                        <ExportRunButton runId={run.id} iconOnly />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>

            {/* Pagination */}
            {totalPages > 1 && (
              <div className="flex items-center justify-between mt-6">
                <div className="text-sm text-text-muted">
                  Page {currentPage} of {totalPages}
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => handlePageChange(currentPage - 1)}
                    disabled={currentPage === 1}
                    className="border-border-default hover:border-brand-primary hover:text-brand-primary"
                  >
                    <ChevronLeft className="w-4 h-4" />
                    Previous
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => handlePageChange(currentPage + 1)}
                    disabled={currentPage === totalPages}
                    className="border-border-default hover:border-brand-primary hover:text-brand-primary"
                  >
                    Next
                    <ChevronRight className="w-4 h-4" />
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
