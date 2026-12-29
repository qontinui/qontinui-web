/**
 * The public contact address. qontinui.com receives mail (Google Workspace MX); qontinui.io has no MX
 * record, so an address there would bounce. Kept in a plain module, not the "use client" one, so a
 * Server Component that imports it gets the string rather than a client reference.
 */
export const CONTACT_EMAIL = "contact@qontinui.com";

export function contactMailto(subject: string): string {
  return `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent(subject)}`;
}
