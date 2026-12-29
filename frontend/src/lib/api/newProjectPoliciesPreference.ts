/**
 * The remembered answer to "start with the owner's policies?", in the user's
 * own preferences (`/api/v1/users/me/preferences`).
 */

import type { NewProjectPolicies } from "@/components/sessions/types";
import { ApiConfig } from "@/services/api-config";
import { httpClient } from "@/services/service-factory";

const PREFERENCES_URL = `${ApiConfig.API_BASE_URL}/api/v1/users/me/preferences`;

/** `null`: nothing saved, or it could not be read. Both mean the default. */
export async function readNewProjectPolicies(): Promise<NewProjectPolicies | null> {
  try {
    const res = await httpClient.fetch(PREFERENCES_URL);
    if (!res.ok) return null;
    const body = (await res.json()) as {
      new_project_policies?: NewProjectPolicies | null;
    };
    return body.new_project_policies ?? null;
  } catch {
    return null;
  }
}

/** `false` when it was not saved. */
export async function saveNewProjectPolicies(
  choice: NewProjectPolicies
): Promise<boolean> {
  try {
    const res = await httpClient.fetch(PREFERENCES_URL, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ new_project_policies: choice }),
    });
    return res.ok;
  } catch {
    return false;
  }
}
