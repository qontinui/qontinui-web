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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { FilterTabs } from "@/components/console/FilterTabs";
import { RefreshButton } from "@/components/console/RefreshButton";
import { absoluteTime, relativeTime } from "@/components/console/time";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Loader2,
  WifiOff,
  RefreshCw,
} from "lucide-react";
import { useRegisteredDevices, useRunnerSessions } from "@/hooks/useRunners";
import { isReachable } from "@/lib/runners/reachability";
import { formatDuration } from "@/utils/formatDuration";
import { exportRunnerSessionsCSV } from "@/utils/exportCSV";
import type { DeviceConnection } from "@/types/runner";
import {
  AWAY_ROW_LIMIT,
  isAwayRecently,
  newestOpenRows,
  timeAway,
  type RunnerAway,
} from "./timeAway";
import { TimeAwaySummary, clockTime, longestAwayMs } from "./TimeAwaySummary";

const ALL = "all";
/** Buttons shown before the rest of the runners move into the list. */
const MAX_BUTTONS = 8;
/** The times away are read again this often, so a drop does not go unseen. */
const AWAY_REFETCH_MS = 60_000;

function Moment({ iso }: { iso: string }) {
  return (
    <span title={absoluteTime(iso)}>
      <span className="whitespace-nowrap text-foreground">
        {clockTime(iso)}
      </span>{" "}
      <span className="whitespace-nowrap">
        {relativeTime(iso, { absent: "" })}
      </span>
    </span>
  );
}

/**
 * Connection history, read from `GET /api/v1/devices/connections`. That
 * route serves device ids only; names are joined from the paired-device list,
 * and a device no longer in it shows its id.
 */
