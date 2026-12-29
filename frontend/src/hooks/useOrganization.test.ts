import { act, renderHook, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useOrganization } from "./useOrganization";

const service = vi.hoisted(() => ({
  getOrganizations: vi.fn(),
  getOrganization: vi.fn(),
  getMembers: vi.fn(),
  inviteMember: vi.fn(),
  createOrganization: vi.fn(),
  updateMemberRole: vi.fn(),
  updateOrganization: vi.fn(),
  deleteOrganization: vi.fn(),
  removeMember: vi.fn(),
}));

const auth = vi.hoisted(() => ({ user: null as { id: string } | null }));

vi.mock("@/services/service-factory", () => ({ organizationService: service }));
vi.mock("@/contexts/auth-context", () => ({ useAuth: () => auth }));

const org = { id: "org-1", name: "Acme", member_count: 1 };
const org2 = { id: "org-2", name: "Other", member_count: 1 };
const org3 = { id: "org-3", name: "Third", member_count: 1 };

const membersFor = (id: string) => [{ user_id: `member of ${id}` }];

/** A reply the test sends when it wants to. */
function deferred<T = unknown>() {
  let resolve!: (value: T) => void;
  let reject!: (err: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Rejections as values, so that a test can await the outcome later. */
const outcome = (promise: Promise<unknown>) => promise.catch((err) => err);

beforeEach(() => {
  vi.resetAllMocks();
  auth.user = { id: "user-1" };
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

  describe("leaveOrg", () => {
    it("removes the signed-in user", async () => {
      const { result } = await renderLoaded();

      await act(() => result.current.leaveOrg("org-1"));

      expect(service.removeMember).toHaveBeenCalledWith("org-1", "user-1");
      expect(result.current.organizations).toEqual([]);
      expect(result.current.currentOrg).toBeNull();
    });

    it("sends nothing when nobody is signed in", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      auth.user = null;
      const { result } = await renderLoaded();

      let left: unknown;
      await act(async () => {
        left = await outcome(result.current.leaveOrg("org-1"));
      });

      expect(left).toEqual(new Error("Sign in to leave an organization."));
      expect(service.removeMember).not.toHaveBeenCalled();
      expect(result.current.organizations).toEqual([org]);
    });
  });

  describe("the organization list", () => {
    const renamed = { ...org, name: "Renamed" };
    const created = { id: "org-new", name: "New", member_count: 1 };

    it.each([
      ["createOrg", ["New"], [org, org2, created]],
      ["updateOrg", ["org-1", "Renamed"], [renamed, org2]],
      ["deleteOrg", ["org-1"], [org2]],
      ["leaveOrg", ["org-1"], [org2]],
    ] as const)(
      "keeps what %s changed when an older list arrives",
      async (method, args, expected) => {
        const { result } = await renderLoaded();
        service.createOrganization.mockResolvedValue(created);
        service.updateOrganization.mockResolvedValue(renamed);
        const older = deferred();
        service.getOrganizations
          .mockReturnValueOnce(older.promise)
          // Someone else added org-2 meanwhile.
          .mockResolvedValueOnce(expected);
        const call = result.current[method] as (
          ...args: readonly string[]
        ) => Promise<unknown>;

        let refreshing!: Promise<void>;
        await act(async () => {
          refreshing = result.current.refresh();
          await call(...args);
        });
        await act(async () => {
          older.resolve([org]);
          await refreshing;
        });

        expect(result.current.organizations).toEqual(expected);
        expect(result.current.loading).toBe(false);
      }
    );

    it.each(["succeeds", "fails"])(
      "drops the older of two lists when it %s last",
      async (how) => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        const { result } = await renderLoaded();
        const older = deferred();
        const newer = deferred();
        service.getOrganizations
          .mockReturnValueOnce(older.promise)
          .mockReturnValueOnce(newer.promise);

        let refreshing!: Promise<unknown>;
        act(() => {
          refreshing = Promise.all([
            result.current.refresh(),
            result.current.refresh(),
          ]);
        });
        await act(async () => newer.resolve([org, org2]));
        await act(async () => {
          if (how === "succeeds") older.resolve([org]);
          else older.reject(new Error("Too slow"));
          await refreshing;
        });

        expect(result.current.organizations).toEqual([org, org2]);
        expect(result.current.error).toBeNull();
        expect(result.current.loading).toBe(false);
      }
    );

    it("stays loading while the newer of two lists is on its way", async () => {
      const { result } = await renderLoaded();
      const older = deferred();
      service.getOrganizations
        .mockReturnValueOnce(older.promise)
        .mockReturnValueOnce(deferred().promise);

      act(() => {
        void result.current.refresh();
        void result.current.refresh();
      });
      await act(async () => older.resolve([org]));

      expect(result.current.loading).toBe(true);
    });

    it("lists a created organization once when a list had it already", async () => {
      const { result } = await renderLoaded();
      const creating = deferred();
      service.createOrganization.mockReturnValue(creating.promise);
      service.getOrganizations.mockResolvedValue([org, created]);

      let running!: Promise<unknown>;
      await act(async () => {
        running = result.current.createOrg("New");
        await result.current.refresh();
      });
      await act(async () => {
        creating.resolve(created);
        await running;
      });

      expect(result.current.organizations).toEqual([org, created]);
      expect(result.current.currentOrg).toEqual(created);
    });
  });

  describe("switching", () => {
    beforeEach(() => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      service.getOrganizations.mockResolvedValue([org, org2, org3]);
      service.getOrganization.mockImplementation(async (id: string) =>
        [org, org2, org3].find((each) => each.id === id)
      );
      service.getMembers.mockImplementation(async (id: string) =>
        membersFor(id)
      );
    });

    it("answers true once the organization and its members are loaded", async () => {
      const { result } = await renderLoaded();

      let switched: unknown;
      await act(async () => {
        switched = await result.current.switchOrg("org-2");
      });

      expect(switched).toBe(true);
      expect(result.current.currentOrg).toEqual(org2);
      expect(result.current.members).toEqual(membersFor("org-2"));
      expect(result.current.loading).toBe(false);
    });

    it.each(["succeeds", "fails"])(
      "answers false without an error when a replaced switch %s",
      async (how) => {
        const { result } = await renderLoaded();
        const older = deferred();
        const newer = deferred();
        service.getOrganization
          .mockReturnValueOnce(older.promise)
          .mockReturnValueOnce(newer.promise);

        let first!: Promise<unknown>;
        let second!: Promise<unknown>;
        act(() => {
          first = outcome(result.current.switchOrg("org-2"));
          second = outcome(result.current.switchOrg("org-3"));
        });
        await act(async () => {
          if (how === "succeeds") older.resolve(org2);
          else older.reject(new Error("Not found"));
          expect(await first).toBe(false);
        });

        expect(result.current.error).toBeNull();
        expect(result.current.loading).toBe(true);
        expect(result.current.currentOrg).toEqual(org);

        await act(async () => {
          newer.resolve(org3);
          expect(await second).toBe(true);
        });
        expect(result.current.currentOrg).toEqual(org3);
        expect(result.current.loading).toBe(false);
      }
    );

    it.each(["load", "fail to load"])(
      "answers false when it is replaced while its members %s",
      async (how) => {
        const { result } = await renderLoaded();
        const older = deferred();
        service.getMembers.mockReturnValueOnce(older.promise);

        let first!: Promise<unknown>;
        await act(async () => {
          first = outcome(result.current.switchOrg("org-2"));
        });
        expect(result.current.currentOrg).toEqual(org2);
        await act(async () => {
          expect(await result.current.switchOrg("org-3")).toBe(true);
          if (how === "load") older.resolve(membersFor("org-2"));
          else older.reject(new Error("Failed to fetch members"));
          expect(await first).toBe(false);
        });

        expect(result.current.members).toEqual(membersFor("org-3"));
        expect(result.current.error).toBeNull();
      }
    );

    it("sends nothing for the members of a switch that was replaced", async () => {
      const { result } = await renderLoaded();

      await act(async () => {
        const first = result.current.switchOrg("org-2");
        await result.current.switchOrg("org-3");
        await first;
      });
      service.getMembers.mockClear();
      await act(() => result.current.getMembers("org-2"));

      expect(service.getMembers).not.toHaveBeenCalled();
      expect(result.current.members).toEqual(membersFor("org-3"));
    });

    it("drops the members a page asked for before it switched", async () => {
      const { result } = await renderLoaded();
      const older = deferred();
      service.getMembers.mockReturnValueOnce(older.promise);

      let asked!: Promise<unknown>;
      await act(async () => {
        asked = outcome(result.current.getMembers("org-1"));
        await result.current.switchOrg("org-2");
        older.reject(new Error("Failed to fetch members"));
      });

      expect(await asked).toBeUndefined();
      expect(result.current.error).toBeNull();
      expect(result.current.members).toEqual(membersFor("org-2"));
    });

    it("clears the previous members until the new ones load", async () => {
      const { result } = await renderLoaded();
      expect(result.current.members).toEqual(membersFor("org-1"));
      const loading = deferred();
      service.getMembers.mockReturnValueOnce(loading.promise);

      let switching!: Promise<unknown>;
      await act(async () => {
        switching = outcome(result.current.switchOrg("org-2"));
      });
      expect(result.current.currentOrg).toEqual(org2);
      expect(result.current.members).toEqual([]);

      const failure = new Error("Failed to fetch members");
      await act(async () => {
        loading.reject(failure);
        expect(await switching).toEqual(failure);
      });
      expect(result.current.members).toEqual([]);
      expect(result.current.error).toEqual(failure);
    });

    it("keeps the members on screen when the same organization loads again", async () => {
      const { result } = await renderLoaded();
      service.getMembers.mockReturnValueOnce(deferred().promise);

      await act(async () => {
        void result.current.switchOrg("org-1");
      });

      expect(result.current.members).toEqual(membersFor("org-1"));
    });

    describe("to the same organization twice", () => {
      async function switchTwice() {
        const { result } = await renderLoaded();
        const older = deferred();
        const newer = deferred();
        service.getOrganization
          .mockReturnValueOnce(older.promise)
          .mockReturnValueOnce(newer.promise);
        service.getMembers.mockClear();

        let first!: Promise<unknown>;
        let second!: Promise<unknown>;
        act(() => {
          first = result.current.switchOrg("org-2");
          second = outcome(result.current.switchOrg("org-2"));
        });
        let settled = false;
        let asked!: Promise<unknown>;
        await act(async () => {
          older.resolve(org2);
          expect(await first).toBe(false);
          asked = outcome(result.current.getMembers("org-2"));
          void asked.then(() => (settled = true));
        });

        expect(service.getMembers).not.toHaveBeenCalled();
        expect(settled).toBe(false);
        expect(result.current.members).toEqual(membersFor("org-1"));
        return { result, newer, second, asked };
      }

      it("loads the members with the second switch", async () => {
        const { result, newer, second, asked } = await switchTwice();

        await act(async () => {
          newer.resolve(org2);
          expect(await second).toBe(true);
          expect(await asked).toBeUndefined();
        });

        expect(service.getMembers).toHaveBeenCalledTimes(1);
        expect(result.current.members).toEqual(membersFor("org-2"));
      });

      it("keeps the first organization when the second switch fails", async () => {
        const { result, newer, second, asked } = await switchTwice();
        const failure = new Error("Not found");

        await act(async () => {
          newer.reject(failure);
          expect(await second).toEqual(failure);
          expect(await asked).toEqual(failure);
        });

        expect(result.current.currentOrg).toEqual(org);
        expect(result.current.members).toEqual(membersFor("org-1"));
      });

      it("shows no members when those of the second switch fail", async () => {
        const { result, newer, second } = await switchTwice();
        const failure = new Error("Failed to fetch members");
        service.getMembers.mockRejectedValueOnce(failure);

        await act(async () => {
          newer.resolve(org2);
          expect(await second).toEqual(failure);
        });

        expect(result.current.currentOrg).toEqual(org2);
        expect(result.current.members).toEqual([]);
      });
    });

    it.each([
      ["deleteOrg", "organization"],
      ["deleteOrg", "members"],
      ["leaveOrg", "organization"],
      ["leaveOrg", "members"],
    ] as const)(
      "gives up a switch when %s removes it while its %s load",
      async (method, phase) => {
        const { result } = await renderLoaded();
        const reply = deferred();
        const slow =
          phase === "organization"
            ? service.getOrganization
            : service.getMembers;
        slow.mockReturnValueOnce(reply.promise);

        let switching!: Promise<unknown>;
        await act(async () => {
          switching = outcome(result.current.switchOrg("org-2"));
        });
        await act(() => result.current[method]("org-2"));
        await act(async () => {
          reply.resolve(phase === "organization" ? org2 : membersFor("org-2"));
          expect(await switching).toBe(false);
        });

        expect(result.current.error).toBeNull();
        expect(result.current.currentOrg).toEqual(org);
        service.getMembers.mockClear();
        await act(() => result.current.getMembers("org-1"));
        expect(service.getMembers).toHaveBeenCalledWith("org-1");
        expect(result.current.members).toEqual(membersFor("org-1"));
      }
    );

    it("keeps an organization created during a switch", async () => {
      const { result } = await renderLoaded();
      const created = { id: "org-new", name: "New", member_count: 1 };
      const reply = deferred();
      service.getOrganization.mockReturnValueOnce(reply.promise);
      service.createOrganization.mockResolvedValue(created);

      await act(async () => {
        const switching = result.current.switchOrg("org-2");
        await result.current.createOrg("New");
        reply.resolve(org2);
        expect(await switching).toBe(false);
      });

      expect(result.current.currentOrg).toEqual(created);
      expect(result.current.members).toEqual([]);
    });

    it("keeps a switch that was made while an organization was created", async () => {
      const { result } = await renderLoaded();
      const creating = deferred();
      service.createOrganization.mockReturnValue(creating.promise);

      await act(async () => {
        const running = result.current.createOrg("New");
        await result.current.switchOrg("org-2");
        creating.resolve({ id: "org-new", name: "New", member_count: 1 });
        await running;
      });

      expect(result.current.organizations).toHaveLength(4);
      expect(result.current.currentOrg).toEqual(org2);
    });

    it("keeps a new name when the organization was requested before it", async () => {
      const { result } = await renderLoaded();
      const renamed = { ...org, name: "Renamed" };
      const older = deferred();
      service.getOrganization
        .mockReturnValueOnce(older.promise)
        .mockResolvedValueOnce(renamed);
      service.updateOrganization.mockResolvedValue(renamed);

      await act(async () => {
        const switching = result.current.switchOrg("org-1");
        await result.current.updateOrg("org-1", "Renamed");
        older.resolve(org);
        expect(await switching).toBe(true);
      });

      expect(result.current.currentOrg).toEqual(renamed);
    });

    it.each([
      ["updateMemberRole", ["org-1", "sam", "admin"], ["admin"], 1],
      ["removeMember", ["org-1", "sam"], [], 0],
    ] as const)(
      "keeps what %s changed when older members arrive",
      async (method, args, roles, count) => {
        const sam = { user_id: "sam", role: "member" };
        service.getMembers.mockResolvedValue([sam]);
        const { result } = await renderLoaded();
        const shown = () => result.current.members.map(({ role }) => role);
        const older = deferred();
        service.getMembers
          .mockReturnValueOnce(older.promise)
          .mockResolvedValueOnce(roles.map((role) => ({ ...sam, role })));
        const call = result.current[method] as (
          ...args: readonly string[]
        ) => Promise<void>;

        let asked!: Promise<void>;
        await act(async () => {
          asked = result.current.getMembers("org-1");
          await call(...args);
        });
        expect(shown()).toEqual(roles);
        expect(result.current.currentOrg?.member_count).toBe(count);

        await act(async () => {
          older.resolve([sam]);
          await asked;
        });
        expect(shown()).toEqual(roles);
      }
    );

    it.each([
      ["updateMemberRole", ["org-1", "shared", "admin"]],
      ["removeMember", ["org-1", "shared"]],
    ] as const)(
      "leaves the shown members alone when %s is for another organization",
      async (method, args) => {
        service.getMembers.mockResolvedValue([
          { user_id: "shared", role: "member" },
        ]);
        const { result } = await renderLoaded();
        await act(() => result.current.switchOrg("org-2"));
        const call = result.current[method] as (
          ...args: readonly string[]
        ) => Promise<void>;

        await act(() => call(...args));

        expect(result.current.members).toEqual([
          { user_id: "shared", role: "member" },
        ]);
      }
    );
  });

  describe("a switch that is running when the list arrives", () => {
    async function listDuringSwitch() {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const reply = deferred();
      service.getOrganizations.mockResolvedValue([org, org2]);
      service.getOrganization.mockReturnValue(reply.promise);
      const view = renderHook(() => useOrganization());
      let switching!: Promise<unknown>;
      await act(async () => {
        switching = outcome(view.result.current.switchOrg("org-2"));
      });
      expect(view.result.current.currentOrg).toEqual(org);
      return { ...view, reply, switching };
    }

    it("is still loading", async () => {
      const { result, reply, switching } = await listDuringSwitch();
      expect(result.current.loading).toBe(true);

      await act(async () => {
        reply.resolve(org2);
        await switching;
      });
      expect(result.current.loading).toBe(false);
    });

    it("takes the error of the first organization's members with it", async () => {
      const failure = new Error("Failed to fetch members");
      service.getMembers.mockRejectedValueOnce(failure);
      const { result, reply, switching } = await listDuringSwitch();
      expect(result.current.error).toEqual(failure);

      await act(async () => {
        reply.resolve(org2);
        expect(await switching).toBe(true);
      });
      expect(result.current.error).toBeNull();
    });
  });

  it("loads once and stops loading under StrictMode", async () => {
    const { result } = renderHook(() => useOrganization(), {
      wrapper: StrictMode,
    });

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.currentOrg).toEqual(org);
    expect(service.getMembers).toHaveBeenCalledTimes(1);
  });

  describe("members requested before the list arrives", () => {
    async function askFirst(orgId: string) {
      const list = deferred();
      const early = deferred();
      service.getOrganizations.mockReturnValue(list.promise);
      service.getMembers.mockReturnValueOnce(early.promise);
      const { result } = renderHook(() => useOrganization());
      let asked!: Promise<unknown>;
      act(() => {
        asked = result.current.getMembers(orgId);
      });
      return { result, list, early, asked };
    }

    it("loads the first organization's members when others were asked for", async () => {
      const { result, list, early, asked } = await askFirst("org-2");
      service.getMembers.mockResolvedValue(membersFor("org-1"));

      await act(async () => list.resolve([org, org2]));
      await act(async () => {
        early.resolve(membersFor("org-2"));
        await asked;
      });

      expect(result.current.currentOrg).toEqual(org);
      expect(result.current.members).toEqual(membersFor("org-1"));
    });

    it("asks once when they are the first organization's", async () => {
      const { result, list, early, asked } = await askFirst("org-1");

      await act(async () => list.resolve([org]));
      await act(async () => {
        early.resolve(membersFor("org-1"));
        await asked;
      });

      expect(service.getMembers).toHaveBeenCalledTimes(1);
      expect(result.current.members).toEqual(membersFor("org-1"));
    });

    it("shows no other organization's members while the first one's load", async () => {
      const { result, list, early, asked } = await askFirst("org-2");
      await act(async () => {
        early.resolve(membersFor("org-2"));
        await asked;
      });
      expect(result.current.members).toEqual(membersFor("org-2"));
      const firsts = deferred();
      service.getMembers.mockReturnValueOnce(firsts.promise);
      let pending!: Promise<void>;
      act(() => {
        pending = result.current.getMembers("org-1");
      });

      await act(async () => list.resolve([org, org2]));
      expect(result.current.currentOrg).toEqual(org);
      expect(result.current.members).toEqual([]);

      await act(async () => {
        firsts.resolve(membersFor("org-1"));
        await pending;
      });
      expect(result.current.members).toEqual(membersFor("org-1"));
      expect(service.getMembers).toHaveBeenCalledTimes(2);
    });
  });
});
