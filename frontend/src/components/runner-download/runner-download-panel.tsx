"use client";

import type { ReactNode } from "react";
import {
  AlertCircle,
  Download,
  Loader2,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  RUNNER_PUBLIC_KEY,
  runnerUnavailableSentence,
  type PreviousRunnerRelease,
  type RunnerPlatform,
  type RunnerRelease,
  type RunnerReleaseAsset,
} from "@/lib/runner-release";

import { Copyable } from "./copyable";
import type { RunnerReleaseLookup } from "./use-runner-release";
import { useRefusedReason, useVisitor } from "./visitor";

const PLATFORM_NAMES: Record<RunnerPlatform, string> = {
  windows: "Windows",
  macos: "macOS",
  linux: "Linux",
};

/** The README's build steps. Its "Installation" section offers old installers. */
const BUILD_STEPS: Record<RunnerPlatform, string> = {
  windows: "https://github.com/qontinui/qontinui-runner#prerequisites",
  macos: "https://github.com/qontinui/qontinui-runner#macos",
  linux: "https://github.com/qontinui/qontinui-runner#linux",
};

/** Everything about getting the installer, for both download pages. */
export function RunnerDownloadPanel({
  lookup,
  page,
}: {
  lookup: RunnerReleaseLookup;
  /** Which page this is, so that a refused download comes back to it. */
  page: "public" | "app";
}) {
  const { release, loading, retry } = lookup;
  const { platform, phone, narrowWindow } = useVisitor();
  const [refused, clearRefused] = useRefusedReason();
  const lookAgain = () => {
    clearRefused();
    retry();
  };
  const asset = release?.available
    ? (release.assets?.find((a) => a.platform === platform) ??
      release.assets?.[0])
    : undefined;

  if (loading) {
    return (
      <Panel>
        <p className="flex items-center gap-2 text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          Looking up the latest version…
        </p>
      </Panel>
    );
  }
  if (!release || !asset) {
    return (
      <Unavailable
        reason={release?.reason}
        checkedAt={release?.checked_at}
        previous={release?.previous ?? []}
        retry={lookAgain}
      />
    );
  }
  if (refused === "asset_changed") {
    // The answer above is older than this refusal: the file it names is gone.
    return (
      <Unavailable
        reason={refused}
        checkedAt={release.checked_at}
        previous={release.previous ?? []}
        retry={lookAgain}
      />
    );
  }

  return (
    <Panel>
      {refused && (
        <Alert>
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>
            <p>
              <strong>Your download did not start.</strong>{" "}
              {runnerUnavailableSentence(refused)}
            </p>
          </AlertDescription>
        </Alert>
      )}
      <VersionLine release={release} asset={asset} />
      {phone ? (
        <OnAPhone
          platforms={release.platforms ?? []}
          narrowWindow={narrowWindow}
        />
      ) : (
        <>
          <DownloadButton
            asset={asset}
            visitor={platform}
            page={page}
            onStart={clearRefused}
          />
          <Verification release={release} asset={asset} visitor={platform} />
          <PreviousReleases releases={release.previous ?? []} />
        </>
      )}
    </Panel>
  );
}

function Panel({ children }: { children: ReactNode }) {
  return (
    <section
      id="installer"
      aria-label="Installer"
      className="space-y-5 rounded-xl border border-border bg-card p-6"
    >
      {children}
    </section>
  );
}

function Unavailable({
  reason,
  checkedAt,
  previous,
  retry,
}: {
  reason: string | null | undefined;
  checkedAt: string | null | undefined;
  previous: PreviousRunnerRelease[];
  retry: () => void;
}) {
  const withdrawn = reason === "verified_release_withdrawn";
  return (
    <Panel>
      <h2 className="text-lg font-semibold text-foreground">
        No installer to download right now
      </h2>
      <div className="space-y-2 text-muted-foreground">
        <p>{runnerUnavailableSentence(reason)}</p>
        <p>
          {withdrawn
            ? "Runners you've already installed keep working, but one of them may be the withdrawn version."
            : "Runners you've already installed are unaffected and keep working."}
          {withdrawn &&
            previous.length > 0 &&
            " You can go back to an earlier verified release below."}
        </p>
        {checkedAt && (
          <p className="text-sm">
            Last checked {formatTime(checkedAt)}. We look for a new release
            every few minutes.
          </p>
        )}
      </div>
      <Button
        type="button"
        variant={withdrawn ? "outline" : "default"}
        onClick={retry}
      >
        <RefreshCw className="h-4 w-4" />
        Check again
      </Button>
      <PreviousReleases releases={previous} open />
    </Panel>
  );
}

