import type {
  DeficiencySeverity,
  DeficiencyStatus,
} from "@/services/testing-service";

export const DEFICIENCY_SEVERITY_WORDS: Record<DeficiencySeverity, string> = {
  critical: "Critical",
  high: "High",
  medium: "Medium",
  low: "Low",
  info: "Info",
};

export const DEFICIENCY_STATUS_WORDS: Record<DeficiencyStatus, string> = {
  open: "Open",
  in_progress: "In progress",
  resolved: "Resolved",
  wont_fix: "Won't fix",
};
