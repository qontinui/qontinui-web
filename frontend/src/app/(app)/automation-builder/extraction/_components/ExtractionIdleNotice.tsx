import { AlertCircle } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";

interface ExtractionIdleNoticeProps {
  /** Why the history list could not be loaded, or null. */
  historyError: Error | null;
  /** Nothing has run and nothing is listed. */
  isIdle: boolean;
  iconColor: string;
}

/** A list that failed to load is not an empty one, so the error comes first. */
export function ExtractionIdleNotice({
  historyError,
  isIdle,
  iconColor,
}: ExtractionIdleNoticeProps) {
  if (historyError) {
    return (
      <Alert variant="destructive">
        <AlertCircle className="h-4 w-4" />
        <AlertDescription>
          Could not load the extraction history: {historyError.message}
        </AlertDescription>
      </Alert>
    );
  }
  if (!isIdle) return null;
  return (
    <Alert className="bg-surface-raised/60 border-border-subtle backdrop-blur-sm">
      <AlertCircle className="h-4 w-4" style={{ color: iconColor }} />
      <AlertDescription className="text-text-secondary font-mono">
        No extraction results yet. Configure your extraction settings and click
        &quot;Start Extraction&quot; to begin.
      </AlertDescription>
    </Alert>
  );
}
