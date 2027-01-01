/** Both download pages, in every state a visitor can meet them in. */
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RUNNER_PUBLIC_KEY, type RunnerRelease } from "@/lib/runner-release";
import { installMatchMedia, type MatchMediaStub } from "@/test/match-media";
import { RUNNER_RELEASE_STUB } from "../../tests/e2e/helpers/runner-release-stub";

import AppDownloadPage from "./(app)/download/page";
import MarketingDownloadPage from "./(marketing)/runner/download/page";

const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1";
const LINUX = "Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile";
const ANDROID = "Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/140.0 Mobile";

const FILE = "Qontinui.Runner_1.0.14_x64-setup.exe";
const SHA256 = RUNNER_RELEASE_STUB.sha256!;
const SIGNED = /installer Qontinui's release process signed, version 1\.0\.14/;

const previous = {
  version: "1.0.12",
  published_at: "2026-05-01T00:00:00Z",
  sha256: "ab".repeat(32),
  asset_name: "Qontinui.Runner_1.0.12_x64-setup.exe",
  notes_url: "https://github.com/qontinui/qontinui-runner/releases/tag/v1.0.12",
};

let viewport: MatchMediaStub;

function visit({
  Page,
  userAgent = WINDOWS,
  width = 1280,
  release = {},
  address = "/",
}: {
  Page: () => React.JSX.Element;
  userAgent?: string;
  width?: number;
  release?: Partial<RunnerRelease>;
  address?: string;
}) {
  vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(userAgent);
  viewport.setWidth(width);
  window.history.replaceState(null, "", address);
  const answer = vi.fn(async () =>
    Response.json({ ...RUNNER_RELEASE_STUB, ...release })
  );
  vi.stubGlobal("fetch", answer);
  render(<Page />);
  return answer;
}

const downloadLink = () =>
  screen.findByRole("link", { name: /^download for/i });

beforeEach(() => {
  viewport = installMatchMedia(1280);
});

