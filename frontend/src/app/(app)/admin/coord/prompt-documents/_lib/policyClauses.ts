import {
  fetchPromptDocument,
  listPromptDocumentClauses,
} from "@/lib/api/operations/coordPromptDocuments";
import type { ProjectPin } from "@/services/http-client";
import type { Clause, PromptDocumentKind } from "../types";
import { clauseRows, firstClauseErases } from "./clauseRows";

export interface PolicyClauses {
  /** In document order. */
  clauses: Clause[];
  /**
   * The policy has no clauses, and text that the first one would erase. None
   * may be added.
   */
  textOnly: boolean;
}

export const TEXT_ONLY =
  "This policy has text that its first clause would erase.";

/** A policy's clauses. Throws when they, or the text without them, cannot be read. */
export async function readClauses(
  kind: PromptDocumentKind,
  name: string,
  pin?: ProjectPin
): Promise<PolicyClauses> {
  const clauses = clauseRows(await listPromptDocumentClauses(kind, name, pin));
  if (clauses.length > 0) return { clauses, textOnly: false };
  const document = await fetchPromptDocument(kind, name, pin);
  return { clauses, textOnly: firstClauseErases(document) };
}
