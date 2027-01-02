/**
 * Reading the overlord's two documents from coord: as they stand now, and as an
 * earlier version read. No React.
 */

import { httpBodyOf, httpStatusOf } from "@/components/admin/coord/httpStatus";
import {
  fetchPromptDocument,
  fetchPromptDocumentVersion,
  listPromptDocumentClauses,
  listPromptDocumentVersions,
} from "@/lib/api/operations/coordPromptDocuments";
import type { ProjectPin } from "@/services/http-client";
import {
  clauseRows,
  firstClauseErases,
} from "../../../prompt-documents/_lib/clauseRows";
import type { PromptDocumentVersionMeta } from "../../../prompt-documents/types";
import { parseLayout } from "./ruleLayout";
import type { Layout } from "./ruleLayout";
import { entriesOf } from "./ruleModel";
import type { Entry, OverlordDocument } from "./ruleModel";
import { parseServedText } from "./servedText";

export interface ServedDocument {
  /** In the order of the document. */
  entries: Entry[];
  layout: Layout;
  version: number;
  /** When it last changed, ISO 8601. */
  changedAt: string;
  /**
   * Coord holds the document as text and has no row for any entry. Its entries
   * can be read and not changed, and a new one would erase them.
   */
  textOnly: boolean;
}

/** A 404 is an answer, unless coord says in it that it could not look. */
function isAbsent(err: unknown): boolean {
  return (
    httpStatusOf(err) === 404 && !(httpBodyOf(err) ?? "").includes("degraded")
  );
}

/** The document as it stands; null when this project has no such document. */
export async function readDocument(
  name: OverlordDocument,
  pin: ProjectPin
): Promise<ServedDocument | null> {
  try {
    const [served, rows] = await Promise.all([
      fetchPromptDocument("policy", name, pin),
      listPromptDocumentClauses("policy", name, pin).then(clauseRows),
    ]);
    const text = parseServedText(served.body);
    const textOnly = rows.length === 0 && firstClauseErases(served);
    return {
      entries: textOnly
        ? entriesOf(text.clauses).map((e) => ({ ...e, editable: false }))
        : entriesOf(rows),
      layout: parseLayout(text.preamble),
      version: served.current_version,
      changedAt: served.updated_at,
      textOnly,
    };
  } catch (err) {
    if (isAbsent(err)) return null;
    throw err;
  }
}

/** Every version of the document, newest first, without its text. */
export async function listVersions(
  name: OverlordDocument,
  pin: ProjectPin
): Promise<PromptDocumentVersionMeta[]> {
  const { versions } = await listPromptDocumentVersions("policy", name, pin);
  return [...versions].sort((a, b) => b.version_number - a.version_number);
}

/** The document as one version held it. */
export interface EarlierVersion {
  entries: Entry[];
  /** When it was written, ISO 8601. */
  writtenAt: string;
}

const MOST_KEPT = 24;
const kept = new Map<string, Promise<EarlierVersion>>();

/** One version. It never changes, so it is read once. */
export function readVersion(
  name: OverlordDocument,
  version: number,
  pin: ProjectPin
): Promise<EarlierVersion> {
  const key = `${pin.tenant}/${name}/${version}`;
  const known = kept.get(key);
  if (known) return known;
  const read = fetchPromptDocumentVersion("policy", name, version, pin).then(
    (served) => ({
      entries: entriesOf(parseServedText(served.body).clauses),
      writtenAt: served.created_at,
    })
  );
  read.catch(() => kept.delete(key));
  kept.set(key, read);
  const oldest = kept.keys().next();
  if (kept.size > MOST_KEPT && !oldest.done) kept.delete(oldest.value);
  return read;
}
