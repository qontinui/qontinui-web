"use client";

import { CheckCircle2 } from "lucide-react";
import Link from "next/link";

import { InstallSteps } from "@/components/runner-download/install-steps";
import { RefusedUpdateHelp } from "@/components/runner-download/refused-update-help";
import { RunnerDownloadPanel } from "@/components/runner-download/runner-download-panel";
import { useRunnerRelease } from "@/components/runner-download/use-runner-release";

export default function DownloadPage() {
  const lookup = useRunnerRelease();

  return (
    <div className="min-h-screen bg-gradient-to-b from-muted to-background">
      <section className="container mx-auto px-4 py-8">
        <div className="max-w-4xl mx-auto space-y-6">
          <div>
            <h1 className="text-3xl font-bold text-foreground sm:text-4xl">
              Download Qontinui Runner
            </h1>
            <p className="mt-2 text-muted-foreground">
              The desktop app that runs your AI agents on your own computer.
            </p>
          </div>
          <RunnerDownloadPanel lookup={lookup} page="public" />
          <RefusedUpdateHelp
            id="could-not-be-verified"
            ready={!lookup.loading}
          />
        </div>
      </section>

      {/* Installation Instructions */}
      {lookup.release?.available && (
        <section className="container mx-auto px-4 py-12">
          <div className="max-w-4xl mx-auto">
            <h2 className="text-2xl font-bold mb-6 text-foreground">
              Installation Instructions
            </h2>
            <InstallSteps />
            <Link
              href="/docs/runner/installation"
              className="mt-6 inline-block text-primary hover:text-primary/80 font-semibold underline"
            >
              Detailed installation guide
            </Link>
          </div>
        </section>
      )}

      {/* System Requirements */}
      <section className="bg-muted py-16">
        <div className="container mx-auto px-4">
          <div className="max-w-4xl mx-auto">
            <h2 className="text-2xl font-bold mb-8 text-foreground">
              System Requirements
            </h2>
            <div className="grid md:grid-cols-3 gap-6">
              <RequirementCard
                platform="Windows"
                requirements={[
                  "Windows 10 or later",
                  "64-bit processor",
                  "4 GB RAM (8 GB recommended)",
                  "200 MB disk space",
                ]}
              />
              <RequirementCard
                platform="macOS (build from source)"
                requirements={[
                  "macOS 11 (Big Sur) or later",
                  "Apple Silicon or Intel",
                  "4 GB RAM (8 GB recommended)",
                  "200 MB disk space",
                ]}
              />
              <RequirementCard
                platform="Linux (build from source)"
                requirements={[
                  "Modern Linux distribution",
                  "64-bit processor",
                  "4 GB RAM (8 GB recommended)",
                  "200 MB disk space",
                  "X11 or Wayland display server",
                ]}
              />
            </div>
          </div>
        </div>
      </section>

      {/* Support */}
      <section className="container mx-auto px-4 py-16">
        <div className="max-w-4xl mx-auto text-center">
          <h2 className="text-2xl font-bold mb-4 text-foreground">
            Need Help?
          </h2>
          <p className="text-muted-foreground mb-6">
            Check out our documentation or report issues on GitHub
          </p>
          <div className="flex gap-4 justify-center flex-wrap">
            <Link
              href="/docs/runner"
              className="bg-primary hover:bg-primary/90 text-primary-foreground px-6 py-2 rounded-lg font-semibold transition-colors"
            >
              Documentation
            </Link>
            <a
              href="https://github.com/qontinui/qontinui-runner/issues"
              className="bg-muted hover:bg-muted/80 text-foreground px-6 py-2 rounded-lg font-semibold transition-colors"
              target="_blank"
              rel="noopener noreferrer"
            >
              Report an Issue
            </a>
            <Link
              href="/docs/getting-started"
              className="bg-muted hover:bg-muted/80 text-foreground px-6 py-2 rounded-lg font-semibold transition-colors"
            >
              Getting Started
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}

function RequirementCard({
  platform,
  requirements,
}: {
  platform: string;
  requirements: string[];
}) {
  return (
    <div className="bg-card p-6 rounded-lg border border-border">
      <h3 className="font-semibold mb-4 text-foreground">{platform}</h3>
      <ul className="space-y-2">
        {requirements.map((req, idx) => (
          <li key={idx} className="flex gap-2 text-sm text-muted-foreground">
            <CheckCircle2 className="w-4 h-4 text-brand-success flex-shrink-0 mt-0.5" />
            <span>{req}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
