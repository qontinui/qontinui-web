"use client";

export const dynamic = "force-dynamic";

import {
  createContext,
  Suspense,
  useContext,
  useRef,
  type RefObject,
} from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import { automationKey } from "@/components/testing/automation-choice";
import {
  ComparisonSelector,
  lastTwoRuns,
  type ComparisonChoice,
} from "@/components/testing/ComparisonSelector";
import { comparisonPath, globalPaths } from "@/components/testing/paths";
import { TestRunComparison } from "@/components/testing/TestRunComparison";
import { CHOOSE_PROJECT } from "@/components/testing/utils";
import { RequireProject } from "@/components/require-project";
import { Button } from "@/components/ui/button";
import { useActiveProjectId } from "@/hooks/use-active-project-id";
import { useFocusOnChange } from "@/hooks/use-focus-on-change";
import { useAutomations, useTestRunComparison } from "@/hooks/useTesting";

/** The label of the box in which the reader made the last choice. */
const UsedBox = createContext<RefObject<string | null> | null>(null);

/**
 * With two runs in the address the page is not inside `RequireProject`: the
 * runs say which project and which automation they belong to. Without them it
 * offers the runs of the project that is chosen.
 */
function ComparePageContent() {
  const params = useSearchParams();
  const run1 = params.get("run1");
  const run2 = params.get("run2");
  const inAddress = { automation: params.get("automation"), run1, run2 };

  // The page is built anew when it gets its two runs. The reader stays on the
  // box in which the choice was made.
  const usedBox = useRef<string | null>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  useFocusOnChange(run1 && run2 ? "two runs" : "choice", () => {
    const all = (selector: string) => [
      ...(pageRef.current?.querySelectorAll<HTMLElement>(selector) ?? []),
    ];
    const boxes = all("[role=combobox]");
    const used = boxes.find(
      (box) => box.getAttribute("aria-label") === usedBox.current
    );
    return used ?? boxes[0] ?? all("h1")[0] ?? null;
  });

  return (
    <UsedBox value={usedBox}>
      <div ref={pageRef} className="contents">
        {run1 && run2 ? (
          <TwoRuns
            {...inAddress}
            run1={run1}
            run2={run2}
            projectId={params.get("project")}
          />
        ) : (
          <RequireProject pageName="Compare runs">
            <ChooseRuns {...inAddress} />
          </RequireProject>
        )}
      </div>
    </UsedBox>
  );
}

function TwoRuns({
  projectId,
  automation,
  run1,
  run2,
}: {
  projectId: string | null;
  automation: string | null;
  run1: string;
  run2: string;
}) {
  const { data } = useTestRunComparison(run1, run2);
  if (!data) {
    // Until the runs are read, the address is all that is known.
    return <Page projectId={projectId} choice={{ automation, run1, run2 }} />;
  }
  const { earlier, later, steps } = data;
  return (
    <Page
      projectId={later.project_id}
      choice={{
        automation: steps && automationKey(later),
        run1: earlier.id,
        run2: later.id,
      }}
    />
  );
}

function ChooseRuns({ automation, run1, run2 }: ComparisonChoice) {
  const projectId = useActiveProjectId();
  return projectId === null ? (
    <Page projectId={null} choice={{ automation, run1, run2 }} />
  ) : (
    <RunsOfProject
      projectId={projectId}
      automation={automation}
      run1={run1}
      run2={run2}
    />
  );
}

function RunsOfProject({
  projectId,
  automation,
  run1,
  run2,
}: ComparisonChoice & { projectId: string }) {
  const automations = useAutomations(projectId);
  const chosen = automations.data?.find(
    (one) => automation !== null && automationKey(one) === automation
  );
  const runs = run1 || run2 ? { run1, run2 } : lastTwoRuns(chosen);
  return <Page projectId={projectId} choice={{ automation, ...runs }} />;
}

function Page({
  projectId,
  choice,
}: {
  projectId: string | null;
  choice: ComparisonChoice;
}) {
  const router = useRouter();
  const { automation, run1, run2 } = choice;
  const usedBox = useContext(UsedBox);

  return (
    <div className="h-[calc(100vh-44px)] flex flex-col bg-background overflow-hidden">
      <header className="flex items-center justify-between px-6 py-3 border-b border-border shrink-0">
        <h1 className="text-lg font-semibold text-foreground">Compare runs</h1>
        <Button
          onClick={() => router.push(globalPaths(projectId).runs)}
          variant="outline"
          size="sm"
          data-testid="testing-page-compare-back-btn"
        >
          <ArrowLeft className="w-4 h-4 mr-2" />
          Back to the runs
        </Button>
      </header>

      <main className="flex-1 overflow-y-auto p-6 space-y-6">
        {projectId && (
          <ComparisonSelector
            key={projectId}
            projectId={projectId}
            choice={choice}
            onChoose={(chosen, box) => {
              if (usedBox) usedBox.current = box;
              router.push(comparisonPath({ project: projectId, ...chosen }));
            }}
          />
        )}
        {run1 && run2 ? (
          <TestRunComparison run1Id={run1} run2Id={run2} />
        ) : (
          <p className="p-12 text-center text-muted-foreground">
            {projectId === null ? (
              CHOOSE_PROJECT
            ) : (
              <WhatIsMissing projectId={projectId} automation={automation} />
            )}
          </p>
        )}
      </main>
    </div>
  );
}

/** What to do next, once it is known what there is to choose from. */
function WhatIsMissing({
  projectId,
  automation,
}: {
  projectId: string;
  automation: string | null;
}) {
  const offered = useAutomations(projectId).data?.map(automationKey);
  // The selector says that they are being read, that they could not be, or that
  // there is none.
  if (!offered?.some((key) => key !== null)) return null;
  return automation !== null && offered.includes(automation)
    ? "Two runs are needed for a comparison."
    : "Choose an automation to compare two of its runs.";
}

export default function ComparePage() {
  return (
    <Suspense fallback={null}>
      <ComparePageContent />
    </Suspense>
  );
}
