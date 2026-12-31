/**
 * What the visitor has written for their proposal, until it is sent: on the way from the landing page
 * to `/signup`, over a reload, and after going back a page. It stays in this browser's session storage
 * and never gets into the address: a proposal can be confidential, and an address ends up in histories
 * and logs. The browser forgets it when the tab closes, unless it reopens the tab.
 */

export const PROPOSAL_FIELDS = [
  "proposal",
  "name",
  "email",
  "company",
] as const;
export type ProposalField = (typeof PROPOSAL_FIELDS)[number];

const keyOf = (field: ProposalField) => `qontinui:proposal-draft:${field}`;

export function saveDraft(field: ProposalField, text: string): void {
  try {
    if (text.trim()) window.sessionStorage.setItem(keyOf(field), text);
    else window.sessionStorage.removeItem(keyOf(field));
  } catch {
    // Storage can be switched off; what is on the page is still there.
  }
}

export function readDraft(field: ProposalField): string {
  try {
    return window.sessionStorage.getItem(keyOf(field)) ?? "";
  } catch {
    return "";
  }
}

/** Puts the draft back into its field. Without one, what stands there is the draft: typed before the script came. */
export function restoreDraft(
  field: ProposalField,
  input: HTMLInputElement | HTMLTextAreaElement
): void {
  const kept = readDraft(field);
  if (kept) input.value = kept;
  else saveDraft(field, input.value);
}

export function clearDraft(): void {
  for (const field of PROPOSAL_FIELDS) saveDraft(field, "");
}