function VersionLine({
  release,
  asset,
}: {
  release: RunnerRelease;
  asset: RunnerReleaseAsset;
}) {
  const facts = [
    release.published_at && `Released ${formatDate(release.published_at)}`,
    `${Math.round(asset.size / 1024 ** 2)} MB`,
    release.checked_at && `Last checked ${formatTime(release.checked_at)}`,
  ].filter(Boolean);
  return (
    <div>
      <h2 className="text-xl font-semibold text-foreground">
        Latest version: {release.version}
      </h2>
      <p className="text-sm text-muted-foreground">
        {facts.join(" · ")}
        {release.html_url && (
          <>
            {" · "}
            <a
              href={release.html_url}
              target="_blank"
              rel="noopener noreferrer"
              className="text-primary underline"
            >
              Release notes
            </a>
          </>
        )}
      </p>
    </div>
  );
}

function DownloadButton({
  asset,
  visitor,
  page,
  onStart,
}: {
  asset: RunnerReleaseAsset;
  visitor: RunnerPlatform | null;
  page: "public" | "app";
  onStart: () => void;
}) {
  const target = PLATFORM_NAMES[asset.platform];
  const elsewhere = visitor !== null && visitor !== asset.platform;
  return (
    <div className="space-y-3">
      {elsewhere && (
        <p className="text-foreground">
          <strong>{target} only today.</strong> There is no{" "}
          {PLATFORM_NAMES[visitor]} installer yet. You can{" "}
          <a
            href={BUILD_STEPS[visitor]}
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary underline"
          >
            build the runner from source
          </a>
          .
        </p>
      )}
      <Button asChild size="lg" variant={elsewhere ? "secondary" : "default"}>
        {/* A plain link: a refused download loads this page again, with the
            reason. */}
        <a href={`${asset.url}&page=${page}`} onClick={onStart}>
          <Download className="h-5 w-5" />
          {elsewhere
            ? `Download for a ${target} computer`
            : `Download for ${target}`}
        </a>
      </Button>
    </div>
  );
}

function OnAPhone({
  platforms,
  narrowWindow,
}: {
  platforms: RunnerPlatform[];
  narrowWindow: boolean;
}) {
  const names = platforms.map((p) => PLATFORM_NAMES[p]).join(", ");
  return (
    <div className="space-y-3">
      <p className="text-foreground">
        The runner is a desktop app. <strong>{names} only today.</strong>{" "}
        {narrowWindow
          ? "To download it, make this window wider or zoom out, or open this page on that computer:"
          : "Open this page on that computer to download it:"}
      </p>
      <Copyable
        label="link"
        value={`${window.location.origin}/runner/download`}
      />
    </div>
  );
}

function Verification({
  release,
  asset,
  visitor,
}: {
  release: RunnerRelease;
  asset: RunnerReleaseAsset;
  visitor: RunnerPlatform | null;
}) {
  const inPowerShell = visitor === null || visitor === "windows";
  return (
    <div className="space-y-3 text-sm text-muted-foreground">
      <p className="flex items-start gap-2 text-foreground">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-brand-success" />
        <span>
          This is the installer Qontinui&apos;s release process signed, version{" "}
          {release.version}. We checked it against Qontinui&apos;s own signing
          key.
        </span>
      </p>
      {asset.platform === "windows" && (
        <p>
          {release.authenticode
            ? "Windows shows SignPath Foundation as the publisher. This is expected: it signs Qontinui's installers. Windows may still warn you while that certificate is new."
            : "Windows will say “Unknown publisher”. This is expected, because the file has no Windows publisher certificate yet. Compare the file with the SHA-256 below before you run it."}
        </p>
      )}
      <div className="space-y-1">
        <p>SHA-256 of the file:</p>
        <Copyable label="SHA-256" value={asset.sha256} />
        <p className="pt-2">
          To compute it from your download, run this in its folder
          {inPowerShell &&
            ", in PowerShell. Capital letters make no difference"}
          :
        </p>
        <Copyable
          label="check command"
          value={hashCommand(asset.name, visitor)}
        />
      </div>
      <SignatureRecipe asset={asset} visitor={visitor} />
    </div>
  );
}

