import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { toast } from "sonner";
import { useShareForm } from "./useShareForm";

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

it("refuses a past expiration date and sends a later one", async () => {
  const onAddOrganization = vi.fn().mockResolvedValue(undefined);
  const { result } = renderHook(() =>
    useShareForm({ organizations: [], onAddUser: vi.fn(), onAddOrganization })
  );

  act(() => {
    result.current.setSelectedOrg("org-1");
    result.current.setExpirationDate("2020-01-01");
  });
  await act(() => result.current.handleAddOrganization());
  expect(onAddOrganization).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenCalledWith(
    "The expiration date must not be in the past"
  );

  act(() => result.current.setExpirationDate("2999-01-01"));
  await act(() => result.current.handleAddOrganization());
  expect(onAddOrganization).toHaveBeenCalledWith("org-1", "view", "2999-01-01");
});
