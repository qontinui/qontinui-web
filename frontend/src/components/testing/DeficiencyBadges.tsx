import { Badge } from "@/components/ui/badge";
import type {
  Deficiency,
  DeficiencySeverity,
  DeficiencyStatus,
} from "@/services/testing-service";

import {
  DEFICIENCY_SEVERITY_WORDS,
  DEFICIENCY_STATUS_WORDS,
} from "./deficiency-words";

const PLAIN = "bg-surface-raised/20 text-text-muted border-border-default/30";
const SEVERITY_COLORS: Record<DeficiencySeverity, string> = {
  critical: "bg-red-500/20 text-red-400 border-red-500/30",
  high: "bg-orange-500/20 text-orange-400 border-orange-500/30",
  medium: "bg-yellow-500/20 text-yellow-400 border-yellow-500/30",
  low: "bg-blue-500/20 text-blue-400 border-blue-500/30",
  info: PLAIN,
};
const STATUS_COLORS: Record<DeficiencyStatus, string> = {
  open: "bg-red-500/20 text-red-400 border-red-500/30",
  in_progress: "bg-blue-500/20 text-blue-400 border-blue-500/30",
  resolved: "bg-green-500/20 text-green-400 border-green-500/30",
  wont_fix: PLAIN,
};

/** How bad a deficiency is, and what has become of it. */
export function DeficiencyBadges({
  deficiency: { severity, status },
}: {
  deficiency: Pick<Deficiency, "severity" | "status">;
}) {
  return (
    <div className="flex shrink-0 items-center gap-2">
      <Badge className={SEVERITY_COLORS[severity]}>
        {DEFICIENCY_SEVERITY_WORDS[severity]}
      </Badge>
      <Badge className={STATUS_COLORS[status]}>
        {DEFICIENCY_STATUS_WORDS[status]}
      </Badge>
    </div>
  );
}
