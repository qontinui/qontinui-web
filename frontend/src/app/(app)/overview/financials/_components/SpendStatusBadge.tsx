"use client";

/** A spend state shown as an icon AND words — never colour alone. */

import {
  AlertTriangle,
  CheckCircle2,
  CircleDashed,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { StatusTone } from "../../_lib/spend";

const TONE: Record<StatusTone, { icon: LucideIcon; className: string }> = {
  good: { icon: CheckCircle2, className: "text-success" },
  warning: { icon: AlertTriangle, className: "text-warning" },
  critical: { icon: XCircle, className: "text-error" },
  neutral: { icon: CircleDashed, className: "text-muted-foreground" },
};

export function SpendStatusBadge({
  label,
  tone,
  uiBridgeId,
}: {
  label: string;
  tone: StatusTone;
  uiBridgeId?: string;
}) {
  const { icon: Icon, className } = TONE[tone];
  return (
    <Badge variant="outline" data-ui-bridge-id={uiBridgeId} data-tone={tone}>
      <Icon className={cn("shrink-0", className)} aria-hidden />
      {label}
    </Badge>
  );
}
