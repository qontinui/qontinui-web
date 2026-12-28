"use client";

import { useState } from "react";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Loader2,
  Calendar,
  WifiOff,
  RefreshCw,
} from "lucide-react";
import { useRegisteredDevices, useRunnerSessions } from "@/hooks/useRunners";
import { formatDuration, formatRelativeTime } from "@/utils/formatDuration";
import { exportRunnerSessionsCSV } from "@/utils/exportCSV";
import type { DeviceConnectionFilters } from "@/types/runner";

/**
 * Session History table, read from `GET /api/v1/devices/connections`. That
 * route serves device ids only; names are joined from the paired-device list,
 * and a device no longer in it shows its id.
 */
export function ConnectionHistoryTable() {
  const [filters, setFilters] = useState<DeviceConnectionFilters>({
    limit: 25,
    offset: 0,
  });

  const [pageSize, setPageSize] = useState(25);

  const { data, isLoading, error, refetch, isRefetching } =
    useRunnerSessions(filters);

  const { data: devices } = useRegisteredDevices();
  const nameOf = (deviceId: string) =>
    devices?.find((d) => d.id === deviceId)?.name;

  const handlePageSizeChange = (newSize: number) => {
    setPageSize(newSize);
    setFilters({ ...filters, limit: newSize, offset: 0 });
  };

  const handleNextPage = () => {
    const limit = filters.limit ?? 25;
    const offset = filters.offset ?? 0;
    if (data && offset + limit < data.total) {
      setFilters({ ...filters, offset: offset + limit });
    }
  };

  const handlePrevPage = () => {
    const limit = filters.limit ?? 25;
    const offset = filters.offset ?? 0;
    if (offset > 0) {
      setFilters({
        ...filters,
        offset: Math.max(0, offset - limit),
      });
    }
  };

  const handleExport = () => {
    if (data) {
      exportRunnerSessionsCSV(data.connections, nameOf);
    }
  };

  const limit = filters.limit ?? 25;
  const offset = filters.offset ?? 0;
  const currentPage = Math.floor(offset / limit) + 1;
  const totalPages = data ? Math.ceil(data.total / limit) : 0;

  if (error) {
    const isConnectionError =
      error.message?.includes("fetch failed") ||
      error.message?.includes("proxy") ||
      error.message?.includes("network");
    return (
      <Card className="bg-surface-raised border-border-subtle p-12">
        <div className="text-center">
          <WifiOff className="w-16 h-16 mx-auto text-text-muted mb-4" />
          <h3 className="text-[14px] font-semibold text-text-muted mb-2">
            {isConnectionError
              ? "Unable to Connect to Server"
              : "Failed to Load History"}
          </h3>
          <p className="text-text-muted mb-6 max-w-md mx-auto">
            {isConnectionError
              ? "The backend server appears to be offline or unreachable. Please ensure the server is running and try again."
              : error.message ||
                "An unexpected error occurred while loading session history."}
          </p>
          <Button
            onClick={() => refetch()}
            disabled={isRefetching}
            className="bg-brand-primary hover:bg-brand-primary/80 text-black"
          >
            {isRefetching ? (
              <>
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                Retrying...
              </>
            ) : (
              <>
                <RefreshCw className="w-4 h-4 mr-2" />
                Try Again
              </>
            )}
          </Button>
        </div>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <Button
          onClick={handleExport}
          variant="outline"
          className="border-border-default"
          disabled={!data || data.connections.length === 0}
        >
          <Download className="w-4 h-4 mr-2" />
          Export CSV
        </Button>
      </div>

      {/* Table */}
      <Card className="bg-surface-raised border-border-subtle">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow className="border-border-subtle hover:bg-transparent">
                <TableHead className="text-text-muted">Runner</TableHead>
                <TableHead className="text-text-muted">Connected</TableHead>
                <TableHead className="text-text-muted">Disconnected</TableHead>
                <TableHead className="text-text-muted">Duration</TableHead>
                <TableHead className="text-text-muted">IP Address</TableHead>
                <TableHead className="text-text-muted">Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableRow>
                  <TableCell colSpan={6} className="text-center py-12">
                    <Loader2 className="w-6 h-6 animate-spin mx-auto text-brand-primary" />
                    <p className="text-text-muted mt-2">
                      Loading session history...
                    </p>
                  </TableCell>
                </TableRow>
              ) : !data || data.connections.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="text-center py-12">
                    <Calendar className="w-12 h-12 mx-auto text-text-muted mb-3" />
                    <p className="text-text-muted">No session history found</p>
                  </TableCell>
                </TableRow>
              ) : (
                data.connections.map((session) => {
                  const isActive = !session.disconnected_at;
                  const duration = isActive
                    ? "Active"
                    : session.duration_seconds === null
                      ? "Unknown"
                      : formatDuration(session.duration_seconds);
                  const name = nameOf(session.device_id);

                  return (
                    <TableRow
                      key={session.id}
                      className="border-border-subtle hover:bg-surface-canvas"
                    >
                      <TableCell className="font-medium text-white">
                        {name || (
                          <span className="font-mono text-xs">
                            {session.device_id}
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="text-text-muted">
                        {formatRelativeTime(session.connected_at)}
                      </TableCell>
                      <TableCell className="text-text-muted">
                        {session.disconnected_at
                          ? formatRelativeTime(session.disconnected_at)
                          : "—"}
                      </TableCell>
                      <TableCell className="text-text-muted">
                        {duration}
                      </TableCell>
                      <TableCell className="text-text-muted font-mono text-xs">
                        {session.ip_address || "Unknown"}
                      </TableCell>
                      <TableCell>
                        {isActive ? (
                          <Badge
                            variant="outline"
                            className="border-brand-success/50 text-brand-success"
                          >
                            Active
                          </Badge>
                        ) : (
                          <Badge
                            variant="outline"
                            className="border-border-default text-text-muted"
                          >
                            Disconnected
                          </Badge>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </div>

        {/* Pagination */}
        {data && data.connections.length > 0 && (
          <div className="border-t border-border-subtle p-4 flex items-center justify-between">
            <div className="flex items-center gap-4">
              <span className="text-sm text-text-muted">
                Showing {offset + 1} to {Math.min(offset + limit, data.total)}{" "}
                of {data.total} results
              </span>
              <div className="flex items-center gap-2">
                <span className="text-sm text-text-muted">Rows per page:</span>
                <select
                  aria-label="Rows per page"
                  value={pageSize}
                  onChange={(e) => handlePageSizeChange(Number(e.target.value))}
                  className="px-2 py-1 bg-surface-canvas border border-border-default rounded text-white text-sm"
                >
                  <option value={10}>10</option>
                  <option value={25}>25</option>
                  <option value={50}>50</option>
                  <option value={100}>100</option>
                </select>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <span className="text-sm text-text-muted">
                Page {currentPage} of {totalPages}
              </span>
              <Button
                variant="outline"
                size="sm"
                onClick={handlePrevPage}
                aria-label="Previous page"
                disabled={offset === 0}
                className="border-border-default"
              >
                <ChevronLeft className="w-4 h-4" />
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={handleNextPage}
                aria-label="Next page"
                disabled={offset + limit >= data.total}
                className="border-border-default"
              >
                <ChevronRight className="w-4 h-4" />
              </Button>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
