"use client";

import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  ArrowLeft,
  Monitor,
  Apple,
  ExternalLink,
  CheckCircle2,
  HardDrive,
} from "lucide-react";
import { InstallSteps } from "@/components/runner-download/install-steps";
import { RefusedUpdateHelp } from "@/components/runner-download/refused-update-help";
import { RunnerDownloadPanel } from "@/components/runner-download/runner-download-panel";
import { useRunnerRelease } from "@/components/runner-download/use-runner-release";

export default function DownloadPage() {
  const lookup = useRunnerRelease();

  return (
    <div className="h-[calc(100vh-44px)] flex flex-col bg-background overflow-hidden">
      {/* Header */}
      <header className="flex items-center justify-between gap-4 px-6 py-3 border-b border-border shrink-0">
        <h1 className="text-lg font-semibold">Download Runner</h1>
        <span className="text-sm text-muted-foreground">
          Desktop app for AI-assisted development
        </span>
      </header>

      {/* Main Content */}
      <main className="flex-1 overflow-y-auto p-6">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
          <RunnerDownloadPanel lookup={lookup} page="app" />

          <div className="space-y-6">
            {lookup.release?.available && (
              <Card className="bg-background border-border">
                <CardHeader>
                  <CardTitle className="flex items-center gap-3">
                    <CheckCircle2 className="w-5 h-5 text-green-500" />
                    Installation Instructions
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <InstallSteps />
                </CardContent>
              </Card>
            )}
            <RefusedUpdateHelp
              id="could-not-be-verified"
              ready={!lookup.loading}
            />
          </div>
        </div>

        {/* System Requirements */}
        <Card className="mt-6 bg-background border-border">
          <CardHeader>
            <CardTitle>System Requirements</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              <div>
                <h4 className="font-medium mb-2 flex items-center gap-2">
                  <Monitor className="w-4 h-4 text-primary" />
                  Windows
                </h4>
                <ul className="text-sm text-muted-foreground space-y-1">
                  <li>Windows 10 or 11 (64-bit)</li>
                  <li>4 GB RAM minimum</li>
                  <li>500 MB disk space</li>
                  <li>WebView2 Runtime (included)</li>
                </ul>
              </div>
              <div>
                <h4 className="font-medium mb-2 flex items-center gap-2">
                  <Apple className="w-4 h-4 text-primary" />
                  macOS (build from source)
                </h4>
                <ul className="text-sm text-muted-foreground space-y-1">
                  <li>macOS 11 (Big Sur) or later</li>
                  <li>Intel or Apple Silicon</li>
                  <li>4 GB RAM minimum</li>
                  <li>500 MB disk space</li>
                </ul>
              </div>
              <div>
                <h4 className="font-medium mb-2 flex items-center gap-2">
                  <HardDrive className="w-4 h-4 text-primary" />
                  Linux (build from source)
                </h4>
                <ul className="text-sm text-muted-foreground space-y-1">
                  <li>Ubuntu 20.04+, Debian 10+, Fedora 34+</li>
                  <li>4 GB RAM minimum</li>
                  <li>500 MB disk space</li>
                  <li>WebKitGTK 4.1</li>
                </ul>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Help Section */}
        <div className="mt-8 text-center">
          <p className="text-muted-foreground mb-4">
            Need help setting up the runner?
          </p>
          <div className="flex justify-center gap-4">
            <Link href="/connect-runner">
              <Button variant="outline" className="border-border">
                <ArrowLeft className="w-4 h-4 mr-2" />
                Setup Guide
              </Button>
            </Link>
            <Link
              href="https://github.com/qontinui/qontinui-runner/issues"
              target="_blank"
            >
              <Button variant="outline" className="border-border">
                <ExternalLink className="w-4 h-4 mr-2" />
                Report an Issue
              </Button>
            </Link>
          </div>
        </div>
      </main>
    </div>
  );
}
