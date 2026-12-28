/**
 * The messages a user reads under a field on /profile
 * (updateProfileFormSchema), and the ones changePasswordFormSchema gives, for
 * the same invalid inputs. The plan names both as the schemas /profile uses;
 * no component mounts changePasswordFormSchema today.
 *
 * The expected paths and messages were recorded on the zod 3 merge-base before
 * the zod 4 port and held unchanged across it (plan
 * 2026-12-07-qontinui-web-has-89-open-npm-advisories-that-no-plan-fixes,
 * Phase 8). The profile username and email cases were removed afterwards, with
 * those rules: the form does not send either field (plan
 * 2026-12-26-profile-form-validates-only-what-it-sends), and the key-list case
 * was added then. The resolver cases go through `zodResolver`, the same call
 * profile-form.tsx makes, so they read what react-hook-form puts under a
 * field: the first issue on each path.
 */

import { zodResolver } from "@hookform/resolvers/zod";
import { describe, expect, it } from "vitest";

import {
  changePasswordFormSchema,
  updateProfileFormSchema,
} from "./form-schemas";

const profile = {
  full_name: "Ada Lovelace",
  company: "Analytical Engines",
  phone: "+44 20 7946 0000",
};

const passwords = {
  currentPassword: "OldPassw0rd!",
  newPassword: "NewPassw0rd!",
  confirmPassword: "NewPassw0rd!",
};

type Issue = { path: string; message: string };

function issues(
  schema: typeof updateProfileFormSchema | typeof changePasswordFormSchema,
  input: unknown
): Issue[] {
  const result = schema.safeParse(input);
  if (result.success) return [];
  return result.error.issues.map((issue) => ({
    path: issue.path.join("."),
    message: issue.message,
  }));
}

async function fieldMessages(
  schema: typeof updateProfileFormSchema | typeof changePasswordFormSchema,
  values: Record<string, string>
): Promise<Record<string, string | undefined>> {
  const resolve = zodResolver(schema);
  const { errors } = await resolve(values as never, undefined, {
    fields: {},
    shouldUseNativeValidation: false,
  });
  return Object.fromEntries(
    Object.entries(errors).map(([field, error]) => [
      field,
      (error as { message?: string } | undefined)?.message,
    ])
  );
}

describe("updateProfileFormSchema messages", () => {
  it("validates only the fields the form sends", () => {
    expect(Object.keys(updateProfileFormSchema.shape).sort()).toEqual([
      "company",
      "full_name",
      "phone",
    ]);
  });

  it("accepts a complete profile and an empty optional field", async () => {
    expect(issues(updateProfileFormSchema, profile)).toEqual([]);
    expect(
      issues(updateProfileFormSchema, { ...profile, full_name: "", phone: "" })
    ).toEqual([]);
    expect(await fieldMessages(updateProfileFormSchema, profile)).toEqual({});
  });

  it("an invalid phone: one character over the limit", async () => {
    const phone = "+44 20 7946 0000 1234"; // 21 characters
    expect(phone).toHaveLength(21);
    expect(issues(updateProfileFormSchema, { ...profile, phone })).toEqual([
      {
        path: "phone",
        message: "Phone number must be less than 20 characters",
      },
    ]);
    expect(
      await fieldMessages(updateProfileFormSchema, { ...profile, phone })
    ).toEqual({ phone: "Phone number must be less than 20 characters" });
  });

  it("a full name and a company over the limit, through the same union", async () => {
    const long = "x".repeat(256);
    expect(
      issues(updateProfileFormSchema, {
        ...profile,
        full_name: long,
        company: long,
      })
    ).toEqual([
      {
        path: "full_name",
        message: "Full name must be less than 255 characters",
      },
      {
        path: "company",
        message: "Company name must be less than 255 characters",
      },
    ]);
    expect(
      await fieldMessages(updateProfileFormSchema, {
        ...profile,
        full_name: long,
        company: long,
      })
    ).toEqual({
      full_name: "Full name must be less than 255 characters",
      company: "Company name must be less than 255 characters",
    });
  });
});

describe("changePasswordFormSchema messages", () => {
  it("accepts a valid change", async () => {
    expect(issues(changePasswordFormSchema, passwords)).toEqual([]);
    expect(await fieldMessages(changePasswordFormSchema, passwords)).toEqual(
      {}
    );
  });

  it("a mismatched password confirmation", async () => {
    const input = { ...passwords, confirmPassword: "NewPassw0rd?" };
    expect(issues(changePasswordFormSchema, input)).toEqual([
      { path: "confirmPassword", message: "Passwords don't match" },
    ]);
    expect(await fieldMessages(changePasswordFormSchema, input)).toEqual({
      confirmPassword: "Passwords don't match",
    });
  });

  it("a new password equal to the current one", async () => {
    const input = {
      currentPassword: "Same0ne!pass",
      newPassword: "Same0ne!pass",
      confirmPassword: "Same0ne!pass",
    };
    expect(issues(changePasswordFormSchema, input)).toEqual([
      {
        path: "newPassword",
        message: "New password must be different from current password",
      },
    ]);
  });

  it("a weak new password still reports the mismatched confirmation", async () => {
    const input = {
      ...passwords,
      newPassword: "short",
      confirmPassword: "other",
    };
    expect(issues(changePasswordFormSchema, input)).toEqual([
      {
        path: "newPassword",
        message: "Password must be at least 8 characters",
      },
      {
        path: "newPassword",
        message: "Password must contain at least one uppercase letter",
      },
      {
        path: "newPassword",
        message: "Password must contain at least one number",
      },
      {
        path: "newPassword",
        message: "Password must contain at least one special character",
      },
      { path: "confirmPassword", message: "Passwords don't match" },
    ]);
    expect(await fieldMessages(changePasswordFormSchema, input)).toEqual({
      newPassword: "Password must be at least 8 characters",
      confirmPassword: "Passwords don't match",
    });
  });

  it("an empty current password", async () => {
    const input = { ...passwords, currentPassword: "" };
    expect(issues(changePasswordFormSchema, input)).toEqual([
      { path: "currentPassword", message: "Current password is required" },
    ]);
  });
});
