/**
 * useOrganization Hook
 *
 * React hook for organization management including:
 * - Loading and switching organizations
 * - Creating organizations
 * - Managing members
 * - Inviting users
 */

import { useState, useEffect, useCallback, useRef } from "react";
import type {
  Invitation,
  Organization,
  TeamMember,
  MemberRole,
} from "@/types/collaboration";
import { useAuth } from "@/contexts/auth-context";
import { organizationService } from "@/services/service-factory";

// ============================================================================
// Hook Return Type
// ============================================================================

interface UseOrganizationReturn {
  // State
  organizations: Organization[];
  currentOrg: Organization | null;
  members: TeamMember[];
  loading: boolean;
  error: Error | null;

  // Methods
  /**
   * `true` once the organization is selected and its members are loaded.
   * `false` when something newer replaced this switch, which then changed
   * nothing: do not act on it as if the organization were selected.
   */
  switchOrg: (orgId: string) => Promise<boolean>;
  createOrg: (name: string, description?: string) => Promise<Organization>;
  updateOrg: (
    orgId: string,
    name: string,
    description?: string
  ) => Promise<void>;
  deleteOrg: (orgId: string) => Promise<void>;
  inviteMember: (
    orgId: string,
    email: string,
    role: MemberRole
  ) => Promise<Invitation>;
  /**
   * Loads the members of the selected organization. Resolves without loading
   * them when another organization is selected or being switched to.
   */
  getMembers: (orgId: string) => Promise<void>;
  updateMemberRole: (
    orgId: string,
    userId: string,
    role: MemberRole
  ) => Promise<void>;
  removeMember: (orgId: string, userId: string) => Promise<void>;
  leaveOrg: (orgId: string) => Promise<void>;
  refresh: () => Promise<void>;
}

/** A request that is still running or was the last of its kind. */
interface OrgRequest {
  orgId: string;
}

interface SwitchRequest extends OrgRequest {
  /** What `switchOrg` returned for it. */
  done: Promise<boolean>;
}

// ============================================================================
// Hook Implementation
// ============================================================================

