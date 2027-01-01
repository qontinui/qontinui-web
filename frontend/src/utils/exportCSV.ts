import type { DeviceConnection } from "@/types/runner";
import { formatDuration } from "./formatDuration";

/** An open row can be a live connection or one whose end was never written. */
const NO_END = "No end recorded";

/**
 * Export device-connection history as a CSV file. `nameOf` resolves a device
 * id to its name; an unresolved name is exported as the id, as the table shows it.
 */
export function exportRunnerSessionsCSV(
  sessions: DeviceConnection[],
  nameOf: (deviceId: string) => string | undefined,
  filename: string = "runner-sessions.csv"
): void {
  if (sessions.length === 0) {
    console.warn("No sessions to export");
    return;
  }

  // Define CSV headers
  const headers = [
    "Runner Name",
    "Runner ID",
    "Connected At",
    "Disconnected At",
    "Duration",
    "IP Address",
    "Connection ID",
  ];

  // Convert sessions to CSV rows
  const rows = sessions.map((s) => {
    const duration =
      s.disconnected_at === null
        ? NO_END
        : s.duration_seconds === null
          ? "Unknown"
          : formatDuration(s.duration_seconds);

    return [
      escapeCSVField(nameOf(s.device_id) || s.device_id),
      escapeCSVField(s.device_id),
      escapeCSVField(s.connected_at || ""),
      escapeCSVField(s.disconnected_at || NO_END),
      escapeCSVField(duration),
      escapeCSVField(s.ip_address || "Unknown"),
      escapeCSVField(String(s.id)),
    ];
  });

  // Combine headers and rows
  const csvContent = [
    headers.join(","),
    ...rows.map((row) => row.join(",")),
  ].join("\n");

  // Create blob and download
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/**
 * Escape a CSV field: quote it when it holds a delimiter, and prefix one a
 * spreadsheet would run as a formula, since device names are user input.
 */
function escapeCSVField(field: string): string {
  const text = /^[=+\-@\t\r]/.test(field) ? `'${field}` : field;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
