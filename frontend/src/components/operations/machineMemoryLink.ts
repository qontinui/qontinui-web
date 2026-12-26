/**
 * Links to one machine's rows in "Machine resources" on the Dev Ops page, the
 * table that shows its memory. `useLinkedMachine` follows them there.
 */

const HASH_PREFIX = "#memory-";

export function machineMemoryHref(hostname: string): string {
  return `/admin/coord/devops${HASH_PREFIX}${encodeURIComponent(hostname)}`;
}

/** The hostname that such a link names; null for any other hash. */
export function machineNamedIn(hash: string): string | null {
  if (!hash.startsWith(HASH_PREFIX)) return null;
  const name = hash.slice(HASH_PREFIX.length);
  try {
    return decodeURIComponent(name);
  } catch {
    // Written by hand, with a "%" that encodes nothing.
    return name;
  }
}
