/**
 * `BlockNotice`: a notice about a problem (a read that failed, a block that
 * cannot show) is a live region and is announced; an informational one is part
 * of the page and is not; an explicit `live` wins either way.
 */

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { BlockNotice } from "./blockChrome";

describe("BlockNotice", () => {
  it("announces a problem notice", () => {
    render(<BlockNotice tone="problem" title="Could not read it" />);
    expect(screen.getByRole("status").textContent).toBe("Could not read it");
  });

  it("does not announce an informational notice", () => {
    render(<BlockNotice title="Nothing here yet" />);
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("lets an explicit live override the default either way", () => {
    render(
      <>
        <BlockNotice tone="problem" live={false} title="Quiet problem" />
        <BlockNotice live title="Loud info" />
      </>
    );
    const statuses = screen.getAllByRole("status");
    expect(statuses.map((s) => s.textContent)).toEqual(["Loud info"]);
  });
});