afterEach(() => {
  cleanup();
  viewport.restore();
  window.history.replaceState(null, "", "/");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe.each([
  ["/download", AppDownloadPage, "app"],
  ["/runner/download", MarketingDownloadPage, "public"],
])("%s", (_route, Page, page) => {
  it("offers the installer with what is needed to check it", async () => {
    visit({ Page });
    expect(await downloadLink()).toHaveAttribute(
      "href",
      `/api/v1/releases/runner/download?platform=windows&page=${page}`
    );
    expect(screen.getByText(SIGNED)).toBeInTheDocument();
    expect(screen.getByText(SHA256)).toBeInTheDocument();
    expect(
      screen.getByText(`Get-FileHash -Algorithm SHA256 "${FILE}"`)
    ).toBeInTheDocument();
    expect(screen.getByText(RUNNER_PUBLIC_KEY)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Release notes" })).toHaveAttribute(
      "href",
      RUNNER_RELEASE_STUB.html_url
    );
    expect(document.querySelector('a[href$="/releases"]')).toBeNull();
  });

  it("has the file checked before it is run", async () => {
    visit({ Page });
    await downloadLink();
    const steps = screen
      .getAllByRole("listitem")
      .map((item) => item.textContent ?? "");
    const check = steps.findIndex((step) => /Compare its SHA-256/.test(step));
    expect(check).toBeGreaterThan(-1);
    expect(steps.findIndex((step) => /Run the installer/.test(step))).toBe(
      check + 1
    );
  });

  it("copies the SHA-256", async () => {
    const user = userEvent.setup();
    visit({ Page });
    await user.click(
      await screen.findByRole("button", { name: "Copy SHA-256" })
    );
    expect(await navigator.clipboard.readText()).toBe(SHA256);
  });

  it.each([null, false])(
    "says Windows will not know the publisher (authenticode %s)",
    async (authenticode) => {
      visit({ Page, release: { authenticode } });
      expect(await screen.findByText(/“Unknown publisher”/)).toHaveTextContent(
        /expected.*SHA-256/
      );
      expect(screen.queryByText(/SignPath/)).toBeNull();
    }
  );

  it("names the publisher Windows shows for a code-signed installer", async () => {
    visit({ Page, release: { authenticode: true } });
    expect(
      await screen.findByText(/SignPath Foundation.*may still warn/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/Unknown publisher/)).toBeNull();
  });

  it.each([
    ["macOS", MAC, `shasum -a 256 "${FILE}"`],
    ["Linux", LINUX, `sha256sum "${FILE}"`],
  ])(
    "tells a visitor on %s that it is Windows only",
    async (name, agent, command) => {
      visit({ Page, userAgent: agent });
      expect(
        await screen.findByText("Windows only today.")
      ).toBeInTheDocument();
      expect(
        screen.getByText(new RegExp(`no ${name} installer`))
      ).toBeInTheDocument();
      expect(await downloadLink()).toHaveTextContent(
        "Download for a Windows computer"
      );
      expect(screen.getByText(command)).toBeInTheDocument();
      expect(screen.getByText("On your Windows computer:")).toBeInTheDocument();
      // Not the README's "Installation" section, which offers old installers.
      expect(
        screen.getByRole("link", { name: /build the runner from source/ })
      ).toHaveAttribute(
        "href",
        `https://github.com/qontinui/qontinui-runner#${name.toLowerCase()}`
      );
    }
  );

  it.each([
    ["an iPhone", IPHONE, 390],
    ["an Android phone", ANDROID, 412],
    ["a phone held sideways", ANDROID, 915],
    ["a narrow window", WINDOWS, 500],
  ])(
    "gives %s a link for the computer instead",
    async (_who, userAgent, width) => {
      visit({ Page, userAgent, width });
      expect(
        await screen.findByText("Windows only today.")
      ).toBeInTheDocument();
      expect(
        screen.getByText(`${window.location.origin}/runner/download`)
      ).toBeInTheDocument();
      expect(screen.queryByRole("link", { name: /^download for/i })).toBeNull();
      expect(screen.queryByText(SHA256)).toBeNull();
    }
  );

  it("lists earlier verified releases", async () => {
    visit({ Page, release: { previous: [previous] } });
    const list = (
      await screen.findByText("Previous verified releases")
    ).closest("details")!;
    expect(list).not.toHaveAttribute("open");
    expect(within(list).getByText(previous.sha256)).toBeInTheDocument();
    expect(within(list).getByRole("link")).toHaveAttribute(
      "href",
      previous.notes_url
    );
  });

  it("offers the way back when the newest release was withdrawn", async () => {
    visit({
      Page,
      release: {
        available: false,
        assets: [],
        reason: "verified_release_withdrawn",
        previous: [previous],
      },
    });
    const list = (
      await screen.findByText("Previous verified releases")
    ).closest("details");
    expect(list).toHaveAttribute("open");
    expect(within(list!).getByText(previous.sha256)).toBeInTheDocument();
    expect(
      within(list!).getByText(
        `Get-FileHash -Algorithm SHA256 "${previous.asset_name}"`
      )
    ).toBeInTheDocument();
    expect(list).toHaveTextContent(/If it differs, delete the file/);
    expect(screen.getByText(/may be the withdrawn version/)).toHaveTextContent(
      /go back to an earlier verified release/
    );
    expect(screen.queryByText(/are unaffected/)).toBeNull();
  });

  it("explains a missing installer and looks again on request", async () => {
    const answer = visit({
      Page,
      release: {
        available: false,
        verified: false,
        reason: "github_unreachable",
        assets: [],
        previous: [],
        platforms: [],
      },
    });
    expect(
      await screen.findByText(/already installed are unaffected/)
    ).toBeInTheDocument();
    expect(screen.getByText(/^Last checked/)).toBeInTheDocument();
    expect(screen.queryByText(/Latest version/)).toBeNull();
    expect(screen.queryByText("Installation Instructions")).toBeNull();
    expect(screen.queryByRole("link", { name: /^download for/i })).toBeNull();

    answer.mockImplementation(async () => Response.json(RUNNER_RELEASE_STUB));
    await userEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(await downloadLink()).toBeInTheDocument();
  });

  it("says why a download was refused", async () => {
    visit({ Page, address: "/?refused=asset_recheck_failed" });
    const notice = await screen.findByRole("alert");
    expect(notice).toHaveTextContent(/^Your download did not start\. \S/);

    const link = await downloadLink();
    link.addEventListener("click", (event) => event.preventDefault());
    await userEvent.click(link);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the refusal out of the address", async () => {
    visit({ Page, address: "/?refused=asset_recheck_failed&x=1#y" });
    await screen.findByRole("alert");
    expect(window.location.search + window.location.hash).toBe("?x=1#y");
  });

  it("drops the refusal once a release is found again", async () => {
    const answer = visit({
      Page,
      address: "/?refused=verification_pending",
      release: { available: false, assets: [], reason: "verification_pending" },
    });
    const retry = await screen.findByRole("button", { name: "Check again" });
    answer.mockImplementation(async () => Response.json(RUNNER_RELEASE_STUB));
    await userEvent.click(retry);
    await downloadLink();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says what else to do in a narrow window on a computer", async () => {
    visit({ Page, width: 500 });
    expect(
      await screen.findByText(/make this window wider or zoom out/)
    ).toBeInTheDocument();
  });

  it("does not offer a file that changed after it was checked", async () => {
    const answer = visit({
      Page,
      address: "/?refused=asset_changed",
      release: { previous: [previous] },
    });
    const retry = await screen.findByRole("button", { name: "Check again" });
    expect(screen.getByText(/installer changed after/)).toBeInTheDocument();
    expect(screen.queryByText("Installation Instructions")).toBeNull();
    expect(
      screen.getByText("Previous verified releases").closest("details")
    ).not.toHaveAttribute("open");
    expect(screen.queryByRole("link", { name: /^download for/i })).toBeNull();
    expect(screen.queryByText(SIGNED)).toBeNull();
    let release = () => {};
    answer.mockImplementation(async () => {
      await new Promise<void>((resolve) => (release = resolve));
      return Response.json(RUNNER_RELEASE_STUB);
    });
    await userEvent.click(retry);
    expect(screen.getByText(/Looking up/)).toBeInTheDocument();
    expect(screen.queryByText("Installation Instructions")).toBeNull();
    release();
    expect(await downloadLink()).toBeInTheDocument();
  });

  it("returns to the refused-update help once the release has loaded", async () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    const answer = visit({
      Page,
      address: "/#could-not-be-verified",
      release: { available: false, assets: [], reason: "github_unreachable" },
    });
    const retry = await screen.findByRole("button", { name: "Check again" });
    await waitFor(() => expect(scrolled).toHaveBeenCalledTimes(1));
    expect(scrolled.mock.contexts[0]).toHaveAttribute(
      "id",
      "could-not-be-verified"
    );

    answer.mockImplementation(async () => Response.json(RUNNER_RELEASE_STUB));
    await userEvent.click(retry);
    await downloadLink();
    expect(scrolled).toHaveBeenCalledTimes(1);
  });
});
