/**
 * A removal is sent once, and the installed list is refetched even when the
 * server refuses it, since "not installed" means the list is out of date.
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { codePackageService } from "@/services/service-factory";

import { packageKeys, useUninstallPackage } from "./useCodePackages";

describe("useUninstallPackage", () => {
  it("sends a refused removal once and refetches the list", async () => {
    const send = vi
      .spyOn(codePackageService, "uninstallPackage")
      .mockRejectedValue(new Error("Package not installed in this project"));
    const client = new QueryClient({
      defaultOptions: { mutations: { retry: 1, retryDelay: 0 } },
    });
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const { result } = renderHook(() => useUninstallPackage(), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });

    await expect(
      result.current.mutateAsync({ packageId: "7", projectId: "p-1" })
    ).rejects.toThrow("not installed");

    expect(send).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: packageKeys.installed("p-1"),
    });
  });
});
