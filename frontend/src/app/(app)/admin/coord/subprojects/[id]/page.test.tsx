/** What an address under `/admin/coord/subprojects/` opens. */

import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

let mockId = "";
vi.mock("next/navigation", () => ({ useParams: () => ({ id: mockId }) }));
vi.mock("@/components/admin/coord/plan-progress/PlanPage", () => ({
  PlanPage: ({ slug }: { slug: string }) => <p>how far {slug} got</p>,
}));
vi.mock("./GroupPage", () => ({
  GroupPage: ({ id }: { id: string }) => <input aria-label={`group ${id}`} />,
}));

import SubprojectPage from "./page";

const ID = "6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f";
const OTHER = "1a2b3c4d-4e5f-4a6b-8c7d-8e9f0a1b2c3d";
const open = (id: string) => {
  mockId = id;
  return <SubprojectPage />;
};

describe("an address under /admin/coord/subprojects", () => {
  it("opens a plan for a name, and a session group for an id", () => {
    const { rerender } = render(open("2027-01-02-a-plan"));
    expect(
      screen.getByText("how far 2027-01-02-a-plan got")
    ).toBeInTheDocument();
    rerender(open(ID));
    expect(screen.getByLabelText(`group ${ID}`)).toBeInTheDocument();
  });

  it("is read as it was written, not as the address spells it", () => {
    render(open("a%20plan%2Fwith%20letters"));
    expect(
      screen.getByText("how far a plan/with letters got")
    ).toBeInTheDocument();
  });

  it("keeps nothing of the last group when another one opens", () => {
    const { rerender } = render(open(ID));
    const first = screen.getByLabelText(`group ${ID}`);
    rerender(open(OTHER));
    expect(screen.getByLabelText(`group ${OTHER}`)).not.toBe(first);
  });
});
