"use client";

import { Suspense, useRef, useState, type ReactNode, type Ref } from "react";
import {
  FolderOpen,
  Loader2,
  MousePointerClick,
  Plus,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";

import { LoadFailureWithRetry } from "@/components/overview/LoadFailureWithRetry";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { useAutomation } from "@/contexts/automation-context";
import { useActiveProjectId } from "@/hooks/use-active-project-id";
import { useProjects } from "@/hooks/use-projects";
import { useQueryRead } from "@/hooks/use-query-read";

interface RequireProjectProps {
  children: ReactNode;
  /** Page name to show in the message (e.g., "Workflows", "States") */
  pageName?: string;
}

/**
 * What stands in place of the page. Its button leads to the page that lists the
 * projects: there one is created or chosen.
 */
function NoProject({
  icon: Icon,
  heading,
  headingRef,
  action,
  children,
}: {
  icon: LucideIcon;
  heading: string;
  headingRef: Ref<HTMLHeadingElement>;
  action: { icon: LucideIcon; label: string };
  children: ReactNode;
}) {
  return (
    <div className="flex items-center justify-center min-h-[400px] p-4">
      <Card className="bg-surface-raised/30 border-border-subtle/50 border-dashed backdrop-blur-sm max-w-md">
        <CardContent className="p-12 text-center">
          <div className="w-16 h-16 bg-brand-primary/10 rounded-full flex items-center justify-center mx-auto mb-4">
            <Icon className="w-8 h-8 text-brand-primary" />
          </div>
          <h4
            ref={headingRef}
            className="text-xl font-semibold mb-2 text-text-muted"
          >
            {heading}
          </h4>
          <p className="text-text-muted mb-6">{children}</p>
          <Button
            asChild
            className="bg-brand-primary hover:bg-brand-primary/80 text-black font-medium"
          >
            <Link href="/tools/visual-automation">
              <action.icon className="w-4 h-4 mr-2" />
              {action.label}
            </Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}

/**
 * Shows the page when a project is known: from the address, chosen before, or
 * as imported data. Otherwise it says why there is none: the projects could
 * not be read, or none is selected.
 *
 * A list that was read and is empty comes first. It says "No projects yet" also to a
 * reader whose browser still knows a project, or holds imported data.
 */
export function RequireProject({
  children,
  pageName = "this page",
}: RequireProjectProps) {
  return (
    <Suspense fallback={null}>
      <RequireProjectContent pageName={pageName}>
        {children}
      </RequireProjectContent>
    </Suspense>
  );
}

function RequireProjectContent({
  children,
  pageName,
}: Required<RequireProjectProps>) {
  const read = useQueryRead(useProjects());
  const activeProjectId = useActiveProjectId();
  const { states } = useAutomation();
  // A config file can be imported without a project in the backend. It opens the
  // page while the list of projects is read, has one, or could not be read.
  const isProjectKnown = activeProjectId !== null || states?.length > 0;

  /** The start of what the gate shows: its heading, or that of the page. */
  const startRef = useRef<HTMLHeadingElement & HTMLSpanElement>(null);

  // A list that was never read is not an empty one. It keeps the reader out
  // only where no project is known: a page reports its own failures.
  const failure =
    read.data === undefined && !isProjectKnown ? read.failure : null;
  const [hasFailed, setHasFailed] = useState(false);
  if (failure !== null && !hasFailed) setHasFailed(true);

  // A known project need not wait for the list, which is asked for again and
  // again for some seconds when it cannot be read.
  if (read.isLoading && !isProjectKnown) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <Loader2 className="h-8 w-8 animate-spin text-brand-primary" />
      </div>
    );
  }

  if (read.data?.length === 0) {
    return (
      <NoProject
        icon={FolderOpen}
        heading="No projects yet"
        headingRef={startRef}
        action={{ icon: Plus, label: "Create First Project" }}
      >
        Create your first project to access {pageName}
      </NoProject>
    );
  }

  if (failure !== null) {
    return (
      <LoadFailureWithRetry
        what="your projects"
        read={{ ...read, failure }}
        focusAfterwards={startRef}
        forbidden="Your account isn't allowed to see the list of projects."
        className="mx-auto flex min-h-[400px] max-w-md flex-col items-start justify-center p-4"
      />
    );
  }

  if (!isProjectKnown) {
    return (
      <NoProject
        icon={MousePointerClick}
        heading="No project selected"
        headingRef={startRef}
        action={{ icon: FolderOpen, label: "Choose a Project" }}
      >
        Select or create a project under Visual Automation to access {pageName}
      </NoProject>
    );
  }

  return (
    <>
      {hasFailed && (
        <span ref={startRef} tabIndex={-1} className="sr-only">
          {pageName}
        </span>
      )}
      {children}
    </>
  );
}