function SignatureRecipe({
  asset,
  visitor,
}: {
  asset: RunnerReleaseAsset;
  visitor: RunnerPlatform | null;
}) {
  const { name } = asset;
  const decode =
    visitor === null || visitor === "windows"
      ? `certutil -decode "${name}.sig" "${name}.minisig"`
      : `base64 -d < "${name}.sig" > "${name}.minisig"`;
  return (
    <details>
      <summary className="cursor-pointer text-foreground">
        Check the signature yourself
      </summary>
      <div className="mt-3 space-y-3">
        <p>
          The hash above comes from this page. The signature does not depend on
          it: only the holder of our signing key can make one. You need{" "}
          <a
            href="https://jedisct1.github.io/minisign/"
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary underline"
          >
            minisign
          </a>
          .
        </p>
        <p>Our public key:</p>
        <Copyable label="public key" value={RUNNER_PUBLIC_KEY} />
        <p>
          1. Save the{" "}
          <a href={asset.signature_url} className="text-primary underline">
            signature file
          </a>{" "}
          next to the installer.
        </p>
        <p>2. Decode it. The file holds the signature as base64:</p>
        <Copyable label="decode command" value={decode} />
        <p>3. Check the installer against it:</p>
        <Copyable
          label="minisign command"
          value={`minisign -Vm "${name}" -x "${name}.minisig" -P ${RUNNER_PUBLIC_KEY}`}
        />
        <p>
          It must say that the signature and comment signature are verified, and
          the trusted comment must name this version.
        </p>
      </div>
    </details>
  );
}

function PreviousReleases({
  releases,
  open,
}: {
  releases: PreviousRunnerRelease[];
  /** Shown without a click: they are all there is to download. */
  open?: boolean;
}) {
  if (releases.length === 0) return null;
  return (
    <details open={open} className="border-t border-border pt-4 text-sm">
      <summary className="cursor-pointer text-foreground">
        Previous verified releases
      </summary>
      <p className="mt-3 text-muted-foreground">
        To go back to one, download its file from its release page and compare
        the SHA-256 before you run it.
      </p>
      <ul className="mt-3 space-y-4">
        {releases.map((previous) => (
          <li key={previous.version} className="space-y-1">
            <p className="text-muted-foreground">
              <span className="font-medium text-foreground">
                {previous.version}
              </span>
              {previous.published_at &&
                ` · Released ${formatDate(previous.published_at)}`}
              {" · "}
              <a
                href={previous.notes_url}
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary underline"
              >
                Notes and files for {previous.version}
              </a>
            </p>
            <p className="break-all text-muted-foreground">
              {previous.asset_name}
            </p>
            <Copyable
              label={`SHA-256 of ${previous.version}`}
              value={previous.sha256}
            />
          </li>
        ))}
      </ul>
    </details>
  );
}

function hashCommand(file: string, visitor: RunnerPlatform | null): string {
  switch (visitor) {
    case "macos":
      return `shasum -a 256 "${file}"`;
    case "linux":
      return `sha256sum "${file}"`;
    default:
      return `Get-FileHash -Algorithm SHA256 "${file}"`;
  }
}

function formatDate(when: string): string {
  return new Date(when).toLocaleDateString(undefined, { dateStyle: "long" });
}

function formatTime(when: string): string {
  return new Date(when).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}
