import type { PackageLicense } from "@/types/code-packages";

export interface PublishFormState {
  name: string;
  description: string;
  /** A served category's id, or `null` for none. */
  categoryId: number | null;
  tags: string[];
  tagInput: string;
  license: PackageLicense;
  code: string;
  readme: string;
  functionName: string;
}

/** The fields the API validates. */
export type PublishField =
  | "name"
  | "description"
  | "functionName"
  | "code"
  | "readme";

/** Which rule each invalid field breaks. A valid field has no entry. */
export type PublishFieldErrors = Partial<Record<PublishField, string>>;

export type PublishTab = "details" | "code" | "readme" | "preview";

export const LICENSES: PackageLicense[] = [
  "MIT",
  "Apache-2.0",
  "GPL-3.0",
  "BSD-3-Clause",
  "ISC",
  "Creative Commons",
  "Proprietary",
  "Other",
];
