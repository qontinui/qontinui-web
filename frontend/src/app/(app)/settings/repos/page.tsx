"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DestructiveButton } from "@/components/ui/destructive-button";
import { Input } from "@/components/ui/input";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { GitBranch, Loader2, Plus, RefreshCw, Trash2 } from "lucide-react";
import { relativeTime } from "@/components/operations/utils";
import {
  fetchRepos as fetchReposRequest,
  registerRepo,
  removeRepo,
} from "@/lib/api/operations/repos";
import { operationsErrorMessage } from "@/lib/api/operations/base";
import {
  mirrorStatusView,
  mirrorTitle,
} from "@/components/operations/mirrorStatus";
import type { RegisteredRepo } from "@/components/sessions/types";

function isValidRepoSlug(slug: string): boolean {
  const parts = slug.split("/");
  if (parts.length !== 2) return false;
  const [owner, name] = parts;
  return (owner ?? "").length > 0 && (name ?? "").length > 0;
}

/** What removing `repo` does to its entry in coord's shared registry. */
function registryConsequence(repo: RegisteredRepo): string {
  switch (repo.owner_source) {
    case "registration":
      return `Its registry entry is this tenant's, so it is deleted too, and coord stops serving ${repo.repo}.`;
    case "tenant_repos":
      return `Its registry entry carries no tenant and is shared by every tenant. If another tenant has ${repo.repo} enrolled, the entry stays and coord keeps serving it. Otherwise the entry is deleted, and coord stops serving ${repo.repo} for every tenant.`;
    default:
      return "Whether its registry entry is deleted too is unknown: the list did not say whose entry it is.";
  }
}

export default function ReposSettingsPage() {
  const [repos, setRepos] = useState<RegisteredRepo[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [slug, setSlug] = useState("");
  const [adding, setAdding] = useState(false);

  const fetchRepos = useCallback(async () => {
    try {
      const data = await fetchReposRequest();
      setRepos(data.repos);
      setLoadError(null);
    } catch (err) {
      setLoadError(operationsErrorMessage(err));
      toast.error("Failed to load repositories");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchRepos();
  }, [fetchRepos]);

  const handleAdd = async () => {
    const trimmed = slug.trim();
    if (!isValidRepoSlug(trimmed)) {
      toast.error("Invalid format -- use owner/name");
      return;
    }
    setAdding(true);
    try {
      await registerRepo(trimmed);
      toast.success(`Registered ${trimmed}`);
      setSlug("");
      await fetchRepos();
    } catch (err) {
      toast.error(
        `Failed to register repository: ${operationsErrorMessage(err)}`
      );
    } finally {
      setAdding(false);
    }
  };

  const handleDelete = async (repo: string) => {
    try {
      await removeRepo(repo);
      toast.success(`Removed ${repo}`);
      await fetchRepos();
    } catch (err) {
      toast.error(`Failed to remove ${repo}: ${operationsErrorMessage(err)}`);
    }
  };

  const reload = () => {
    setLoading(true);
    fetchRepos();
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="size-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="p-6 space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold flex items-center gap-2">
            <GitBranch className="size-5" />
            Repositories
          </h2>
          <p className="text-sm text-muted-foreground mt-1">
            Manage coordinated repositories
          </p>
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={reload}
          className="text-muted-foreground hover:text-foreground"
        >
          <RefreshCw className="size-4" />
        </Button>
      </div>

      {/* Add repo form */}
      <div className="rounded-lg border border-border">
        <div className="px-4 py-3 border-b border-border bg-muted/50">
          <h3 className="text-sm font-medium">Add Repository</h3>
          <p className="text-xs text-muted-foreground">
            Register a GitHub repository for coordination
          </p>
        </div>
        <div className="p-4">
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              handleAdd();
            }}
          >
            <Input
              type="text"
              placeholder="owner/name"
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              className="bg-background border-border max-w-sm font-mono text-sm"
            />
            <Button
              type="submit"
              variant="brand-primary"
              size="sm"
              disabled={adding || !slug.trim()}
            >
              {adding ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Plus className="size-4" />
              )}
              Add Repository
            </Button>
          </form>
        </div>
      </div>

      {/* Repo list */}
      <div className="rounded-lg border border-border">
        <div className="px-4 py-3 border-b border-border bg-muted/50">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-medium flex items-center gap-2">
                <GitBranch className="size-4" />
                Registered Repositories
              </h3>
              <p className="text-xs text-muted-foreground">
                Repositories tracked by the coordinator
              </p>
            </div>
            {loadError === null && repos.length > 0 && (
              <Badge variant="secondary">{repos.length}</Badge>
            )}
          </div>
        </div>
        <div className="p-4">
          {loadError !== null ? (
            <div
              role="alert"
              className="text-center py-12 space-y-3"
              data-testid="settings-repos-load-error"
              data-ui-bridge-id="settings-repos-load-error"
            >
              <p className="text-sm text-destructive">
                Couldn&apos;t load this tenant&apos;s repositories: {loadError}
              </p>
              <Button variant="outline" size="sm" onClick={reload}>
                Try again
              </Button>
            </div>
          ) : repos.length === 0 ? (
            <div className="text-center py-12">
              <GitBranch className="size-10 mx-auto mb-3 text-muted-foreground" />
              <p className="text-sm text-muted-foreground">
                No repositories registered yet. Add one above to get started.
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {repos.map((repo) => (
                <div
                  key={repo.repo}
                  className="flex items-center justify-between rounded-lg border border-border px-4 py-3"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <GitBranch className="size-4 shrink-0 text-muted-foreground" />
                    <div className="min-w-0">
                      <p className="text-sm font-medium font-mono truncate">
                        {repo.repo}
                      </p>
                      <div className="flex items-center gap-3 mt-0.5 text-xs text-muted-foreground">
                        {repo.last_reconciled_at && (
                          <span>
                            Reconciled {relativeTime(repo.last_reconciled_at)}
                          </span>
                        )}
                        {repo.created_at && (
                          <span>
                            Added{" "}
                            {new Date(repo.created_at).toLocaleDateString()}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Badge
                      variant={mirrorStatusView(repo.mirror_state).tone}
                      title={mirrorTitle(repo.mirror)}
                    >
                      {mirrorStatusView(repo.mirror_state).label}
                    </Badge>
                    <AlertDialog>
                      <AlertDialogTrigger asChild>
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={`Remove ${repo.repo}`}
                        >
                          <Trash2 className="size-4 text-muted-foreground" />
                        </Button>
                      </AlertDialogTrigger>
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>
                            Remove repository?
                          </AlertDialogTitle>
                          <AlertDialogDescription asChild>
                            <div className="space-y-2">
                              <p>
                                {`This un-enrolls ${repo.repo} from coordination for this tenant: its enrollment and repo profile, if it has them, are deleted. A repo un-enrolled here is not enrolled for this tenant again automatically.`}
                              </p>
                              <p>{registryConsequence(repo)}</p>
                              <p>
                                coord may register a deleted entry again when it
                                starts. Adding the repo here again registers it
                                but does not re-enroll it.
                              </p>
                            </div>
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel>Cancel</AlertDialogCancel>
                          <AlertDialogAction asChild>
                            <DestructiveButton
                              onClick={() => handleDelete(repo.repo)}
                            >
                              Remove
                            </DestructiveButton>
                          </AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
