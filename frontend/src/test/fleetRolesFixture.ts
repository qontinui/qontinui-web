/**
 * Coord's answers to the two reads behind the Roles panel, in coord's own form
 * and with the fields that the texts about GitHub's labels need: the role list
 * (`GET /coord/fleet/dispatch-roles`, `dispatch_role_routes.rs`) and which CI
 * host is linked to which machine (`GET /coord/fleet/machines`). A CI host has
 * no `device_ids` here, so its row has no button that removes it.
 */

import {
  ROLE_OPENS,
  isDispatchRole,
} from "@/components/operations/fleetDispatchRoles";

/** The one workstation. */
export const BOX = {
  name: "box-1",
  id: "3e7e4b04-75de-4efb-b718-c8ce8fcf7b17",
};

/** Where a runner is registered, as coord's registrar spells it. */
export const REPO = "acme/app";
export const ORG = "org:acme";

/** What a machine with this role (`null`: none) has in common with the others. */
function withRole(role: string | null) {
  const lane = (open: boolean) => ({
    effective: open ? "open" : "closed_by_role",
    role: open ? "open" : "closed",
    drain: { state: "none", total_devices: 1 },
  });
  const opens =
    role === null
      ? ROLE_OPENS.workhorse
      : isDispatchRole(role)
        ? ROLE_OPENS[role]
        : { agent: false, ci: false };
  return {
    registration: "registered",
    role: role && {
      dispatch_role: role,
      reason: "r",
      version: 1,
      updated_by: "op@example.com",
      updated_at: "2027-01-02T00:00:00Z",
    },
    suggestion: null,
    lanes: { agent: lane(opens.agent), ci: lane(opens.ci) },
    pre_change_sessions: { state: "not_applicable" },
  };
}

export const workstation = (role: string | null) => ({
  ...withRole(role),
  kind: "workstation",
  machine_key: `${BOX.id}/`,
  device_id: BOX.id,
  ci_host_name: null,
  name: BOX.name,
});

/** A CI host with one registration per scope. */
export const ciHost = (
  name: string,
  scopes: (string | null)[],
  role: string | null = null
) => ({
  ...withRole(role),
  kind: "ci_host",
  machine_key: `/${name.toLowerCase()}`,
  device_id: null,
  ci_host_name: name,
  name,
  device_listings: scopes.map((scope, i) => ({
    device_id: `${name}-${i}`,
    scope,
    last_seen_at: "2027-01-02T00:00:00Z",
    registrar_listing: "listed",
  })),
});

export const rolesBody = (...machines: object[]) => ({
  state: "known",
  roles_table: "present",
  machines,
  older_machines_omitted: 0,
  unidentifiable_ci_runner_rows: 0,
  roster_truncated: false,
});

/** The workstation with these CI hosts linked to it. */
export const linksBody = (...ciHosts: string[]) => ({
  machines: [
    {
      device_id: BOX.id,
      hostname: BOX.name,
      state: "online",
      ci_hosts: ciHosts,
      open_window: null,
    },
  ],
  unlinked_ci_hosts: [],
});
