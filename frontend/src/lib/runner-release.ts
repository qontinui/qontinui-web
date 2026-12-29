import type { components } from "@/lib/api-client/generated-types";

export type RunnerRelease = components["schemas"]["LatestRunnerRelease"];
export type RunnerReleaseAsset = components["schemas"]["RunnerReleaseAsset"];
export type PreviousRunnerRelease =
  components["schemas"]["PreviousRunnerRelease"];
export type RunnerPlatform = RunnerReleaseAsset["platform"];

export const LATEST_RUNNER_RELEASE = "/api/v1/releases/runner/latest";

/**
 * The updater signing key, as `minisign -P` takes it: the second line of the
 * first entry in the backend's `TRUSTED_PUBKEYS`, decoded. A constant and not a
 * field of the API answer, so that a visitor can compare the page with the key
 * in the runner's own source. `runner-release.test.ts` holds the two together.
 */
export const RUNNER_PUBLIC_KEY =
  "RWQpho5QqbIwwS3L7yvCXa9M+D/Ezzmz74nCz+hnfrAnK+SfIFhfKKgW";

type Reason = NonNullable<RunnerRelease["reason"]>;

const SENTENCES: Record<Reason, string> = {
  verification_pending:
    "The current release has not finished being checked yet. Please try again in a few minutes.",
  github_unreachable:
    "GitHub, which hosts the installer, could not be reached. Please try again in a few minutes.",
  no_verified_release:
    "No published release has passed our signature check, so there is no installer to offer.",
  verified_release_withdrawn:
    "The newest verified release was withdrawn, so there is no current installer to offer until the next one.",
  no_version_bound_release:
    "No published release can be offered as an update yet.",
  high_water_unavailable:
    "Our record of the newest verified release could not be read, so no installer is offered. Please try again in a few minutes.",
  verification_store_unavailable:
    "Our record of checked releases could not be read. Please try again in a few minutes.",
  no_trusted_key:
    "Our server cannot check release signatures right now, so no installer is offered.",
  asset_changed:
    "The installer changed after we checked it, so it is not offered.",
  asset_recheck_failed:
    "GitHub did not confirm that the installer is unchanged, so nothing was downloaded. Please try again in a few minutes.",
};

/**
 * Why no installer is offered, as a sentence for the visitor. Without a known
 * reason (the request failed, or a newer backend sent one we do not know) it
 * says only that the lookup failed.
 */
export function runnerUnavailableSentence(reason?: string | null): string {
  return reason && Object.hasOwn(SENTENCES, reason)
    ? SENTENCES[reason as Reason]
    : "We could not look up the current release. Please try again in a few minutes.";
}
