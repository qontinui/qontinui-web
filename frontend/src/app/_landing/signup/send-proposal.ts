import { ApiConfig } from "@/services/api-config";

import { PROPOSAL_FIELDS, type ProposalField } from "../start/draft";

/**
 * Sends the sign-up form to the backend (`backend/app/api/v1/endpoints/project_proposals.py`) and
 * turns every answer into something the form can show. No account is created here: the backend stores
 * the proposal and tells the team.
 */

/** The shortest and the longest proposal the server takes (`ProjectProposalCreate`), in characters. */
export const PROPOSAL_MIN = 20;
export const PROPOSAL_MAX = 8000;
/** After this the visitor is told that we do not know, instead of waiting on. */
const PATIENCE_MS = 30_000;

export interface ProposalForm extends Record<ProposalField, string> {
  /** A field people never see. Programs that fill every field fill this one too. */
  website: string;
}
export type FieldErrors = Partial<Record<ProposalField, string>>;

export type SendResult =
  | { kind: "sent"; reference: string }
  | { kind: "refused"; errors: FieldErrors }
  | { kind: "too-many" }
  | { kind: "failed" };

const MESSAGE: Record<ProposalField, string> = {
  proposal: "Please describe it in a sentence or two.",
  name: "Please enter your name.",
  email: "Please check this email address.",
  company: "Please shorten the company name.",
};

const written = (n: number) => n.toLocaleString("en-US");

/** What can be told before anything is sent. The server decides in the end. */
export function check(form: ProposalForm): FieldErrors {
  const errors: FieldErrors = {};
  const length = [...form.proposal.trim()].length;
  if (length < PROPOSAL_MIN) errors.proposal = MESSAGE.proposal;
  // The field takes any length: cut off by the browser, the end of a pasted text would be gone unseen.
  if (length > PROPOSAL_MAX) {
    errors.proposal = `Please shorten this to ${written(PROPOSAL_MAX)} characters. It has ${written(length)} now. You can send the rest by email.`;
  }
  if (!form.name.trim()) errors.name = MESSAGE.name;
  const email = form.email.trim();
  if (!email) errors.email = "Please enter your email address.";
  else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    errors.email = MESSAGE.email;
  return errors;
}

/** The fields a 422 names, as the form's own messages. */
function refusedFields(body: unknown): FieldErrors {
  const details = (body as { details?: unknown } | null)?.details;
  if (!Array.isArray(details)) return {};
  const errors: FieldErrors = {};
  for (const detail of details) {
    const path = String((detail as { field?: unknown } | null)?.field ?? "");
    const name = PROPOSAL_FIELDS.find((field) => path === `body.${field}`);
    if (name) errors[name] = MESSAGE[name];
  }
  return errors;
}

/** `submissionId` names one submission: sent again with the same one, the server stores the proposal once. */
export async function sendProposal(
  form: ProposalForm,
  submissionId?: string
): Promise<SendResult> {
  try {
    const response = await fetch(
      `${ApiConfig.API_BASE_URL}/api/v1/project-proposals`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "omit",
        signal: AbortSignal.timeout(PATIENCE_MS),
        body: JSON.stringify({
          proposal: form.proposal,
          name: form.name,
          email: form.email.trim(),
          company: form.company.trim() || null,
          website: form.website,
          submission_id: submissionId,
        }),
      }
    );
    if (response.status === 429) return { kind: "too-many" };
    const body: unknown = await response.json().catch(() => null);
    if (response.status === 201) {
      const reference = (body as { reference?: unknown } | null)?.reference;
      return typeof reference === "string"
        ? { kind: "sent", reference }
        : { kind: "failed" };
    }
    if (response.status === 422) {
      const errors = refusedFields(body);
      if (Object.keys(errors).length > 0) return { kind: "refused", errors };
    }
    return { kind: "failed" };
  } catch {
    return { kind: "failed" };
  }
}
