"use client";

import { Upload, AlertTriangle, CheckCircle2, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { ScanIssueList } from "@/components/marketplace/ScanStatus";
import { BackendErrorMessage } from "@/components/console/BackendErrorMessage";
import { BackendError } from "@/lib/errors/backend-error-message";
import { PublishVersionError } from "@/services/code-package-service";
import type { PreCheckResult } from "../_hooks/usePublishPreCheck";
import type { PublishFieldErrors } from "../types";

/**
 * What the author does after a refusal whose generic next step names a request
 * field. The form has no version field: it picks the number itself.
 */
function publishNextStep(error: unknown): string | undefined {
  if (!(error instanceof BackendError) || error.reading.kind !== "refusal") {
    return undefined;
  }
  switch (error.reading.refusal.discriminator) {
    case "package_version_exists":
      return "That version number is already published. You do not need to change anything: select Publish Package again, and the new version number is chosen for you.";
    case "package_security_scan_failed":
      return "The security scan refused this code. Correct the code and select Publish Package again. The new version number is chosen for you.";
    default:
      return undefined;
  }
}

interface PublishSidebarProps {
  code: string;
  preCheckResult: PreCheckResult;
  fieldErrors: PublishFieldErrors;
  /** What the last publish failed with, or `null`. */
  publishError: unknown;
  isPublishing: boolean;
  onPreCheck: () => void;
  onPublish: () => void;
}

export function PublishSidebar({
  code,
  preCheckResult,
  fieldErrors,
  publishError,
  isPublishing,
  onPreCheck,
  onPublish,
}: PublishSidebarProps) {
  const unmet = Object.values(fieldErrors);

  return (
    <div className="space-y-6">
      <Card className="bg-muted/50 border-border">
        <CardHeader>
          <CardTitle className="text-base">Pre-check</CardTitle>
          <CardDescription>
            A quick local check for <code>eval(</code> and <code>exec(</code>.
            The security scan runs on the server when a version is published.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <Button
            variant="outline"
            className="w-full"
            onClick={onPreCheck}
            disabled={!code}
          >
            <Search className="w-4 h-4 mr-2" />
            Run pre-check
          </Button>

          {preCheckResult === "clean" && (
            <Alert
              variant="default"
              data-ui-bridge-id="marketplace.publish-pre-check"
              data-pre-check={preCheckResult}
            >
              <AlertDescription className="flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 flex-shrink-0 mt-0.5 text-muted-foreground" />
                <div className="text-sm">
                  Pre-check: no <code>eval(</code>/<code>exec(</code> found —
                  the security scan runs when a version is published
                </div>
              </AlertDescription>
            </Alert>
          )}
          {preCheckResult === "flagged" && (
            <Alert
              variant="destructive"
              data-ui-bridge-id="marketplace.publish-pre-check"
              data-pre-check={preCheckResult}
            >
              <AlertDescription className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                <div>
                  <div className="font-medium">
                    Pre-check: <code>eval(</code> or <code>exec(</code> found
                  </div>
                  <div className="text-xs">
                    Remove it before publishing — the security scan flags
                    dynamic code execution
                  </div>
                </div>
              </AlertDescription>
            </Alert>
          )}
        </CardContent>
      </Card>

      <Card className="bg-muted/50 border-border">
        <CardHeader>
          <CardTitle className="text-base">Publishing Guidelines</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm text-muted-foreground">
          <ul className="space-y-2 list-disc list-inside">
            <li>Provide clear, descriptive names</li>
            <li>Write comprehensive documentation</li>
            <li>Include usage examples</li>
            <li>Test your code thoroughly</li>
            <li>Follow security best practices</li>
            <li>Respect intellectual property</li>
          </ul>
        </CardContent>
      </Card>

      <Button
        size="lg"
        className="w-full bg-primary"
        onClick={onPublish}
        aria-describedby={unmet.length > 0 ? "publish-unmet" : undefined}
        disabled={
          unmet.length > 0 || isPublishing || preCheckResult === "flagged"
        }
      >
        {isPublishing ? (
          <>
            <div className="w-4 h-4 mr-2 border-2 border-white border-t-transparent rounded-full animate-spin" />
            Publishing...
          </>
        ) : (
          <>
            <Upload className="w-4 h-4 mr-2" />
            Publish Package
          </>
        )}
      </Button>

      {unmet.length > 0 && (
        <div id="publish-unmet" className="text-xs text-muted-foreground">
          <p>Before you can publish:</p>
          <ul className="list-disc list-inside">
            {unmet.map((rule) => (
              <li key={rule}>{rule}</li>
            ))}
          </ul>
        </div>
      )}

      {publishError !== null && (
        <Alert
          variant="destructive"
          data-ui-bridge-id="marketplace.publish-error"
        >
          <AlertDescription className="space-y-2">
            <BackendErrorMessage
              error={publishError}
              nextStep={publishNextStep(publishError)}
            />
            {publishError instanceof PublishVersionError &&
              publishError.issues.length > 0 && (
                <ScanIssueList issues={publishError.issues} />
              )}
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
}
