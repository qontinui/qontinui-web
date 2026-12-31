import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import SettingsPage from "./page";

vi.mock("@/components/require-project", () => ({
  RequireProject: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("sonner", () => ({ toast: { info: vi.fn(), success: vi.fn() } }));

afterEach(cleanup);

describe("the Settings page of the automation builder", () => {
  it("claims no save, and says that nothing is stored", () => {
    render(<SettingsPage />);
    expect(screen.getByText("These settings are not stored")).toBeTruthy();
    expect(screen.queryByText(/save changes/i)).toBeNull();
    expect(screen.queryByText(/auto-save/i)).toBeNull();
    expect(screen.queryByText(/saved locally/i)).toBeNull();
  });

  it("Reset puts the defaults back", () => {
    render(<SettingsPage />);
    const size = screen.getByLabelText<HTMLInputElement>("Font Size");
    fireEvent.change(size, { target: { value: "20" } });
    expect(size.value).toBe("20");
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(size.value).toBe("14");
  });
});
