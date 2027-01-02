"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import type { ProjectPin } from "@/services/http-client";
import {
  createPromptDocumentClause,
  deletePromptDocumentClause,
  fetchPromptDocument,
  reorderPromptDocumentClauses,
  updatePromptDocumentAttrs,
  updatePromptDocumentClause,
} from "@/lib/api/operations/coordPromptDocuments";
import {
  TIER_STAYS,
  type ClauseCreate,
  type ClauseUpdate,
  type ClauseTier,
  type PromptDocumentKind,
} from "../types";
import {
  TEXT_ONLY,
  readClauses,
  type PolicyClauses,
} from "../_lib/policyClauses";
import { useRequiredPageWriteGuard } from "./usePageWriteGuardContext";

function message(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

/** What `useClauses` is told beyond the document it manages. */
export interface UseClausesOptions {
  /**
   * Called after a category default-tier edit, so the caller (which owns the
   * document list) can re-read it.
   */
  onAttrsSaved?: () => void;
}

/**
 * Loads and mutates the structured clauses of a single policy document via the
 * coord clause-route proxy
 * (`coord/prompt-documents/:kind/:name/clauses` under `/operations`). Reads gate
 * on tenant membership; writes are tenant-admin-gated (coord re-checks).
 *
 * Only meaningful for `kind === "policy"` documents, and for one document: the
 * caller mounts it anew for another.
 *
 * **Which project, and when nothing is written.** The hook is always under
 * the prompt-documents page's provider (`PageWriteGuardProvider`; the clause
 * manager is always there, inside the list), and throws outside it: there is
 * no unguarded mode. It takes the page's call-time write guard and the page's
 * pin from it. A clause write raced past the page's notice, or sent while the
 * page has no project to pin it to, is refused here, beside its send, and the
 * clause read and every write go in the page's project on every attempt, a
 * write in flight when another tab switches project included.
 * The pin is the page's, never the caller's. It is a VALUE, as for the list's
 * other hooks (plan `2026-11-09-prompt-documents-cross-tab-write-guard`
 * D10): the clause read re-fires only when the page's project changes.
 */
export function useClauses(
  kind: PromptDocumentKind,
  name: string,
  options: UseClausesOptions = {}
) {
  const { onAttrsSaved } = options;
  const page = useRequiredPageWriteGuard();
  // Keyed on the project, not on the page's object: the clause read below
  // re-fires only when the pinned project actually changes.
  const pinTenant = page.pin?.tenant;
  const projectPin = useMemo<ProjectPin | undefined>(
    () => (pinTenant === undefined ? undefined : { tenant: pinTenant }),
    [pinTenant]
  );
  /** Whether a write must not be sent: the page's guard says so. */
  const blocked = () => !page.writeAllowed();
  const [{ clauses, textOnly }, setPolicy] = useState<PolicyClauses>({
    clauses: [],
    textOnly: false,
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setLoading(true);
      setPolicy(await readClauses(kind, name, projectPin));
      setError(null);
    } catch (err) {
      setError(message(err, "Failed to load clauses"));
    } finally {
      setLoading(false);
    }
  }, [kind, name, projectPin]);

  useEffect(() => {
    void load();
  }, [load]);

  /**
   * Whether a clause may be added now, read anew: to a policy that is only text
   * none may be, and neither when that cannot be read. Says why not.
   */
  const mayAdd = async (): Promise<boolean> => {
    if (blocked()) return false;
    try {
      const read = await readClauses(kind, name, projectPin);
      setPolicy(read);
      setError(null);
      if (read.textOnly) {
        toast.error(`Nothing was added. ${TEXT_ONLY}`);
        return false;
      }
    } catch (err) {
      toast.error(
        `Nothing was added: the policy could not be read first. ${message(err, "")}`
      );
      return false;
    }
    return !blocked();
  };

  const createClause = async (body: ClauseCreate): Promise<boolean> => {
    try {
      setSaving(true);
      if (!(await mayAdd())) return false;
      await createPromptDocumentClause(kind, name, body, projectPin);
      toast.success("Clause created");
      await load();
      return true;
    } catch (err) {
      toast.error(message(err, "Failed to create clause"));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const updateClause = async (
    clauseId: string,
    body: ClauseUpdate
  ): Promise<boolean> => {
    if (blocked()) return false;
    const stored = clauses.find((c) => c.clause_id === clauseId);
    if (body.tier === null && stored?.tier) {
      // Coord would answer with success and keep the tier.
      toast.error(`Nothing was saved. ${TIER_STAYS}`);
      return false;
    }
    try {
      setSaving(true);
      await updatePromptDocumentClause(kind, name, clauseId, body, projectPin);
      toast.success("Clause updated");
      await load();
      return true;
    } catch (err) {
      toast.error(message(err, "Failed to update clause"));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const deleteClause = async (clauseId: string): Promise<boolean> => {
    if (blocked()) return false;
    try {
      setSaving(true);
      await deletePromptDocumentClause(kind, name, clauseId, projectPin);
      toast.success("Clause deleted");
      await load();
      return true;
    } catch (err) {
      toast.error(message(err, "Failed to delete clause"));
      return false;
    } finally {
      setSaving(false);
    }
  };

  /** Persist a new order (array of clause_ids). Optimistic: re-fetches after. */
  const reorderClauses = async (clauseIds: string[]): Promise<boolean> => {
    if (blocked()) return false;
    try {
      setSaving(true);
      await reorderPromptDocumentClauses(kind, name, clauseIds, projectPin);
      await load();
      return true;
    } catch (err) {
      toast.error(message(err, "Failed to reorder clauses"));
      return false;
    } finally {
      setSaving(false);
    }
  };

  /**
   * Insert a batch of imported draft clauses (from a pasted `POLICY_CANDIDATES`
   * YAML block). Each is POSTed individually so coord validates every one; a
   * duplicate `clause_id` (409) fails just that clause and is reported. Returns
   * the count actually created.
   */
  const importCandidates = async (
    candidates: ClauseCreate[]
  ): Promise<number> => {
    let created = 0;
    let refused = false;
    const failures: string[] = [];
    try {
      setSaving(true);
      if (!(await mayAdd())) return 0;
      for (const c of candidates) {
        // Before EVERY create, not once before the loop: the project can be
        // switched in another tab while an import is part-way through, and
        // the rest of it would land there. What was already created stays.
        if (blocked()) {
          refused = true;
          break;
        }
        try {
          await createPromptDocumentClause(kind, name, c, projectPin);
          created += 1;
        } catch (err) {
          failures.push(`${c.clause_id}: ${message(err, "rejected")}`);
        }
      }
      if (created > 0) {
        toast.success(
          `Imported ${created} clause${created === 1 ? "" : "s"} as proposed`
        );
      }
      if (failures.length > 0) {
        toast.error(
          `${failures.length} clause(s) not imported: ${failures.join("; ")}`
        );
      }
      // The re-read shows what the run created. A refused run takes it only
      // when the page has a pin: unpinned, it would be served by the project
      // the other tab stored, not this page's.
      if (!refused || projectPin !== undefined) await load();
    } finally {
      setSaving(false);
    }
    return created;
  };

  /**
   * Sets the document's default tier. The server REPLACES the stored attrs with
   * what is sent, so they are read anew: a preamble that somebody changed while
   * the dialog was open stays. So does a tier: nothing is saved when it is no
   * longer `seen`, the one that was replaced on screen.
   */
  const saveDefaultTier = async (
    tier: ClauseTier | null,
    seen: ClauseTier | null
  ): Promise<boolean> => {
    if (blocked()) return false;
    try {
      setSaving(true);
      const stored = await fetchPromptDocument(kind, name, projectPin);
      if (blocked()) return false;
      const stands = stored.attrs?.default_tier ?? null;
      if (stands !== seen && stands !== tier) {
        toast.error(
          `Nothing was saved: somebody set the default tier to ${stands ?? "None"} meanwhile. Close this window and open it again to see it.`
        );
        onAttrsSaved?.();
        return false;
      }
      const attrs = { ...stored.attrs, default_tier: tier };
      // Safe to re-issue (`idempotent: true` in the client):
      // `update_prompt_document` replaces attrs in place with the merged
      // object; an attrs-only edit creates no version row.
      await updatePromptDocumentAttrs(kind, name, attrs, projectPin);
      toast.success("Category settings saved");
      onAttrsSaved?.();
      return true;
    } catch (err) {
      toast.error(message(err, "Failed to save category settings"));
      return false;
    } finally {
      setSaving(false);
    }
  };

  return {
    clauses,
    textOnly,
    loading,
    saving,
    error,
    reload: load,
    createClause,
    updateClause,
    deleteClause,
    reorderClauses,
    importCandidates,
    saveDefaultTier,
  };
}
