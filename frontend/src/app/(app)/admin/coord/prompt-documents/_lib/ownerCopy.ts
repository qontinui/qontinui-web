/**
 * The owner copy: a project's policies copied from the project its owner keeps
 * them in, and following it (plan
 * `2026-12-29-a-new-project-starts-with-the-owners-current-policies`).
 */

/** Coord's stamp for such a copy in a document's `default_source`. */
const OWNER_COPY_PREFIX = "prompt_doc_owner/";

export function isOwnerCopy(defaultSource: string | null | undefined): boolean {
  return defaultSource?.startsWith(OWNER_COPY_PREFIX) ?? false;
}

export type OwnerCopyState =
  | "current"
  | "behind"
  | "awaiting_approval"
  | "edited"
  | "not_following"
  | "missing";

export interface OwnerCopyDocument {
  name: string;
  state: OwnerCopyState;
  /** This project's version; `null` when it has no such document. */
  version: number | null;
  source_version: number;
  copied_version: number | null;
  /** The text is already the source's; copying only makes it follow. */
  same_text: boolean;
}

/** `GET …/prompt-document-owner-copy`. */
export interface OwnerCopyStatus {
  follows: boolean;
  /** This caller may copy now. */
  can_copy: boolean;
  outside_reader_count?: number;
  documents?: OwnerCopyDocument[];
  /** The next two only for an administrator of the source. */
  outside_readers?: { kind: "member" | "device" | "group"; label: string }[];
  preview_token?: string;
}

const count = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

/** The documents a copy would change, or start to follow. */
export function documentsToCopy(status: OwnerCopyStatus): OwnerCopyDocument[] {
  return (status.documents ?? []).filter((d) => d.state !== "current");
}

/**
 * The one line above the document list, or `null` when there is nothing to
 * say: a project that does not follow, seen by someone who cannot change that.
 */
export function ownerCopySummary(status: OwnerCopyStatus): string | null {
  const docs = status.documents ?? [];
  const waiting = docs.filter((d) => d.state === "awaiting_approval").length;
  const behind = docs.filter((d) => d.state === "behind").length;
  const edited = docs.filter((d) => d.state === "edited").length;
  const apart = docs.filter(
    (d) =>
      d.state === "missing" ||
      d.state === "not_following" ||
      d.state === "edited"
  ).length;
  const readers = status.outside_reader_count ?? 0;

  if (!status.follows) {
    if (docs.length === 0) return null;
    return readers > 0
      ? "This project can't take over your current policies, because people outside their project can read this one's."
      : "This project does not follow your current policies.";
  }
  const parts: string[] = [];
  if (readers > 0) {
    parts.push(
      "The policies here are no longer updated: people outside the owner's project can read them."
    );
  } else {
    parts.push(
      apart > 0
        ? `${docs.length - apart} of ${docs.length} policies here follow the owner's current ones.`
        : "The policies here follow the owner's current ones."
    );
    if (waiting > 0) {
      parts.push(
        `${count(waiting, "policy waits", "policies wait")} for an administrator's approval, because an agent made the change.`
      );
    }
    if (behind > 0) {
      parts.push(
        `${count(behind, "policy is", "policies are")} updated within ten minutes.`
      );
    }
  }
  if (edited > 0) {
    parts.push(
      `${count(edited, "policy was", "policies were")} edited here and ${edited === 1 ? "stays" : "stay"} as edited.`
    );
  }
  return parts.join(" ");
}

/** What copying does to one document. */
export function copyEffect(doc: OwnerCopyDocument): string {
  if (doc.state === "missing") return "added";
  if (doc.same_text) return "same text, starts to follow";
  if (doc.state === "edited") return "replaces your edits";
  return "replaced";
}

/** Coord answered, and copied nothing. */
export function wasRefused(message: string): boolean {
  return /failed: 4\d\d\b/.test(message);
}

/**
 * Why the click did not end in "copied". `reread` says whether the state was
 * read again afterwards: without that, nothing on the page can tell.
 */
export function copyFailure(message: string, reread: boolean): string {
  if (message.includes("preview_moved")) {
    return "A policy changed since you opened this list. Check it again and confirm.";
  }
  if (message.includes("outside_readers")) {
    return "Nothing was copied: people outside the owner's project can read this one's policies.";
  }
  if (message.includes("source_admin_required")) {
    return "Nothing was copied: only an administrator of the project these policies come from can copy them.";
  }
  if (wasRefused(message)) return `The policies were not copied: ${message}`;
  return reread
    ? "No answer came back. The list below is how the policies are now."
    : "No answer came back, so the policies may or may not have been copied. Reload the page to see.";
}
