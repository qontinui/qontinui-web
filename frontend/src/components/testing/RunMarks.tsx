import Link from "next/link";
import { Ban, Check, X, type LucideIcon } from "lucide-react";

import { cn } from "@/lib/utils";
import type { EndedRun } from "@/services/automation-overview";

import {
  formatRunTime,
  RUN_STATUS_WORDS,
  runVerdict,
  type RunVerdict,
} from "./utils";

/** A form for each way to end, so that nobody has to tell colours apart. */
const FORMS: Partial<
  Record<RunVerdict["kind"], { icon: LucideIcon; className: string }>
> = {
  done: {
    icon: Check,
    className: "rounded-full border-green-500/40 text-green-300",
  },
  not_done: {
    icon: X,
    className: "rounded-sm border-red-500/50 bg-red-500/20 text-red-300",
  },
  cancelled: {
    icon: Ban,
    className: "rounded-sm border-dashed border-text-muted text-foreground",
  },
};

function describe(run: EndedRun): string {
  const failed =
    run.status === "completed" && run.failed_steps > 0
      ? `, ${run.failed_steps} ${run.failed_steps === 1 ? "step" : "steps"} failed`
      : "";
  return `${RUN_STATUS_WORDS[run.status]}${failed}, ${formatRunTime(run.started_at)}`;
}

interface RunMarksProps {
  /** Runs that count and have ended, newest first, as the API sends them. */
  runs: EndedRun[];
  runHref: (runId: string) => string;
}

/** One mark for each of an automation's last runs, and how many did their job. */
export function RunMarks({ runs, runHref }: RunMarksProps) {
  const judged = runs.map((run) => ({ run, kind: runVerdict(run).kind }));
  const count = (kind: RunVerdict["kind"]) =>
    judged.filter((one) => one.kind === kind).length;
  const cancelled = count("cancelled");

  return (
    <div className="flex items-center gap-3 text-sm">
      <ol
        aria-label={`The last ${runs.length} runs, oldest first`}
        className="flex gap-0.5"
      >
        {judged.reverse().map(({ run, kind }) => {
          const { icon: Icon, className } = FORMS[kind] ?? FORMS.not_done!;
          const text = describe(run);
          return (
            <li key={run.id}>
              <Link
                href={runHref(run.id)}
                aria-label={text}
                title={text}
                className={cn(
                  "flex size-6 items-center justify-center border hover:bg-surface-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  className
                )}
              >
                <Icon aria-hidden className="size-3.5" />
              </Link>
            </li>
          );
        })}
      </ol>
      <span className="whitespace-nowrap">
        {`${count("done")} of ${runs.length}`}
        {cancelled > 0 && `, ${cancelled} cancelled`}
      </span>
    </div>
  );
}
