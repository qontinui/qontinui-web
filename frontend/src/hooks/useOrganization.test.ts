import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useOrganization } from "./useOrganization";

const service = vi.hoisted(() => ({
  getOrganizations: vi.fn(),
  getOrganization: vi.fn(),
  getMembers: vi.fn(),
  inviteMember: vi.fn(),
  updateOrganization: vi.fn(),
  deleteOrganization: vi.fn(),
  removeMember: vi.fn(),
}));

vi.mock("@/services/service-factory", () => ({ organizationService: service }));

const org = { id: "org-1", name: "Acme", member_count: 1 };

beforeEach(() => {
  vi.clearAllMocks();
  service.getOrganizations.mockResolvedValue([org]);
  service.getOrganization.mockResolvedValue(org);
  service.getMembers.mockResolvedValue([]);
});

async function renderLoaded() {
  const view = renderHook(() => useOrganization());
  await waitFor(() => expect(view.result.current.currentOrg).toEqual(org));
  await waitFor(() => expect(view.result.current.loading).toBe(false));
  return view;
}

describe("useOrganization", () => {
  it("keeps switchOrg and getMembers stable, so a load effect runs once", async () => {
    const { result } = await renderLoaded();
    const { switchOrg, getMembers } = result.current;

    await act(async () => {
      await switchOrg("org-1");
      await getMembers("org-1");
    });

    expect(result.current.switchOrg).toBe(switchOrg);
    expect(result.current.getMembers).toBe(getMembers);
  });

  it("keeps the organization a page switched to when the list loads last", async () => {
    const other = { id: "org-2", name: "Other", member_count: 1 };
    let listOrganizations!: (orgs: unknown[]) => void;
    service.getOrganizations.mockReturnValue(
      new Promise((resolve) => (listOrganizations = resolve))
    );
    service.getOrganization.mockResolvedValue(other);
    service.getMembers.mockImplementation(async (id: string) => [
      { user_id: `member of ${id}` },
    ]);
    const { result } = renderHook(() => useOrganization());

    await act(() => result.current.switchOrg("org-2"));
    await act(async () => listOrganizations([org, other]));

    expect(result.current.organizations).toEqual([org, other]);
    expect(result.current.currentOrg).toEqual(other);
    expect(result.current.members).toEqual([{ user_id: "member of org-2" }]);
  });

  it.each(["before", "after"])(
    "selects the first organization when a switch fails %s the list loads",
    async (order) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      let listOrganizations!: (orgs: unknown[]) => void;
      let failSwitch!: (err: Error) => void;
      service.getOrganizations.mockReturnValue(
        new Promise((resolve) => (listOrganizations = resolve))
      );
      service.getOrganization.mockReturnValue(
        new Promise((_, reject) => (failSwitch = reject))
      );
      const { result } = renderHook(() => useOrganization());

      let switching!: Promise<unknown>;
      act(() => {
        switching = result.current.switchOrg("gone").catch((err) => err);
      });
      const replies = [
        () => failSwitch(new Error("Not found")),
        () => listOrganizations([org]),
      ];
      if (order === "after") replies.reverse();
      for (const reply of replies) await act(async () => reply());

      expect(await switching).toEqual(new Error("Not found"));
      expect(result.current.currentOrg).toEqual(org);
    }
  );

  it("drops the reply to a switch that a later one replaced", async () => {
    const { result } = await renderLoaded();
    const other = { id: "org-2", name: "Other", member_count: 1 };
    let answerFirst!: (org: unknown) => void;
    service.getOrganization
      .mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)))
      .mockResolvedValueOnce(other);

    await act(async () => {
      const first = result.current.switchOrg("org-1");
      await result.current.switchOrg("org-2");
      answerFirst(org);
      await first;
    });

    expect(result.current.currentOrg).toEqual(other);
  });

  it.each([
    ["updateOrg", "updateOrganization", ["org-1", "Renamed"]],
    ["deleteOrg", "deleteOrganization", ["org-1"]],
    ["removeMember", "removeMember", ["org-1", "user-1"]],
  ] as const)(
    "keeps a switch made while %s was running",
    async (method, request, args) => {
      const { result } = await renderLoaded();
      const other = { id: "org-2", name: "Other", member_count: 1 };
      let answer!: (reply: unknown) => void;
      service[request].mockReturnValue(
        new Promise((resolve) => (answer = resolve))
      );
      service.getOrganization.mockResolvedValue(other);
      const call = result.current[method] as (
        ...args: readonly string[]
      ) => Promise<void>;

      await act(async () => {
        const running = call(...args);
        await result.current.switchOrg("org-2");
        answer(org);
        await running;
      });

      expect(result.current.currentOrg).toEqual(other);
    }
  );

  it("returns the invitation without reloading members", async () => {
    const { result } = await renderLoaded();
    service.getMembers.mockReset();
    service.getMembers.mockRejectedValue(new Error("Failed to fetch members"));
    const invitation = { id: "inv-1", email_sent: false };
    service.inviteMember.mockResolvedValue(invitation);

    let returned: unknown;
    await act(async () => {
      returned = await result.current.inviteMember(
        "org-1",
        "sam@example.com",
        "member"
      );
    });

    expect(returned).toEqual(invitation);
    expect(service.getMembers).not.toHaveBeenCalled();
  });
});
