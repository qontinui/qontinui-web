/**
 * Every request function of the overview contract sends its request in the
 * project it is given, and sets no project when given none (plan
 * `2026-12-09-business-customers-web-views` Phase C10). The table is checked
 * against the module's own exports, so a new function has to join it.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("@/services/service-factory", () => ({
  httpClient: { fetch: fetchMock },
}));

import { ACTIVE_TENANT_HEADER, type ProjectPin } from "@/services/http-client";
import * as api from "./api";

type Opts = { pin?: ProjectPin };

const CALLS: Record<string, (opts?: Opts) => Promise<unknown>> = {
  fetchCatalog: (o) => api.fetchCatalog(o),
  listResource: (o) => api.listResource("pages", { kind: "wiki" }, o),
  getResource: (o) => api.getResource("pages", "p1", o),
  updateResource: (o) => api.updateResource("pages", "p1", {}, 1, o),
  deleteFile: (o) => api.deleteFile("f1", 1, o),
  deleteCostEntry: (o) => api.deleteCostEntry("c1", 1, o),
  deleteRecurringCost: (o) => api.deleteRecurringCost("c1", 1, o),
  deleteCostCategory: (o) => api.deleteCostCategory("c1", 1, o),
  fetchPageVersions: (o) => api.fetchPageVersions("p1", o),
  fetchPageVersion: (o) => api.fetchPageVersion("p1", 1, o),
  fetchPageBacklinks: (o) => api.fetchPageBacklinks("p1", o),
  fetchReportView: (o) => api.fetchReportView("r1", o),
  fetchReportVersions: (o) => api.fetchReportVersions("r1", o),
  fetchReportVersion: (o) => api.fetchReportVersion("r1", 1, o),
  revertReport: (o) => api.revertReport("r1", 1, 2, o),
  revertPage: (o) => api.revertPage("p1", 1, 2, o),
  fetchFileBlob: (o) => api.fetchFileBlob("f1", o),
  uploadFile: (o) => api.uploadFile(new File(["x"], "x"), "k", undefined, o),
  createResource: (o) => api.createResource("pages", {}, "k", o),
  fetchChangeLog: (o) => api.fetchChangeLog("pages", "p1", o),
};

/** Exported, and asks the server for nothing. */
const NOT_REQUESTS = [
  "OVERVIEW_API",
  "ResourceError",
  "VersionConflictError",
  "describeWriteFailure",
  "isRefusal",
];

const sentHeaders = () => {
  expect(fetchMock).toHaveBeenCalledTimes(1);
  return new Headers(
    (fetchMock.mock.calls[0]![1] as { headers: HeadersInit }).headers
  );
};

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(
    async () => new Response(JSON.stringify({ item: {} }), { status: 200 })
  );
});

describe("the project of an overview request", () => {
  it("is covered here for every function that makes one", () => {
    expect([...Object.keys(CALLS), "writeSettings"].sort()).toEqual(
      Object.keys(api)
        .filter((name) => !NOT_REQUESTS.includes(name))
        .sort()
    );
  });

  it.each(Object.entries(CALLS))("%s sends its pin", async (_, call) => {
    await call({ pin: { tenant: "project-b" } });
    expect(sentHeaders().get(ACTIVE_TENANT_HEADER)).toBe("project-b");
  });

  it.each(Object.entries(CALLS))(
    "%s names no project without a pin",
    async (_, call) => {
      // The client then fills in the one selected when the request goes out.
      await call();
      expect(sentHeaders().has(ACTIVE_TENANT_HEADER)).toBe(false);
      fetchMock.mockClear();
      await call({ pin: undefined });
      expect(sentHeaders().has(ACTIVE_TENANT_HEADER)).toBe(false);
    }
  );

  it("writeSettings names its pin, and sends nothing without one", async () => {
    await api.writeSettings({}, { pin: { tenant: "project-b" } });
    expect(sentHeaders().get(ACTIVE_TENANT_HEADER)).toBe("project-b");
    // That the pin is required is checked in `api.typecheck.ts`.
    const unnamed = api.writeSettings as (body: object) => Promise<unknown>;
    await expect(async () => unnamed({})).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
