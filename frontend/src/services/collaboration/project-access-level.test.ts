import { describe, expect, it, vi } from "vitest";
import { ProjectCollaborationService } from "./project-collaboration-service";

function serviceAnswering(status: number, body: unknown = {}) {
  const fetch = vi.fn(
    async () => new Response(JSON.stringify(body), { status })
  );
  return {
    fetch,
    service: new ProjectCollaborationService({
      fetch,
    } as unknown as ConstructorParameters<
      typeof ProjectCollaborationService
    >[0]),
  };
}

describe("getProjectAccessLevel", () => {
  it.each(["owner", "view"])(
    "reads the level the server gives: %s",
    async (permission) => {
      const { service } = serviceAnswering(200, { permission });
      await expect(service.getProjectAccessLevel("p")).resolves.toBe(
        permission
      );
    }
  );

  it("reads a 404 as no access", async () => {
    const { service } = serviceAnswering(404);
    await expect(service.getProjectAccessLevel("p")).resolves.toBe("none");
  });

  it("forgets a level that was taken away", async () => {
    const { service, fetch } = serviceAnswering(200, { permission: "edit" });
    await service.getProjectAccessLevel("p");
    fetch.mockResolvedValue(new Response("{}", { status: 404 }));
    await service.getProjectAccessLevel("p");
    expect(service.hasPermissionSync("p", "view")).toBe(false);
  });

  it("asks again next time, as the level may have changed", async () => {
    const { service, fetch } = serviceAnswering(200, { permission: "edit" });
    await service.getProjectAccessLevel("p");
    await service.getProjectAccessLevel("p");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([401, 500, 503])(
    "does not read a %i as no access",
    async (status) => {
      const { service } = serviceAnswering(status);
      await expect(service.getProjectAccessLevel("p")).rejects.toThrow(
        String(status)
      );
    }
  );

  it("refuses an answer that names no level it knows", async () => {
    const { service } = serviceAnswering(200, { permission: "superb" });
    await expect(service.getProjectAccessLevel("p")).rejects.toThrow("superb");
  });

  it("prefetches the levels it can when one of them fails", async () => {
    const fetch = vi.fn(async (url: string) =>
      url.includes("/bad/")
        ? new Response("{}", { status: 500 })
        : new Response(JSON.stringify({ permission: "edit" }), { status: 200 })
    );
    const service = new ProjectCollaborationService({ fetch } as never);
    await service.prefetchPermissions(["bad", "good"]);
    expect(service.hasPermissionSync("good", "edit")).toBe(true);
    expect(service.hasPermissionSync("bad", "view")).toBe(false);
  });
});
