import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CollaboratorList } from "@/components/automation-builder/components/_components/CollaboratorList";
import type { components } from "@/lib/api-client/generated-types";
import type { HttpClient } from "../http-client";
import { ProjectCollaborationService } from "./project-collaboration-service";

type Row = components["schemas"]["CollaboratorResponse"];

const base = {
  project_id: "0f211eb2-1cd5-415a-9969-7ef55c3145c1",
  created_at: "2026-12-24T07:00:00Z",
  created_by: null,
  expires_at: null,
  is_expired: false,
  avatar_url: null,
};
const userRow: Row = {
  ...base,
  id: "row-user",
  user_id: "user-1",
  organization_id: null,
  permission_level: "edit",
  username: "sam",
  full_name: null,
  email: "sam@example.com",
  organization_name: null,
};
const orgRow: Row = {
  ...base,
  id: "row-org",
  user_id: null,
  organization_id: "org-1",
  permission_level: "view",
  expires_at: "2026-12-20T12:00:00Z",
  is_expired: true,
  username: null,
  full_name: null,
  email: null,
  organization_name: "Acme Robotics",
};

function serviceAnswering(body: unknown) {
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => ({
    ok: true,
    json: async () => body,
  }));
  const service = new ProjectCollaborationService({
    fetch,
  } as unknown as HttpClient);
  const sent = () => JSON.parse(String(fetch.mock.calls[0]?.[1]?.body));
  return { service, sent };
}

describe("ProjectCollaborationService", () => {
  it("returns people and organizations the collaborator list can render", async () => {
    const { service } = serviceAnswering([userRow, orgRow]);

    render(
      <CollaboratorList
        collaborators={await service.getCollaborators("p1")}
        actionLoading={null}
        onChangePermission={vi.fn()}
        onRevoke={vi.fn()}
      />
    );

    expect(screen.getByText("sam")).toBeTruthy();
    expect(screen.getByText("sam@example.com")).toBeTruthy();
    expect(screen.getByText("Can Edit")).toBeTruthy();
    expect(screen.getByText("Acme Robotics")).toBeTruthy();
    expect(screen.getByText(/^Expired/)).toBeTruthy();
    expect(screen.getByLabelText("Remove Acme Robotics")).toBeTruthy();
    expect(screen.getByText("Can View")).toBeTruthy();
  });

  it("sends the chosen permission under the name the API reads", async () => {
    const user = serviceAnswering({});
    await user.service.shareProject("p1", "user-1", "edit");
    expect(user.sent()).toEqual({
      user_id: "user-1",
      permission_level: "edit",
    });

    const org = serviceAnswering({});
    await org.service.shareWithOrganization(
      "p1",
      "org-1",
      "admin",
      "2026-12-31"
    );
    expect(org.sent()).toEqual({
      organization_id: "org-1",
      permission_level: "admin",
      expires_at: new Date(2026, 11, 31, 23, 59, 59).toISOString(),
    });

    const change = serviceAnswering({});
    await change.service.updateCollaboratorPermission("p1", "row-1", "comment");
    expect(change.sent()).toEqual({ permission_level: "comment" });
  });
});
