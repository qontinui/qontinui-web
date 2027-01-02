"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { DestructiveButton } from "@/components/ui/destructive-button";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  FileInput,
  Loader2,
  Eye,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import { useClauses } from "../_hooks/useClauses";
import { isClauseHeader } from "../_lib/clauseRows";
import { TEXT_ONLY } from "../_lib/policyClauses";
import { ClauseEditorDialog } from "./ClauseEditorDialog";
import { ClauseImportDialog } from "./ClauseImportDialog";
import {
  CLAUSE_STATUS_VARIANT,
  CLAUSE_TIERS,
  TIER_DESCRIPTIONS,
  TIER_INHERIT,
  isRawClause,
  type Clause,
  type ClauseTier,
  type PromptDocument,
} from "../types";
import { lintClause } from "../_lib/clauseLint";

interface ClauseManagerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The policy document whose clauses are managed. `null` while it loads. */
  document: PromptDocument | null;
  loadingBody: boolean;
  /** Refresh the parent document list after a category default-tier edit. */
  onDocsReload: () => void;
}

/** The dialog around the clauses of one `policy` prompt document. */
export function ClauseManagerDialog({
  open,
  onOpenChange,
  document,
  loadingBody,
  onDocsReload,
}: ClauseManagerDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[90vh] max-w-3xl overflow-y-auto"
        data-testid="clause-manager"
      >
        <DialogHeader>
          <DialogTitle>
            Clauses — {document?.description ?? document?.name}
          </DialogTitle>
          <DialogDescription>
            The individual rules inside this policy that AI agents follow, in
            order. Changes save immediately and apply to every agent in your
            workspace.
          </DialogDescription>
        </DialogHeader>

        {loadingBody || !document ? (
          <div className="py-12 text-center text-sm text-muted-foreground">
            Loading document…
          </div>
        ) : (
          // The key: what was read of one document never shows under another.
          <ClauseManager
            key={document.id}
            document={document}
            onDocsReload={onDocsReload}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * The clauses of one document: the ordered list (status/tier badges + reorder),
 * the clause editor, the YAML candidate importer, and the category default-tier
 * editor. All clause CRUD goes through the coord clause-route proxy via
 * `useClauses`, which takes the prompt-documents page's write guard and pin from
 * the page's provider.
 */
function ClauseManager({
  document,
  onDocsReload,
}: {
  document: PromptDocument;
  onDocsReload: () => void;
}) {
  const { name } = document;
  const {
    clauses,
    textOnly,
    loading,
    saving,
    error,
    createClause,
    updateClause,
    deleteClause,
    reorderClauses,
    importCandidates,
    saveAttrs,
  } = useClauses("policy", name, { onAttrsSaved: onDocsReload });

  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<Clause | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Clause | null>(null);

  // As last saved: the document that was opened does not follow a save here.
  const [attrs, setAttrs] = useState(document.attrs);
  const savedTier = attrs?.default_tier ?? null;
  const [defaultTier, setDefaultTier] = useState<ClauseTier | null>(savedTier);

  const existingIds = clauses.map((c) => c.clause_id);
  const known = clauses.length > 0 || (!loading && !error);

  const openCreate = () => {
    setEditing(null);
    setEditorOpen(true);
  };
  const openEdit = (c: Clause) => {
    setEditing(c);
    setEditorOpen(true);
  };

  const move = (index: number, dir: -1 | 1) => {
    const target = index + dir;
    if (target < 0 || target >= clauses.length) return;
    const ids = clauses.map((c) => c.clause_id);
    const moved = ids.splice(index, 1)[0]!;
    ids.splice(target, 0, moved);
    void reorderClauses(ids);
  };

  const saveTier = async () => {
    const next = { ...attrs, default_tier: defaultTier };
    if (await saveAttrs(next)) setAttrs(next);
  };

  return (
    <>
      <div className="space-y-4 py-2">
        {/* Category header editor — the per-category default tier. */}
        <div className="flex items-end gap-3 rounded-lg border border-border bg-muted/30 p-3">
          <div className="space-y-1.5">
            <Label htmlFor="category-default-tier">Category default tier</Label>
            <Select
              value={defaultTier ?? TIER_INHERIT}
              onValueChange={(v) =>
                setDefaultTier(v === TIER_INHERIT ? null : (v as ClauseTier))
              }
            >
              <SelectTrigger
                id="category-default-tier"
                className="w-52"
                data-testid="category-default-tier"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={TIER_INHERIT}>None</SelectItem>
                {CLAUSE_TIERS.map((t) => (
                  <SelectItem key={t} value={t}>
                    {t}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <p className="flex-1 text-xs text-muted-foreground">
            The autonomy level any rule below uses when it hasn&apos;t set its
            own (the rules marked &ldquo;Inherit&rdquo;).{" "}
            {defaultTier
              ? TIER_DESCRIPTIONS[defaultTier]
              : "No default set, so each rule uses only its own setting."}
          </p>
          <Button
            size="sm"
            variant="outline"
            onClick={saveTier}
            disabled={saving || defaultTier === savedTier}
            data-testid="category-default-tier-save"
          >
            {saving && <Loader2 className="size-4 animate-spin" />}
            Save
          </Button>
        </div>

        {/* Toolbar */}
        <div className="flex items-center justify-between">
          <p className="text-sm text-muted-foreground">
            {known &&
              `${clauses.length} clause${clauses.length === 1 ? "" : "s"}`}
          </p>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setImportOpen(true)}
              disabled={textOnly}
              aria-describedby={textOnly ? "clauses-text-only" : undefined}
              data-testid="clause-import-open"
            >
              <FileInput className="size-4" />
              Import YAML
            </Button>
            <Button
              size="sm"
              onClick={openCreate}
              disabled={textOnly}
              aria-describedby={textOnly ? "clauses-text-only" : undefined}
              data-testid="clause-new"
            >
              <Plus className="size-4" />
              New clause
            </Button>
          </div>
        </div>

        {error && (
          <div className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2.5">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <p className="text-sm text-amber-800 dark:text-amber-200">
              Couldn&apos;t load clauses: {error}
            </p>
          </div>
        )}

        {loading && clauses.length === 0 ? (
          <div className="py-10 text-center text-sm text-muted-foreground">
            Loading clauses…
          </div>
        ) : clauses.length === 0 && !error ? (
          <div className="rounded-lg border border-dashed border-border px-4 py-10 text-center">
            {textOnly ? (
              <p
                id="clauses-text-only"
                className="text-sm text-muted-foreground"
              >
                No clauses yet. {TEXT_ONLY} Change the text instead, with
                &ldquo;Edit document&rdquo;.
              </p>
            ) : (
              <p className="text-sm text-muted-foreground">
                No clauses yet. Add one, or import a{" "}
                <code>POLICY_CANDIDATES</code> block.
              </p>
            )}
          </div>
        ) : (
          <div className="space-y-2">
            {clauses.map((c, i) => (
              <ClauseRow
                key={c.clause_id}
                clause={c}
                index={i}
                count={clauses.length}
                saving={saving}
                onEdit={() => openEdit(c)}
                onDelete={() => setDeleteTarget(c)}
                onMove={(dir) => move(i, dir)}
              />
            ))}
          </div>
        )}
      </div>

      <ClauseEditorDialog
        open={editorOpen}
        onOpenChange={setEditorOpen}
        clause={editing}
        category={name}
        defaultTier={defaultTier}
        existingClauseIds={existingIds}
        saving={saving}
        onCreate={createClause}
        onUpdate={updateClause}
      />

      <ClauseImportDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        category={name}
        saving={saving}
        onImport={importCandidates}
      />

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(o) => {
          if (!o) setDeleteTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete clause?</AlertDialogTitle>
            <AlertDialogDescription>
              <span className="font-medium">{deleteTarget?.clause_id}</span>{" "}
              goes out of the policy, and agents no longer follow it. An earlier
              version of this document keeps its text: see &ldquo;Version
              history&rdquo;.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (deleteTarget) void deleteClause(deleteTarget.clause_id);
                setDeleteTarget(null);
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

interface ClauseRowProps {
  clause: Clause;
  index: number;
  count: number;
  saving: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onMove: (dir: -1 | 1) => void;
}

function ClauseRow({
  clause,
  index,
  count,
  saving,
  onEdit,
  onDelete,
  onMove,
}: ClauseRowProps) {
  const raw = isRawClause(clause);
  const lintCount = raw
    ? 0
    : lintClause({
        action: clause.action,
        escalate_if: clause.escalate_if,
        bounds: clause.bounds,
      }).length;
  // First content line after the `## clause:` header, as the row's summary.
  const rawSummary = raw
    ? ((clause.body ?? "")
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l.length > 0 && !isClauseHeader(l)) ?? "")
    : "";

  return (
    <div
      className="group flex items-start gap-3 rounded-lg border border-border bg-card px-3 py-3"
      data-testid={`clause-row-${clause.clause_id}`}
    >
      <div className="flex flex-col">
        <Button
          variant="ghost"
          size="sm"
          className="h-6 w-6 p-0"
          onClick={() => onMove(-1)}
          disabled={saving || index === 0}
          title="Move up"
        >
          <ArrowUp className="size-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="h-6 w-6 p-0"
          onClick={() => onMove(1)}
          disabled={saving || index === count - 1}
          title="Move down"
        >
          <ArrowDown className="size-3.5" />
        </Button>
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <code className="text-sm font-medium">{clause.clause_id}</code>
          {/* A raw row's `status` is not the rule's state: coord leaves it at
              the import seed's default (`proposed`), the body never sets it,
              and the compiler emits the body without it. Showing it would
              mark nearly every served rule "proposed". */}
          {!raw && (
            <Badge variant={CLAUSE_STATUS_VARIANT[clause.status]}>
              {clause.status}
            </Badge>
          )}
          {raw ? (
            <Badge
              variant="secondary"
              title="Stored verbatim — the labelled fields do not apply"
            >
              verbatim
            </Badge>
          ) : (
            <Badge variant="outline">{clause.tier ?? "inherit"}</Badge>
          )}
          {lintCount > 0 && (
            <span
              className="inline-flex items-center gap-1 text-[11px] text-amber-600 dark:text-amber-400"
              title="Authoring-lint warnings — open to review"
            >
              <AlertTriangle className="size-3" />
              {lintCount}
            </span>
          )}
        </div>
        {(raw ? rawSummary : clause.trigger) && (
          <p className="mt-1 truncate text-xs text-muted-foreground">
            {raw ? rawSummary : clause.trigger}
          </p>
        )}
      </div>

      <Button
        variant="ghost"
        size="sm"
        className="h-8 w-8 shrink-0 p-0"
        onClick={onEdit}
        title={raw ? "View clause" : "Edit clause"}
        aria-label={raw ? "View clause" : "Edit clause"}
      >
        {raw ? <Eye className="size-4" /> : <Pencil className="size-4" />}
      </Button>
      <DestructiveButton
        size="sm"
        className="h-8 w-8 shrink-0 p-0"
        onClick={onDelete}
        title="Delete clause"
      >
        <Trash2 className="size-4" />
      </DestructiveButton>
    </div>
  );
}