export function ConnectionHistoryTable() {
  const [runner, setRunner] = useState(ALL);
  const [pageSize, setPageSize] = useState(25);
  const [offset, setOffset] = useState(0);

  const { data, isLoading, error, refetch, isRefetching, dataUpdatedAt } =
    useRunnerSessions({
      ...(runner === ALL ? {} : { device_id: runner }),
      limit: pageSize,
      offset,
    });
  // The newest rows of every runner, whatever the table is filtered to.
  const recent = useRunnerSessions(
    { limit: AWAY_ROW_LIMIT, offset: 0 },
    { refetchMs: AWAY_REFETCH_MS }
  );
  const {
    data: devices,
    error: devicesError,
    refetch: refetchDevices,
    dataUpdatedAt: devicesUpdatedAt,
  } = useRegisteredDevices();
  const deviceOf = (id: string) => devices?.find((d) => d.id === id);
  const nameOf = (id: string) => deviceOf(id)?.name;
  /** The name, with the start of the id where the name alone is not enough. */
  const labelOf = (id: string) => {
    const name = nameOf(id);
    if (!name) return id.slice(0, 8);
    const shared = devices!.filter((d) => d.name === name).length > 1;
    return shared ? `${name} ${id.slice(0, 8)}` : name;
  };

  const show = (next: string) => {
    setRunner(next);
    setOffset(0);
  };
  const refresh = () =>
    Promise.all([refetch(), recent.refetch(), refetchDevices()]);

  /** Null while the device list has not been read. */
  const isOnline = (id: string): boolean | null => {
    if (!devices || devicesError) return null;
    const device = deviceOf(id);
    // The list may serve a status it could not read.
    if (!device || (device.derivedStatus as string) === "unknown") return null;
    return isReachable(device);
  };
  const offlineMark = (id: string) =>
    isOnline(id) === false ? `${labelOf(id)} (offline)` : labelOf(id);

  const now = Math.max(recent.dataUpdatedAt, devicesUpdatedAt);
  // Without the device list nothing says whether an open row is still live.
  const away =
    recent.data &&
    (devices || devicesError) &&
    timeAway(
      recent.data,
      (devices ?? []).map((d) => ({
        id: d.id,
        online: isOnline(d.id),
        lastHeartbeat: d.lastHeartbeat ?? null,
      })),
      now
    );
  // The runners of the last day: away now first, then the longest time away.
  const recentRunners = (away?.runners ?? []).filter(
    (r) => r.active || isAwayRecently(r, away!.dayAgo)
  );
  const buttons = [...recentRunners]
    .sort(
      (a, b) =>
        Number(b.now !== null) - Number(a.now !== null) ||
        longestAwayMs(b, now) - longestAwayMs(a, now) ||
        labelOf(a.deviceId).localeCompare(labelOf(b.deviceId))
    )
    .slice(0, MAX_BUTTONS);
  /** The longest time away of these runners; null is unknown, "+" a minimum. */
  const longest = (runners: RunnerAway[]) => {
    const ms = Math.max(0, ...runners.map((r) => longestAwayMs(r, now)));
    const isUnsure = runners.some((r) => r.incomplete || r.now?.since === null);
    return {
      count: ms > 0 ? formatDuration(ms / 1000) : isUnsure ? null : "0s",
      countIsFloor: isUnsure,
      title: longestTitle,
    };
  };
  const onButton = new Set(buttons.map((r) => r.deviceId));
  const others = [
    ...new Set([
      ...(away?.runners ?? []).map((r) => r.deviceId),
      ...(devices ?? []).map((d) => d.id),
    ]),
  ]
    .filter((id) => !onButton.has(id))
    .sort(
      (a, b) =>
        Number(isOnline(a)) - Number(isOnline(b)) ||
        labelOf(a).localeCompare(labelOf(b))
    );

  const longestTitle = away
    ? `Longest time away, of the runners seen ${away.fullDay ? "in the last 24 hours" : `since ${clockTime(away.from)}`}`
    : undefined;

  if (error && !data) {
    return (
      <div
        className="flex flex-wrap items-center gap-3 rounded-md border border-border bg-card/30 p-4"
        role="alert"
      >
        <WifiOff className="h-4 w-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1 basis-48">
          <h3 className="text-[14px] font-semibold text-foreground">
            Failed to Load History
          </h3>
          <p className="break-words text-xs text-muted-foreground">
            {error.message || "An unexpected error occurred."}
          </p>
        </div>
        <Button
          size="sm"
          variant="outline"
          onClick={() => void refresh()}
          disabled={isRefetching}
        >
          {isRefetching ? (
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          ) : (
            <RefreshCw className="mr-2 h-4 w-4" />
          )}
          Try Again
        </Button>
      </div>
    );
  }

  const rows = data?.connections ?? [];
  const total = data?.total ?? 0;
  // The rows of this page were removed since it was opened.
  if (data && offset > 0 && offset >= total) setOffset(0);
  const liveRows = newestOpenRows([
    ...(recent.data?.connections ?? []),
    // A later page cannot show that its newest open row is the runner's newest.
    ...(offset === 0 ? rows : []),
  ]);

  /** A row with no end is only a live connection if the runner is online. */
  const lasted = (row: DeviceConnection) => {
    if (row.disconnected_at)
      return row.duration_seconds === null
        ? "unknown"
        : formatDuration(row.duration_seconds);
    const online = isOnline(row.device_id);
    if (online === null) return "no end yet, state not read";
    return online && liveRows.has(row.id) ? (
      <span className="text-brand-success">still connected</span>
    ) : (
      "no end recorded"
    );
  };

  return (
    <div className="space-y-3">
      <div className="space-y-2">
        <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
          <div
            className="min-w-0 flex-1 basis-64 space-y-1"
            data-testid="time-away-summary"
          >
            {away ? (
              <TimeAwaySummary
                away={away}
                runner={runner === ALL ? null : runner}
                labelOf={labelOf}
                now={now}
                devicesFailed={devicesError !== null}
              />
            ) : (
              recent.error && (
                <p className="text-[14px] text-foreground">
                  How long each runner was away could not be read.
                </p>
              )
            )}
            {recent.data && recent.error && (
              <p className="text-xs text-amber-200">
                The times away could not be read again. They are from{" "}
                {clockTime(recent.dataUpdatedAt)}.
              </p>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
            {dataUpdatedAt > 0 && (
              <span className={error ? "text-amber-200" : undefined}>
                {error && "Refresh failed. "}Read at{" "}
                {new Date(dataUpdatedAt).toLocaleTimeString(undefined, {
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </span>
            )}
            <RefreshButton
              onRefresh={refresh}
              label="Refresh connection history"
              title="Reads the history and the times away again"
            />
          </div>
        </div>
        {longestTitle && (
          <p className="text-xs text-muted-foreground">{longestTitle}:</p>
        )}
        <div className="flex flex-wrap items-center gap-1.5">
          <FilterTabs
            tabs={[
              {
                id: ALL,
                label: "All runners",
                ...(away && longest(recentRunners)),
              },
              ...buttons.map((r) => ({
                id: r.deviceId,
                label: offlineMark(r.deviceId),
                ...longest([r]),
              })),
            ]}
            active={runner}
            onChange={show}
            testIdPrefix="connection-runner"
          />
          {others.length > 0 && (
            <Select
              value={others.includes(runner) ? runner : ""}
              onValueChange={show}
            >
              <SelectTrigger
                size="sm"
                className="max-w-full text-xs"
                aria-label="Show another runner"
              >
                <SelectValue placeholder="Other runners" />
              </SelectTrigger>
              <SelectContent>
                {others.map((id) => (
                  <SelectItem key={id} value={id}>
                    {offlineMark(id)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
      </div>

      {isLoading ? (
        <div className="space-y-2" role="status">
          <span className="sr-only">Loading connection history</span>
          {Array.from({ length: 8 }, (_, i) => (
            <Skeleton key={i} className="h-8 w-full" />
          ))}
        </div>
      ) : rows.length === 0 ? (
        <p className="py-6 text-center text-xs text-muted-foreground">
          {runner === ALL
            ? "No runner has connected yet."
            : `${labelOf(runner)} has no recorded connection.`}
        </p>
      ) : (
        <div className="rounded-md border border-border bg-card/30">
          <Table className="text-xs">
            <TableHeader>
              <TableRow className="border-border hover:bg-transparent">
                <TableHead className="h-8 px-3">Runner</TableHead>
                <TableHead className="h-8 px-3">Connected</TableHead>
                <TableHead className="hidden h-8 px-3 sm:table-cell">
                  Ended
                </TableHead>
                <TableHead className="h-8 px-3">Lasted</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow
                  key={row.id}
                  className="border-border text-muted-foreground"
                  data-testid="connection-row"
                >
                  <TableCell className="px-3 py-2 font-medium text-foreground">
                    {nameOf(row.device_id) ? (
                      <span className="break-words">
                        {labelOf(row.device_id)}
                      </span>
                    ) : (
                      <span className="break-all font-mono">
                        {row.device_id}
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="px-3 py-2">
                    <Moment iso={row.connected_at} />
                  </TableCell>
                  <TableCell className="hidden px-3 py-2 sm:table-cell">
                    {row.disconnected_at ? (
                      <Moment iso={row.disconnected_at} />
                    ) : (
                      "—"
                    )}
                  </TableCell>
                  <TableCell className="px-3 py-2">
                    {lasted(row)}
                    {row.disconnected_at && (
                      <span className="block sm:hidden">
                        ended {clockTime(row.disconnected_at)}
                      </span>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>

          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border px-3 py-2 text-xs text-muted-foreground">
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setOffset(Math.max(0, offset - pageSize))}
                aria-label="Previous page"
                disabled={offset === 0}
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <span>
                {(offset + 1).toLocaleString()}–
                {(offset + rows.length).toLocaleString()} of{" "}
                {total.toLocaleString()}
              </span>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setOffset(offset + pageSize)}
                aria-label="Next page"
                disabled={offset + pageSize >= total}
              >
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <label className="flex items-center gap-2">
                Rows per page
                <select
                  value={pageSize}
                  onChange={(e) => {
                    setPageSize(Number(e.target.value));
                    setOffset(0);
                  }}
                  className="h-8 rounded-md border border-border bg-card px-2 text-foreground"
                >
                  {[25, 50, 100, 200].map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
              <Button
                onClick={() => exportRunnerSessionsCSV(rows, nameOf)}
                variant="outline"
                size="sm"
                title="Also holds each connection's IP address"
              >
                <Download className="mr-2 h-4 w-4" />
                Export {rows.length === 1
                  ? "this row"
                  : `these ${rows.length}`}{" "}
                (CSV)
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
