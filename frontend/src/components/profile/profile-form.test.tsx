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

  async function editNameAndSave(who: User) {
    const onUpdate = vi.fn().mockResolvedValue(undefined);
    render(<ProfileForm user={who} onUpdate={onUpdate} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit Profile" }));
    fireEvent.change(screen.getByLabelText("Full Name *"), {
      target: { value: "Ada King" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
    return onUpdate;
  }

  it("saves when the username contains a dot", async () => {
    // Cognito provisioning takes the email local part as the username, and
    // this form does not let the user change it, so it must not block the save.
    const onUpdate = await editNameAndSave({ ...user, username: "first.last" });

    await waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(1));
    expect(onUpdate).toHaveBeenCalledWith({
      full_name: "Ada King",
      company: "Analytical Engines",
      phone: "",
    });
  });

  it("saves when the email has a non-ASCII local part", async () => {
    const onUpdate = await editNameAndSave({
      ...user,
      email: "jürgen@example.com",
    });

    await waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(1));
    expect(onUpdate).toHaveBeenCalledWith({
      full_name: "Ada King",
      company: "Analytical Engines",
      phone: "",
    });
  });

  it("shows the username and email, both disabled", () => {
    render(
      <ProfileForm
        user={{ ...user, username: "first.last" }}
        onUpdate={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Edit Profile" }));

    const username = screen.getByLabelText("Username") as HTMLInputElement;
    expect(username.value).toBe("first.last");
    expect(username.disabled).toBe(true);
    const email = screen.getByLabelText("Email") as HTMLInputElement;
    expect(email.value).toBe("ada@example.com");
    expect(email.disabled).toBe(true);
  });

  it("says why a too-long phone number is not saved", async () => {
    const onUpdate = await editNameAndSave({
      ...user,
      phone: "+44 20 7946 0000 1234", // 21 characters
    });

    expect(
      await screen.findByText("Phone number must be less than 20 characters")
    ).toBeTruthy();
    expect(onUpdate).not.toHaveBeenCalled();
  });
});
