/**
 * The pairing card: where the code goes, and what it may say about the result.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

let devicesError: Error | null = null;
let devices: { id: string; name: string }[] | undefined;
vi.mock("@/hooks/useRunners", () => ({
  useRegisteredDevices: () => ({ data: devices, error: devicesError }),
}));
let activeTenantId = "t1";
vi.mock("@/contexts/tenant-context", () => ({
  useOptionalTenant: () => ({
    activeTenantId,
    tenants: [
      { id: "t1", name: "Alpha" },
      { id: "t2", name: "Beta" },
    ],
  }),
}));
const mint = vi.fn();
vi.mock("@/lib/api/pair_codes", () => ({ mintPairCode: () => mint() }));

import { PairCodeMintCard } from "./PairCodeMintCard";

const make = () =>
  fireEvent.click(screen.getByTestId("pair-code-generate-button"));

describe("PairCodeMintCard", () => {
  beforeEach(() => {
    devices = [{ id: "a", name: "box-a" }];
    devicesError = null;
    activeTenantId = "t1";
    mint.mockReset().mockImplementation(async () => ({
      code: "A7K2P3",
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    }));
  });

  it("says where the code goes, and the other way, before one is made", () => {
    render(<PairCodeMintCard />);
    expect(
      screen.getByText("Settings → Backend Connection → Pair with a code")
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Download the runner" })
    ).toHaveAttribute("href", "/download");
    expect(screen.queryByTestId("pair-code-value")).not.toBeInTheDocument();
  });

  it("names a runner that was not listed when the code was made", async () => {
    const { rerender } = render(<PairCodeMintCard />);
    make();
    expect(await screen.findByTestId("pair-code-value")).toHaveTextContent(
      "A7K2P3"
    );
    expect(screen.getByTestId("pair-code-result")).toHaveTextContent(
      "No new runner yet."
    );

    devices = [...devices!, { id: "b", name: "box-b" }];
    rerender(<PairCodeMintCard />);
    expect(screen.getByTestId("pair-code-result")).toHaveTextContent(
      "New runner: box-b"
    );
  });

  it("claims nothing about new runners when the list was not read", async () => {
    devices = undefined;
    const { rerender } = render(<PairCodeMintCard />);
    make();
    await screen.findByTestId("pair-code-value");
    devices = [{ id: "a", name: "box-a" }];
    rerender(<PairCodeMintCard />);
    expect(screen.getByTestId("pair-code-result")).not.toHaveTextContent(
      /new runner/i
    );
  });

  it("does not say nobody joined when the list could not be read", async () => {
    devicesError = new Error("502");
    render(<PairCodeMintCard />);
    make();
    await screen.findByTestId("pair-code-value");
    expect(screen.getByTestId("pair-code-result")).toHaveTextContent(
      /^The list of runners could not be read/
    );
  });

  it("keeps the project the code was made for", async () => {
    const { rerender } = render(<PairCodeMintCard />);
    make();
    await screen.findByTestId("pair-code-value");
    activeTenantId = "t2";
    rerender(<PairCodeMintCard />);
    expect(screen.getByText("Alpha")).toBeInTheDocument();
    expect(screen.queryByText("Beta")).not.toBeInTheDocument();
  });

  it("shows why a code could not be made", async () => {
    mint.mockRejectedValue(new Error("coord is unreachable"));
    render(<PairCodeMintCard />);
    make();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "coord is unreachable"
    );
  });
});
