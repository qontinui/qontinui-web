import { afterEach, expect, it, vi } from "vitest";
import type { DeviceConnection } from "@/types/runner";
import { exportRunnerSessionsCSV } from "./exportCSV";

const connection = (over: Partial<DeviceConnection>): DeviceConnection => ({
  id: 1,
  device_id: "dev-1",
  user_id: "user-1",
  connected_at: "2026-12-01T00:00:00Z",
  disconnected_at: "2026-12-01T01:00:00Z",
  duration_seconds: 3600,
  ip_address: "10.0.0.1",
  project_id: null,
  session_id: null,
  ...over,
});

afterEach(() => vi.restoreAllMocks());

it("names devices as the table does and defuses formula names", async () => {
  let blob: Blob | undefined;
  URL.createObjectURL = (b) => {
    blob = b as Blob;
    return "blob:x";
  };
  URL.revokeObjectURL = () => {};
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

  const names: Record<string, string> = {
    "dev-1": "box-1",
    "dev-3": '=HYPERLINK("http://x")',
  };
  exportRunnerSessionsCSV(
    [
      connection({}),
      connection({
        id: 2,
        device_id: "dev-2",
        disconnected_at: null,
        duration_seconds: null,
      }),
      connection({ id: 3, device_id: "dev-3" }),
    ],
    (id) => names[id]
  );

  const text = await new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.readAsText(blob!);
  });
  expect(String(text).split("\n").slice(1)).toEqual([
    "box-1,dev-1,2026-12-01T00:00:00Z,2026-12-01T01:00:00Z,1h,10.0.0.1,1",
    "dev-2,dev-2,2026-12-01T00:00:00Z,No end recorded,No end recorded,10.0.0.1,2",
    `"'=HYPERLINK(""http://x"")",dev-3,2026-12-01T00:00:00Z,2026-12-01T01:00:00Z,1h,10.0.0.1,3`,
  ]);
});
