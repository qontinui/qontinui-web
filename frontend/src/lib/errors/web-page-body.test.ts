import { beforeEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("@/services/service-factory", () => ({
  httpClient: { fetch: (...args: unknown[]) => fetchMock(...args) },
}));

import { createTenant, renameTenant } from "@/lib/api/operations/tenants";
import { recordOperatorLabel } from "@/lib/api/operations/coordVerification";
import {
  closeMaintenanceWindow,
  openMaintenanceWindow,
  setMaintenanceLever,
} from "@/components/operations/useMaintenanceWindow";
import { listConsolidatedSessions } from "@/lib/api/operations/sessions";
import { listSessionArtifacts } from "@/components/session-repository/api";
import { WEB_PAGE_BODY, withoutWebPage } from "./web-page-body";

const PAGE = "<!DOCTYPE html>\n<html><body>504: Gateway time-out</body></html>";

/** What a rejection carries for a page to print. */
async function printed(call: Promise<unknown>): Promise<string> {
  const err = await call.then(
    () => null,
    (e: unknown) => e
  );
  expect(err).toBeInstanceOf(Error);
  const { message, detail } = err as Error & { detail?: unknown };
  return `${message} ${String(detail ?? "")}`;
}

describe("withoutWebPage", () => {
  it.each([PAGE, "\n <html lang='en'>x</html>", "<HTML>x"])(
    "names a web page: %j",
    (body) => expect(withoutWebPage(body)).toBe(WEB_PAGE_BODY)
  );

  it.each(["", "gone", '{"detail":"<html>"}', "<htmlish>", "<a>b</a>"])(
    "leaves any other body as it is: %j",
    (body) => expect(withoutWebPage(body)).toBe(body)
  );
});

describe("readers that keep their own error shape", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockImplementation(
      async () => new Response(PAGE, { status: 504 })
    );
  });

  it.each([
    ["the session list", () => listConsolidatedSessions()],
    ["the session archive", () => listSessionArtifacts({} as never)],
    ["creating a project", () => createTenant({ name: "Acme" } as never)],
    ["renaming a project", () => renameTenant("t1", { name: "B" } as never)],
  ])("%s does not hand on the gateway's page", async (_name, call) => {
    const text = await printed(call());
    expect(text).toContain(WEB_PAGE_BODY);
    expect(text).not.toContain("Gateway time-out");
  });

  it("a verification label's result does not hand it on either", async () => {
    const result = JSON.stringify(await recordOperatorLabel("v1", "holds"));
    expect(result).toContain(WEB_PAGE_BODY);
    expect(result).not.toContain("Gateway time-out");
  });

  it.each([
    [
      "opening",
      () =>
        openMaintenanceWindow({
          machineDeviceId: "d1",
          ciHost: null,
          levers: [],
          untilIso: "2027-01-02T00:00:00Z",
          reason: "restart",
          acceptCiQueueing: false,
        }),
    ],
    [
      "changing",
      () => setMaintenanceLever({ windowId: "w1", lever: "ci", held: true }),
    ],
    ["closing", () => closeMaintenanceWindow({ windowId: "w1", reason: "" })],
  ])("%s a maintenance window does not hand it on either", async (_n, call) => {
    const result = await call();
    expect(result).toMatchObject({ ok: false, status: 504 });
    expect(JSON.stringify(result)).toContain(WEB_PAGE_BODY);
    expect(JSON.stringify(result)).not.toContain("Gateway time-out");
  });
});
