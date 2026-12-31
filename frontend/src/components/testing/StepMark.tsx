import {
  CheckCircle2,
  MinusCircle,
  XCircle,
  type LucideIcon,
} from "lucide-react";

import { cn } from "@/lib/utils";
import {
  stepOutcome,
  type RecordedStep,
  type StepOutcome,
} from "@/services/test-run-steps";

interface Mark {
  Icon: LucideIcon;
  colour: string;
  wordClass: string;
}

/** Three different ends share this picture, so their word is on screen. */
const GREY: Mark = {
  Icon: MinusCircle,
  colour: "text-muted-foreground",
  // Small text on a row that gets lighter under the mouse: 4.5:1 there, too.
  wordClass: "text-xs text-text-secondary",
};

const MARKS: Record<StepOutcome, Mark & { word: string }> = {
  succeeded: {
    Icon: CheckCircle2,
    colour: "text-green-500",
    wordClass: "sr-only",
    word: "Succeeded",
  },
  failed: {
    Icon: XCircle,
    colour: "text-red-500",
    wordClass: "sr-only",
    word: "Failed",
  },
  skipped: { ...GREY, word: "skipped" },
  not_found: { ...GREY, word: "found nothing" },
  pending: { ...GREY, word: "pending" },
};

/** How one step of a run ended, for its row in a list of steps. */
export function StepMark({ step }: { step: RecordedStep }) {
  const { Icon, colour, wordClass, word } = MARKS[stepOutcome(step)];

  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <Icon className={cn("w-5 h-5", colour)} />
      <span className={wordClass}>{word}</span>
    </span>
  );
}
