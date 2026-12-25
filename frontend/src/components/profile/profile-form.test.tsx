import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { User } from "@/types/auth-types";
import { ProfileForm } from "./profile-form";

const user = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "ada@example.com",
  username: "ada_l",
  full_name: "Ada Lovelace",
  company: "Analytical Engines",
  phone: "",
} as unknown as User;

describe("ProfileForm", () => {
  it("shows the email but neither edits nor sends it", async () => {
    // The API ignores a self-service email change, so offering one would
    // report success and change nothing.
    const onUpdate = vi.fn().mockResolvedValue(undefined);
    render(<ProfileForm user={user} onUpdate={onUpdate} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit Profile" }));

    const email = screen.getByLabelText("Email") as HTMLInputElement;
    expect(email.value).toBe("ada@example.com");
    expect(email.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText("Full Name *"), {
      target: { value: "Ada King" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));

    await waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(1));
    expect(onUpdate).toHaveBeenCalledWith({
      full_name: "Ada King",
      company: "Analytical Engines",
      phone: "",
    });
  });
});
