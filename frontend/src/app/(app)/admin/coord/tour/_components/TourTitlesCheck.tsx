"use client";

import { useEffect } from "react";
import Link from "next/link";
import { UNKNOWN_AMBER } from "@/components/console/statusRow";
import {
  defaultPresentationScopeStore,
  usePresentationScopeSnapshot,
  type PresentationScopeStore,
} from "@/components/presentation/presentationScopeLoader";
import { cn } from "@/lib/utils";

/**
 * Whether the tour will show titles, said BEFORE it starts (operator mode
 * only). In presentation mode a project whose presentation scope cannot be
 * read, or that has no first-party owners, has every title replaced
 * (`redaction.ts`), and the header says so only once the audience can see it.
 *
 * It reads the store the lens and the tenant-policy form share, so a tour
 * started within its max age starts on this answer. The line is always there,
 * one line high while checking and after a good read, so the stops under it
 * do not move as the answer arrives. Amber is for an answer nobody has; a
 * project with no owners is a known answer, as in the header's notice.
 */
export function TourTitlesCheck({
  store = defaultPresentationScopeStore,
}: {
  store?: PresentationScopeStore;
}) {
  const snapshot = usePresentationScopeSnapshot(store);

  useEffect(() => {
    store.ensureFresh();
    const delay = store.msUntilRecheck();
    if (delay === null) return;
    const timer = setTimeout(() => store.ensureFresh(), delay);
    return () => clearTimeout(timer);
  }, [store, snapshot]);

  // What was read under another project selection says nothing about this one.
  const state =
    snapshot.selection === store.currentSelection() ? snapshot.state : null;
  const why =
    state?.status === "error"
      ? "the list of this project's own repository owners could not be read"
      : state?.status === "ready" && state.scope.firstPartyOwners.length === 0
        ? "this project has no repository owners of its own listed"
        : null;
  if (why === null) {
    const ready = state?.status === "ready";
    return (
      <p
        role="status"
        className="text-sm text-muted-foreground"
        data-testid="coord-tour-titles"
        data-tour-titles={ready ? "shown" : "checking"}
      >
        {ready
          ? "Titles can be shown in the tour."
          : "Checking if titles can be shown…"}
      </p>
    );
  }
  return (
    <p
      role="status"
      className={cn(
        "rounded-md border px-3 py-2 text-sm",
        state?.status === "error"
          ? UNKNOWN_AMBER
          : "border-border bg-card text-foreground"
      )}
      data-testid="coord-tour-titles"
      data-tour-titles="hidden"
    >
      Titles will be hidden in the tour: {why}.{" "}
      <Link
        href="/admin/coord/tenant-policy"
        className="font-medium underline underline-offset-4"
      >
        Open Tenant Policy
      </Link>
    </p>
  );
}
