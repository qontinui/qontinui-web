import { expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { CollaboratorList } from "./CollaboratorList";

function renderList(collaboratorCount: number | undefined) {
  render(
    <CollaboratorList
      collaborators={[]}
      collaboratorCount={collaboratorCount}
      actionLoading={null}
      onChangePermission={() => {}}
      onRevoke={() => {}}
    />
  );
}

it("says that nobody has access when that is what was read", () => {
  renderList(0);
  expect(screen.getByText("No collaborators yet")).toBeInTheDocument();
});

it("says so when who has access could not be read", () => {
  renderList(undefined);
  expect(screen.getByText(/could not be read/)).toBeInTheDocument();
  expect(screen.queryByText("No collaborators yet")).toBeNull();
  expect(screen.queryByText(/\(0\)/)).toBeNull();
});
