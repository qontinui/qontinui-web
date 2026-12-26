/**
 * Organization API Service
 *
 * API calls for organization management including invitations and members.
 *
 * All requests route through `httpClient` (never bare `fetch`) so they carry
 * the `Authorization: Bearer` header and inherit the shared 401-refresh /
 * session-expiry handling. A bare fetch 401s in prod (Cognito bearer auth).
 */

import type {
  Invitation,
  TeamMember,
  Organization,
} from "@/types/collaboration";
import { httpClient } from "@/services/service-factory";

/**
 * POST an invitation token. It goes in the body, not the path: the token is a
 * credential, and a URL is written to access logs.
 */
async function postInvitationToken(
  action: "preview" | "accept" | "decline",
  token: string,
  fallbackMessage: string
): Promise<Response> {
  const response = await httpClient.fetch(
    `/api/v1/organizations/invitations/${action}`,
    {
      method: "POST",
      body: JSON.stringify({ token }),
    }
  );

  if (!response.ok) {
    const error: { message?: unknown } | null = await response
      .json()
      .catch(() => null);
    throw new Error(
      typeof error?.message === "string" ? error.message : fallbackMessage
    );
  }

  return response;
}

/**
 * List all organizations the current user belongs to
 */
export async function listOrganizations(): Promise<Organization[]> {
  const response = await httpClient.fetch(`/api/v1/organizations`);

  if (!response.ok) {
    throw new Error("Failed to list organizations");
  }

  return response.json();
}

/**
 * Accept an invitation using the token from email link
 */
export async function acceptInvitation(
  token: string
): Promise<{ organization: Organization }> {
  const response = await postInvitationToken(
    "accept",
    token,
    "Failed to accept invitation"
  );
  return response.json();
}

/**
 * Get invitation details from token (to show organization info before accepting)
 */
export async function getInvitationDetails(
  token: string
): Promise<Invitation & { organization: Organization }> {
  const response = await postInvitationToken(
    "preview",
    token,
    "Failed to get invitation details"
  );
  return response.json();
}

/**
 * Decline an invitation
 */
export async function declineInvitation(token: string): Promise<void> {
  await postInvitationToken("decline", token, "Failed to decline invitation");
}

/**
 * Get all members of an organization
 */
export async function getOrganizationMembers(
  organizationId: string
): Promise<TeamMember[]> {
  const response = await httpClient.fetch(
    `/api/v1/organizations/${organizationId}/members`
  );

  if (!response.ok) {
    throw new Error("Failed to get organization members");
  }

  return response.json();
}
