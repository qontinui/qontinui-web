import { expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { Tabs } from "@/components/ui/tabs";
import { DEFAULT_SETTINGS } from "../types";
import { AdvancedTab } from "./AdvancedTab";

it("offers no Clear Data button, which never did anything", () => {
  render(
    <Tabs defaultValue="advanced">
      <AdvancedTab settings={DEFAULT_SETTINGS} updateSetting={() => {}} />
    </Tabs>
  );
  expect(screen.getByText("Debug Mode")).toBeInTheDocument();
  expect(screen.queryByText(/clear (all )?data/i)).toBeNull();
  expect(screen.queryByText(/danger zone/i)).toBeNull();
});
