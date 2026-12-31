"use client";

import { useRef, useState } from "react";
import { format } from "date-fns";
import { AlertTriangle, ChevronDown, ChevronUp } from "lucide-react";
import { toast } from "sonner";

import { LoadFailureWithRetry } from "@/components/overview/LoadFailureWithRetry";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useDeficiency, useUpdateDeficiency } from "@/hooks/useTesting";
import { cn } from "@/lib/utils";
import type {
  Deficiency,
  DeficiencySeverity,
  DeficiencyStatus,
} from "@/services/testing-service";

import { DEFICIENCY_STATUS_WORDS } from "./deficiency-words";
import { DeficiencyBadges } from "./DeficiencyBadges";

const ICON_COLORS: Record<DeficiencySeverity, string> = {
  critical: "text-red-400",
  high: "text-red-400",
  medium: "text-yellow-400",
  low: "text-blue-400",
  info: "text-blue-400",
};

interface DeficiencyCardProps {
  deficiency: Deficiency;
  /** Called when the API has taken another status. */
  onStatusChanged?: (status: DeficiencyStatus) => void;
}

export function DeficiencyCard({
  deficiency,
  onStatusChanged,
}: DeficiencyCardProps) {
  const [isOpen, setIsOpen] = useState(false);
  const { severity, title } = deficiency;
  const Chevron = isOpen ? ChevronUp : ChevronDown;

  return (
    <Collapsible open={isOpen} onOpenChange={setIsOpen}>
      <div className="rounded-lg bg-surface-canvas/50 border border-border-subtle/30 hover:border-border-default/50 transition-colors">
        <div
          className="flex items-start gap-4 p-4 cursor-pointer"
          // For the mouse. The keyboard has the title.
          onClick={(event) => {
            if (!(event.target as Element).closest("button"))
              setIsOpen(!isOpen);
          }}
        >
          <AlertTriangle
            className={cn("mt-1 w-5 h-5 shrink-0", ICON_COLORS[severity])}
          />
          <div className="flex-1 min-w-0">
            <div className="flex items-start justify-between gap-4 mb-2">
              <h3 className="min-w-0 font-medium text-lg">
                <CollapsibleTrigger className="rounded-sm break-words text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  {title}
                </CollapsibleTrigger>
              </h3>
              <div className="flex items-center gap-2 shrink-0">
                <DeficiencyBadges deficiency={deficiency} />
                <Chevron className="w-4 h-4 text-text-muted" />
              </div>
            </div>
            <p className="text-sm text-text-muted mb-2">
              {deficiency.description}
            </p>
            <div className="flex items-center gap-4 text-xs text-text-muted">
              {deficiency.state_name && (
                <span>State: {deficiency.state_name}</span>
              )}
              <span>
                Created:{" "}
                {format(new Date(deficiency.created_at), "MMM dd, yyyy")}
              </span>
            </div>
          </div>
        </div>

        <CollapsibleContent>
          <div className="border-t border-border-subtle/30 p-4 space-y-4">
            <StatusChoice
              deficiency={deficiency}
              onStatusChanged={onStatusChanged}
            />
            <StepsToReproduce id={deficiency.id} />
            <div className="border-t border-border-subtle/30 pt-2 text-right text-xs text-text-muted">
              ID: {deficiency.id}
            </div>
          </div>
        </CollapsibleContent>
      </div>
    </Collapsible>
  );
}

function StatusChoice({ deficiency, onStatusChanged }: DeficiencyCardProps) {
  const updateDeficiency = useUpdateDeficiency();

  const handleStatusChange = async (newStatus: DeficiencyStatus) => {
    try {
      await updateDeficiency.mutateAsync({
        id: deficiency.id,
        data: { status: newStatus },
      });
      toast.success("Deficiency status updated");
      onStatusChanged?.(newStatus);
    } catch (error) {
      toast.error("Couldn't update the status.");
      console.error("Update failed:", error);
    }
  };

  return (
    <div className="flex items-center gap-4">
      <p className="text-sm text-text-muted">Update Status:</p>
      <Select
        value={deficiency.status}
        onValueChange={(value) => handleStatusChange(value as DeficiencyStatus)}
      >
        <SelectTrigger
          aria-label={`Status of ${deficiency.title}`}
          className="w-[180px] bg-surface-raised border-border-default"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {Object.entries(DEFICIENCY_STATUS_WORDS).map(([value, word]) => (
            <SelectItem key={value} value={value}>
              {word}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

/** Read when the card opens: a list of deficiencies leaves them out. */
function StepsToReproduce({ id }: { id: string }) {
  const read = useDeficiency(id);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const steps = read.data?.reproduction_steps;

  return (
    <div className="space-y-2">
      <h4 ref={headingRef} className="text-sm font-medium text-text-muted">
        Steps to reproduce
      </h4>
      <LoadFailureWithRetry
        what="the steps to reproduce"
        read={read}
        focusAfterwards={headingRef}
      />
      {read.isLoading && (
        <p role="status" className="text-sm text-text-muted">
          Loading…
        </p>
      )}
      {steps?.length === 0 && (
        <p className="text-sm">No steps to reproduce were recorded.</p>
      )}
      {steps && steps.length > 0 && (
        <ol className="list-decimal list-inside space-y-1 text-sm">
          {steps.map((step, index) => (
            <li key={index}>{step}</li>
          ))}
        </ol>
      )}
    </div>
  );
}