export function useOrganization(): UseOrganizationReturn {
  const { user } = useAuth();
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [currentOrg, setCurrentOrg] = useState<Organization | null>(null);
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  // What the state above holds, readable by a reply that arrives later.
  const organizationList = useRef<Organization[]>([]);
  const selectedOrg = useRef<Organization | null>(null);
  // The organization whose members `members` holds.
  const membersOf = useRef<string | null>(null);
  // The newest request of each kind. The reply to an older one is dropped.
  const newestList = useRef<object | null>(null);
  const newestMembers = useRef<OrgRequest | null>(null);
  // Only while the switch is running, members included.
  const newestSwitch = useRef<SwitchRequest | null>(null);
  // How many switches were ever started.
  const switches = useRef(0);
  // Raised by every change made here. A reply that was requested before a
  // change may not show it yet, so it is requested again.
  const changes = useRef(0);
  // What `loading` stands for: everything running that was not replaced.
  const running = useRef(new Set<object>());
  // The error of the last failed member load. It leaves with its organization.
  const membersError = useRef<unknown>(null);

  const start = useCallback((work: object) => {
    running.current.add(work);
    setLoading(true);
  }, []);

  const finish = useCallback((work: object) => {
    running.current.delete(work);
    setLoading(running.current.size > 0);
  }, []);

  /** Make `next` the newest request of its kind; the older one is over. */
  const replace = useCallback(
    <T extends object>(newest: { current: T | null }, next: T | null) => {
      const older = newest.current;
      newest.current = next;
      if (next) start(next);
      if (older) finish(older);
    },
    [start, finish]
  );

  /** The reply, or undefined once `request` was replaced. */
  const ask = useCallback(
    async <T>(
      newest: { current: object | null },
      request: object,
      send: () => Promise<T>
    ): Promise<T | undefined> => {
      for (;;) {
        const seen = changes.current;
        const reply = await send();
        if (newest.current !== request) return undefined;
        if (seen === changes.current) return reply;
      }
    },
    []
  );

  const storeOrganizations = useCallback((orgs: Organization[]) => {
    organizationList.current = orgs;
    setOrganizations(orgs);
  }, []);

  const selectOrg = useCallback(
    (org: Organization | null) => {
      const orgId = org?.id ?? null;
      if (orgId !== (selectedOrg.current?.id ?? null)) {
        // Never show one organization's members under another.
        if (membersOf.current !== orgId) {
          membersOf.current = null;
          setMembers([]);
        }
        if (newestMembers.current?.orgId !== orgId) {
          replace(newestMembers, null);
        }
        const gone = membersError.current;
        setError((shown) => (shown === gone ? null : shown));
      }
      selectedOrg.current = org;
      setCurrentOrg(org);
    },
    [replace]
  );

  /**
   * Take an organization that is gone out of the list and the selection
   */
  const dropOrg = (orgId: string) => {
    changes.current += 1;
    storeOrganizations(
      organizationList.current.filter((org) => org.id !== orgId)
    );
    if (newestSwitch.current?.orgId === orgId) replace(newestSwitch, null);
    if (selectedOrg.current?.id === orgId) {
      selectOrg(organizationList.current[0] ?? null);
    }
  };

  /**
   * Load members for an organization. A request that was replaced changes
   * nothing, and does not fail.
   */
  const loadMembers = useCallback(
    async (orgId: string) => {
      const request = { orgId };
      replace(newestMembers, request);
      try {
        const orgMembers = await ask(newestMembers, request, () =>
          organizationService.getMembers(orgId)
        );
        if (!orgMembers) return;
        membersOf.current = orgId;
        setMembers(orgMembers);
      } catch (err) {
        console.error("[useOrganization] Failed to load members:", err);
        if (newestMembers.current !== request) return;
        newestMembers.current = null;
        membersError.current = err;
        throw err;
      } finally {
        finish(request);
      }
    },
    [ask, finish, replace]
  );

  /**
   * Load all organizations
   */
  const loadOrganizations = useCallback(async () => {
    const request = {};
    replace(newestList, request);
    setError(null);

    let listed = false;
    try {
      const orgs = await ask(newestList, request, () =>
        organizationService.getOrganizations()
      );
      if (!orgs) return;
      storeOrganizations(orgs);
      listed = true;

      // Set first org as current if none selected
      const first = orgs[0];
      if (first && !selectedOrg.current) {
        selectOrg(first);
        // A page may have asked for its members before the list arrived.
        if (!newestMembers.current) await loadMembers(first.id);
      }
    } catch (err) {
      console.error("[useOrganization] Failed to load organizations:", err);
      if (listed || newestList.current === request) setError(err as Error);
    } finally {
      finish(request);
    }
  }, [ask, finish, loadMembers, replace, selectOrg, storeOrganizations]);

  /**
   * Initial load
   */
  useEffect(() => {
    loadOrganizations();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Switch to a different organization. Stable across renders, as is
   * `getMembers`: pages load from an effect that depends on both.
   */
  const switchOrg = useCallback(
    (orgId: string): Promise<boolean> => {
      const request: SwitchRequest = { orgId, done: Promise.resolve(false) };
      const isNewest = () => newestSwitch.current === request;

      const run = async (): Promise<boolean> => {
        setError(null);
        try {
          const org = await ask(newestSwitch, request, () =>
            organizationService.getOrganization(orgId)
          );
          if (!org) return false;
          selectOrg(org);
          await loadMembers(orgId);
          return isNewest();
        } catch (err) {
          console.error(
            "[useOrganization] Failed to switch organization:",
            err
          );
          if (!isNewest()) return false;
          setError(err as Error);
          throw err;
        } finally {
          if (isNewest()) newestSwitch.current = null;
          finish(request);
        }
      };

      switches.current += 1;
      replace(newestSwitch, request);
      request.done = run();
      return request.done;
    },
    [ask, finish, loadMembers, replace, selectOrg]
  );

  /**
   * Create a new organization, and select it unless a switch was started since
   */
  const createOrg = async (
    name: string,
    description?: string
  ): Promise<Organization> => {
    const work = {};
    const switchesBefore = switches.current;
    start(work);
    setError(null);

    try {
      const newOrg = await organizationService.createOrganization(
        name,
        description
      );

      // Add to organizations list, which may have been loaded with it already
      const orgs = organizationList.current;
      changes.current += 1;
      storeOrganizations(
        orgs.some((org) => org.id === newOrg.id)
          ? orgs.map((org) => (org.id === newOrg.id ? newOrg : org))
          : [...orgs, newOrg]
      );

      // Switch to new org
      if (switches.current === switchesBefore) {
        replace(newestSwitch, null);
        selectOrg(newOrg);
      }

      return newOrg;
    } catch (err) {
      console.error("[useOrganization] Failed to create organization:", err);
      setError(err as Error);
      throw err;
    } finally {
      finish(work);
    }
  };

  /**
   * Update an organization
   */
  const updateOrg = async (
    orgId: string,
    name: string,
    description?: string
  ): Promise<void> => {
    const work = {};
    start(work);
    setError(null);

    try {
      const updates =
        description !== undefined ? { name, description } : { name };
      const updatedOrg = await organizationService.updateOrganization(
        orgId,
        updates
      );

      // Update in organizations list
      changes.current += 1;
      storeOrganizations(
        organizationList.current.map((org) =>
          org.id === orgId ? updatedOrg : org
        )
      );

      // Update current org if it's the one being updated
      if (selectedOrg.current?.id === orgId) {
        selectOrg(updatedOrg);
      }
    } catch (err) {
      console.error("[useOrganization] Failed to update organization:", err);
      setError(err as Error);
      throw err;
    } finally {
      finish(work);
    }
  };

  /**
   * Delete an organization
   */
  const deleteOrg = async (orgId: string): Promise<void> => {
    const work = {};
    start(work);
    setError(null);

    try {
      await organizationService.deleteOrganization(orgId);
      dropOrg(orgId);
    } catch (err) {
      console.error("[useOrganization] Failed to delete organization:", err);
      setError(err as Error);
      throw err;
    } finally {
      finish(work);
    }
  };

  /**
   * Invite a member to an organization
   */
  const inviteMember = async (
    orgId: string,
    email: string,
    role: MemberRole
  ): Promise<Invitation> => {
    const work = {};
    start(work);
    setError(null);

    try {
      // An invitation adds no member until it is accepted: nothing to reload.
      return await organizationService.inviteMember(orgId, email, role);
    } catch (err) {
      console.error("[useOrganization] Failed to invite member:", err);
      setError(err as Error);
      throw err;
    } finally {
      finish(work);
    }
  };

  /**
   * Get members for an organization. A switch loads its organization's members
   * itself: asked for those, wait for the switch. Asked for the members of an
   * organization that is no longer the wanted one, do nothing.
   */
  const getMembers = useCallback(
    async (orgId: string): Promise<void> => {
      const switching = newestSwitch.current;
      if (switching?.orgId === orgId) {
        await switching.done;
        return;
      }
      const wanted = switching?.orgId ?? selectedOrg.current?.id;
      if (wanted !== undefined && wanted !== orgId) return;

      setError(null);
      try {
        await loadMembers(orgId);
      } catch (err) {
        setError(err as Error);
        throw err;
      }
    },
    [loadMembers]
  );

  /**
   * Update a member's role
   */
  const updateMemberRole = async (
    orgId: string,
    userId: string,
    role: MemberRole
  ): Promise<void> => {
    const work = {};
    start(work);
    setError(null);

    try {
      await organizationService.updateMemberRole(orgId, userId, role);
      changes.current += 1;

      // Update member in list, if it is this organization's
      if (membersOf.current === orgId) {
        setMembers((prev) =>
          prev.map((member) =>
            member.user_id === userId ? { ...member, role } : member
          )
        );
      }
    } catch (err) {
      console.error("[useOrganization] Failed to update member role:", err);
      setError(err as Error);
      throw err;
    } finally {
      finish(work);
    }
  };

  /**
   * Remove a member from an organization
   */
  const removeMember = async (orgId: string, userId: string): Promise<void> => {
    const work = {};
    start(work);
    setError(null);

    try {
      await organizationService.removeMember(orgId, userId);
      changes.current += 1;

      // Remove member from list, if it is this organization's
      if (membersOf.current === orgId) {
        setMembers((prev) =>
          prev.filter((member) => member.user_id !== userId)
        );
      }

      // Update member count in current org
      const selected = selectedOrg.current;
      if (selected?.id === orgId) {
        selectOrg({
          ...selected,
          member_count: Math.max(0, selected.member_count - 1),
        });
      }
    } catch (err) {
      console.error("[useOrganization] Failed to remove member:", err);
      setError(err as Error);
      throw err;
    } finally {
      finish(work);
    }
  };

  /**
   * Leave an organization
   */
  const leaveOrg = async (orgId: string): Promise<void> => {
    const work = {};
    start(work);
    setError(null);

    try {
      if (!user) throw new Error("Sign in to leave an organization.");

      // Leave organization by removing yourself as a member
      await organizationService.removeMember(orgId, user.id);
      dropOrg(orgId);
    } catch (err) {
      console.error("[useOrganization] Failed to leave organization:", err);
      setError(err as Error);
      throw err;
    } finally {
      finish(work);
    }
  };

  /**
   * Refresh organizations
   */
  const refresh = async (): Promise<void> => {
    await loadOrganizations();
  };

  return {
    organizations,
    currentOrg,
    members,
    loading,
    error,
    switchOrg,
    createOrg,
    updateOrg,
    deleteOrg,
    inviteMember,
    getMembers,
    updateMemberRole,
    removeMember,
    leaveOrg,
    refresh,
  };
}
