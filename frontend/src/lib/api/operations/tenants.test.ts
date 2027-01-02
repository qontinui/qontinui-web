import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Pins every `tenants.ts` request: the RELATIVE URL (plan D6, literal here)
 * and the method + retry policy each call states. The tenant-create retry
 * hazard itself is `createTenant.test.ts`'s, driven through the real client.
 */

const fetchMock = vi.fn();

vi.mock("@/services/service-factory", () => ({
  httpClient: {
    fetch: (...args: unknown[]) => fetchMock(...args),
  },
}));

const {
  createTenant,
  listTenants,
  renameTenant,
  TenantRenameError,
  tenantsListRefusal,
} = await import("./tenants");
const { isTenantsListUnauthorized } = await import("./tenantsListFailure");
const {
  ACTIVE_TENANT_HEADER,
  ACTIVE_TENANT_STORAGE_KEY,
  REQUEST_TIMEOUT_MESSAGE,
} = await import("@/services/http-client");
const { NON_IDEMPOTENT_POST_NO_RETRY_STATUSES } = await import("./sessions");

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

describe("tenants client", () => {
  afterEach(() => {
    fetchMock.mockReset();
    localStorage.clear();
  });

  it("listTenants GETs /tenants, declared idempotent", async () => {
    fetchMock.mockResolvedValueOnce(
      json({ tenants: [], active_tenant_id: "t" })
    );
    await listTenants();
    expect(fetchMock.mock.calls[0]).toEqual([
      "/api/v1/operations/tenants",
      { signal: undefined, idempotent: true },
    ]);
  });

  it("listTenants names the status, and the backend's reason when its body names one", async () => {
    // The production envelope (`app/main.py`'s handler), FastAPI's bare
    // `{detail}`, and a body naming no reason.
    fetchMock
      .mockResolvedValueOnce(
        json(
          {
            error: "FORBIDDEN",
            message: "tenant_not_resolved",
            timestamp: 1763208000.123456,
            path: "https://api.qontinui.io/api/v1/operations/tenants",
          },
          403
        )
      )
      .mockResolvedValueOnce(json({ detail: "coord is not reachable" }, 502))
      .mockResolvedValueOnce(
        new Response("<html>bad gateway</html>", { status: 502 })
      );

    await expect(listTenants()).rejects.toMatchObject({
      message:
        "GET /api/v1/operations/tenants failed: 403 (tenant_not_resolved)",
      status: 403,
    });
    await expect(listTenants()).rejects.toMatchObject({
      message:
        "GET /api/v1/operations/tenants failed: 502 (coord is not reachable)",
      status: 502,
    });
    await expect(listTenants()).rejects.toMatchObject({
      message: "GET /api/v1/operations/tenants failed: 502",
      status: 502,
    });
  });

  it("tenantsListRefusal reads coord's own token through the proxy, and nothing from a body naming none", () => {
    expect(
      tenantsListRefusal(
        JSON.stringify({
          detail: JSON.stringify({ error: "tenant_not_resolved" }),
        })
      )
    ).toBe("tenant_not_resolved");
    expect(
      tenantsListRefusal(JSON.stringify({ detail: "  timeout\n waiting " }))
    ).toBe("timeout waiting");
    expect(
      tenantsListRefusal(JSON.stringify({ detail: [{ loc: ["x"] }] }))
    ).toBeNull();
    expect(tenantsListRefusal("")).toBeNull();
    expect(tenantsListRefusal("not json")).toBeNull();
  });

  it("isTenantsListUnauthorized is coord's refusal to list, a 403 carrying tenant_not_resolved, and nothing else", () => {
    const failed = (rest: string) =>
      `GET /api/v1/operations/tenants failed: ${rest}`;

    expect(isTenantsListUnauthorized(failed("403 (tenant_not_resolved)"))).toBe(
      true
    );
    // The status gates it: the token under another status is not the refusal.
    expect(isTenantsListUnauthorized(failed("502 (tenant_not_resolved)"))).toBe(
      false
    );
    expect(isTenantsListUnauthorized(failed("403 (insufficient role)"))).toBe(
      false
    );
    expect(isTenantsListUnauthorized(failed("403"))).toBe(false);
    expect(isTenantsListUnauthorized(REQUEST_TIMEOUT_MESSAGE)).toBe(false);
    expect(isTenantsListUnauthorized(null)).toBe(false);
  });

  it("isTenantsListUnauthorized reads the message listTenants writes for coord's refusal", async () => {
    fetchMock.mockResolvedValueOnce(
      json(
        {
          error: "FORBIDDEN",
          message: "tenant_not_resolved",
          timestamp: 1763208000.123456,
          path: "https://api.qontinui.io/api/v1/operations/tenants",
        },
        403
      )
    );
    const refusal = await listTenants().catch((err: Error) => err);

    expect(refusal).toBeInstanceOf(Error);
    expect(isTenantsListUnauthorized((refusal as Error).message)).toBe(true);
  });

  it("createTenant POSTs /tenants, never re-sent", async () => {
    fetchMock.mockResolvedValueOnce(json({ tenant_id: "t" }));
    await createTenant({ name: "Acme" } as never);
    expect(fetchMock.mock.calls[0]).toEqual([
      "/api/v1/operations/tenants",
      {
        method: "POST",
        body: JSON.stringify({ name: "Acme" }),
        idempotent: false,
        noRetryStatuses: NON_IDEMPOTENT_POST_NO_RETRY_STATUSES,
      },
    ]);
  });

  it("renameTenant PATCHes /tenants/{id}, never re-sent, with the long ceiling", async () => {
    fetchMock.mockResolvedValueOnce(json({}));
    await renameTenant("t/1", { name: "B" } as never);
    expect(fetchMock.mock.calls[0]).toEqual([
      "/api/v1/operations/tenants/t%2F1",
      {
        method: "PATCH",
        body: JSON.stringify({ name: "B" }),
        idempotent: false,
        noRetryStatuses: NON_IDEMPOTENT_POST_NO_RETRY_STATUSES,
        timeoutMs: 120_000,
      },
    ]);

    fetchMock.mockResolvedValueOnce(
      json({ detail: JSON.stringify({ error: "slug_taken", slug: "b" }) }, 409)
    );
    const err = await renameTenant("t1", { name: "B" } as never).catch(
      (e: unknown) => e
    );
    expect(err).toBeInstanceOf(TenantRenameError);
    expect((err as InstanceType<typeof TenantRenameError>).code).toBe(
      "slug_taken"
    );
  });

  describe("listRegisteredRepos", () => {
    const row = {
      repo: "o/r",
      mirror_state: "synced",
      mirror: null,
      last_reconciled_at: null,
      created_at: null,
      owner_source: "registration",
    };

    // The list is cached in the module, so each case loads its own copy.
    async function freshList() {
      vi.resetModules();
      return (await import("./tenants")).listRegisteredRepos;
    }

    it("GETs /repos, unwraps the list and caches it", async () => {
      const list = await freshList();
      fetchMock.mockResolvedValueOnce(json({ repos: [row] }));
      await expect(list()).resolves.toEqual([row]);
      await expect(list()).resolves.toEqual([row]);
      expect(fetchMock.mock.calls).toEqual([
        ["/api/v1/operations/repos", { idempotent: true }],
      ]);
    });

    it("rejects a body without repos, and asks again on the next call", async () => {
      const list = await freshList();
      fetchMock.mockResolvedValueOnce(json({ canonical_repos: [row] }));
      await expect(list()).rejects.toThrow("it has no repos array");
      fetchMock.mockResolvedValueOnce(json({ repos: [row] }));
      await expect(list()).resolves.toEqual([row]);
    });

    const select = (tenant: string) =>
      localStorage.setItem(ACTIVE_TENANT_STORAGE_KEY, tenant);
    const other = { ...row, repo: "p/s" };

    it("keeps one list per tenant selection, and pins the tenant it asks for", async () => {
      const list = await freshList();
      fetchMock
        .mockResolvedValueOnce(json({ repos: [row] }))
        .mockResolvedValueOnce(json({ repos: [other] }));
      select("tenant-a");
      await expect(list()).resolves.toEqual([row]);
      // The `/sessions` switcher changes the selection without a reload.
      select("tenant-b");
      await expect(list()).resolves.toEqual([other]);
      select("tenant-a");
      await expect(list()).resolves.toEqual([row]);
      expect(fetchMock.mock.calls.map(([, init]) => init.headers)).toEqual([
        { [ACTIVE_TENANT_HEADER]: "tenant-a" },
        { [ACTIVE_TENANT_HEADER]: "tenant-b" },
      ]);
    });

    it("never hands a switched selection the read still in flight, nor lets that read evict its list", async () => {
      const list = await freshList();
      let settleA: (res: Response) => void = () => {};
      fetchMock
        .mockReturnValueOnce(
          new Promise<Response>((resolve) => {
            settleA = resolve;
          })
        )
        .mockResolvedValueOnce(json({ repos: [other] }));
      select("tenant-a");
      const slow = list();
      select("tenant-b");
      await expect(list()).resolves.toEqual([other]);
      settleA(json({ repos: [row] }));
      await expect(slow).resolves.toEqual([row]);
      await expect(list()).resolves.toEqual([other]);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("does not cache a read made with no selection once one exists", async () => {
      const list = await freshList();
      let settle: (res: Response) => void = () => {};
      fetchMock
        .mockReturnValueOnce(
          new Promise<Response>((resolve) => {
            settle = resolve;
          })
        )
        .mockResolvedValueOnce(json({ repos: [other] }));
      const unselected = list();
      select("tenant-a");
      settle(json({ repos: [row] }));
      await unselected;
      localStorage.removeItem(ACTIVE_TENANT_STORAGE_KEY);
      await expect(list()).resolves.toEqual([other]);
    });

    it("reads an empty selection as none", async () => {
      const list = await freshList();
      fetchMock.mockResolvedValueOnce(json({ repos: [row] }));
      select("");
      await expect(list()).resolves.toEqual([row]);
      localStorage.removeItem(ACTIVE_TENANT_STORAGE_KEY);
      await expect(list()).resolves.toEqual([row]);
      expect(fetchMock.mock.calls[0]?.[1].headers).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("rejects an aborted caller without failing the callers sharing its read", async () => {
      const list = await freshList();
      let settle: (res: Response) => void = () => {};
      fetchMock.mockReturnValueOnce(
        new Promise<Response>((resolve) => {
          settle = resolve;
        })
      );
      const leaving = new AbortController();
      const left = list(leaving.signal);
      const staying = list();
      leaving.abort();
      settle(json({ repos: [row] }));
      await expect(left).rejects.toMatchObject({ name: "AbortError" });
      await expect(staying).resolves.toEqual([row]);
      expect(fetchMock.mock.calls).toEqual([
        ["/api/v1/operations/repos", { idempotent: true }],
      ]);
    });

    it.each([
      ["registerRepo", 204],
      ["registerRepo", 502],
      ["removeRepo", 204],
      ["unenrollRepo", 204],
      ["acceptStarterProfile", 502],
      ["bindRepoTenant", 204],
      ["unbindRepoTenant", 204],
    ] as const)(
      "asks again after %s answered %i, and drops a read begun before it",
      async (write, status) => {
        const list = await freshList();
        const { registerRepo, removeRepo } = await import("./repos");
        const onboarding = await import("./prMergeOnboarding");
        let settle: (res: Response) => void = () => {};
        fetchMock
          .mockReturnValueOnce(
            new Promise<Response>((resolve) => {
              settle = resolve;
            })
          )
          .mockResolvedValueOnce(new Response(null, { status }))
          .mockResolvedValueOnce(json({ repos: [row, other] }));
        const before = list();
        await {
          registerRepo: () => registerRepo("p/s"),
          removeRepo: () => removeRepo("p/s"),
          unenrollRepo: () => onboarding.unenrollRepo("p/s", "why", "tenant-a"),
          acceptStarterProfile: () =>
            onboarding.acceptStarterProfile(
              {} as Parameters<typeof onboarding.acceptStarterProfile>[0]
            ),
          bindRepoTenant: () =>
            onboarding.bindRepoTenant(
              {} as Parameters<typeof onboarding.bindRepoTenant>[0]
            ),
          unbindRepoTenant: () =>
            onboarding.unbindRepoTenant(
              {} as Parameters<typeof onboarding.unbindRepoTenant>[0]
            ),
        }
          [write]()
          .catch(() => {});
        settle(json({ repos: [row] }));
        await before;
        await expect(list()).resolves.toEqual([row, other]);
        await expect(list()).resolves.toEqual([row, other]);
        expect(fetchMock).toHaveBeenCalledTimes(3);
      }
    );
  });
});
