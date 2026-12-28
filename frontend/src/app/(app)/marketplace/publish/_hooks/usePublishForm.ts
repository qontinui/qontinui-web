import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  useCreatePackage,
  usePublishVersion,
  useUpdatePackage,
} from "@/hooks/useCodePackages";
import { BackendError } from "@/lib/errors/backend-error-message";
import { codePackageService } from "@/services/service-factory";
import type {
  CodePackage,
  PackageLicense,
  PackageVersion,
} from "@/types/code-packages";
import type { PublishFieldErrors, PublishFormState } from "../types";

const FIRST_VERSION = "1.0.0";

/** The package a publish works on, once it exists on the server. */
type ExistingPackage = Pick<CodePackage, "id" | "slug" | "name">;

/**
 * The version after the highest one stored. A version whose scan failed is
 * stored too, so its number is spent.
 */
export function nextVersion(versions: Pick<PackageVersion, "version">[]) {
  const highest = versions
    .map(({ version }) => version)
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
    .at(-1);
  if (!highest) return FIRST_VERSION;
  const [major, minor, patch] = highest.split(".");
  return `${major}.${minor}.${Number(patch) + 1}`;
}

/** The API's own limits (`backend/app/schemas/code_package.py`). */
export function validatePublishForm(
  form: Pick<
    PublishFormState,
    "name" | "description" | "functionName" | "code" | "readme"
  >
): PublishFieldErrors {
  const errors: PublishFieldErrors = {};
  const name = form.name.trim();
  if (name.length < 3 || name.length > 100) {
    errors.name = "Package name must be 3 to 100 characters";
  } else if (!/^[a-z0-9-]+$/.test(name)) {
    errors.name =
      "Package name can use only lowercase letters, numbers and hyphens";
  }
  const description = form.description.trim();
  if (description.length < 10 || description.length > 500) {
    errors.description = "Description must be 10 to 500 characters";
  }
  const functionName = form.functionName.trim();
  if (functionName.length < 1 || functionName.length > 100) {
    errors.functionName = "Function name must be 1 to 100 characters";
  }
  if (form.code.trim().length < 10) {
    errors.code = "Code must be at least 10 characters";
  }
  if (form.readme.length > 5000) {
    errors.readme = "README must be at most 5000 characters";
  }
  return errors;
}

/**
 * The author's own package of this name, when no version of it has passed a
 * scan: a publish that was left unfinished (the page was reloaded). `null`
 * when there is none, or when that could not be read.
 */
async function findUnfinishedPackage(
  name: string
): Promise<ExistingPackage | null> {
  try {
    const mine = await codePackageService.getMyPackages();
    const own = mine.find((pkg) => pkg.name === name);
    if (!own) return null;
    const versions = await codePackageService.getPackageVersions(own.id);
    return versions.some((v) => v.security_scan.status === "passed")
      ? null
      : own;
  } catch {
    return null;
  }
}

/**
 * The publish form. Publishing creates the package, then publishes its first
 * version with the form's code, which is what the server scans. The package
 * page opens only once a version is published.
 *
 * A failed publish leaves the package on the server without a passing
 * version, so a retry works on that package: it is never created twice, its
 * metadata is brought up to the form's, and its name is locked.
 */
export function usePublishForm() {
  const router = useRouter();
  const createPackage = useCreatePackage();
  const updatePackage = useUpdatePackage();
  const publishVersion = usePublishVersion();

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [categoryId, setCategoryId] = useState<number | null>(null);
  const [tags, setTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState("");
  const [license, setLicense] = useState<PackageLicense>("MIT");
  const [code, setCode] = useState("");
  const [readme, setReadme] = useState("");
  const [functionName, setFunctionName] = useState("");

  const [existing, setExisting] = useState<ExistingPackage | null>(null);
  const [publishError, setPublishError] = useState<unknown>(null);
  const [isPublishing, setIsPublishing] = useState(false);
  // The state above is a render behind; two clicks in one frame are not.
  const inFlight = useRef(false);
  // An author who left the page meanwhile is not pulled back to the package.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const formState: PublishFormState = {
    name,
    description,
    categoryId,
    tags,
    tagInput,
    license,
    code,
    readme,
    functionName,
  };

  const setters = {
    setName,
    setDescription,
    setCategoryId,
    setTags,
    setTagInput,
    setLicense,
    setCode,
    setReadme,
    setFunctionName,
  };

  const handleAddTag = () => {
    const tag = tagInput.trim();
    if (tag && !tags.includes(tag) && tags.length < 10) {
      setTags([...tags, tag]);
      setTagInput("");
    }
  };

  const handleRemoveTag = (tagToRemove: string) => {
    setTags(tags.filter((t) => t !== tagToRemove));
  };

  const fieldErrors = validatePublishForm(formState);
  const isFormValid = Object.keys(fieldErrors).length === 0;

  /** Bring a package that already exists up to the form, for its next version. */
  const resume = async (pkg: ExistingPackage) => {
    await updatePackage.mutateAsync({
      id: pkg.id,
      data: {
        description: description.trim(),
        readme: readme || null,
        category_id: categoryId,
        tags,
        license,
      },
    });
    const versions = await codePackageService.getPackageVersions(pkg.id);
    // The last publish can have succeeded with its answer lost.
    const published = versions.some(
      (v) =>
        v.security_scan.status === "passed" &&
        v.code === code &&
        v.function_name === functionName.trim()
    );
    return { pkg, version: published ? null : nextVersion(versions) };
  };

  /** Work on this package from now on, under the name it is stored by. */
  const adopt = (pkg: ExistingPackage) => {
    setExisting(pkg);
    setName(pkg.name);
  };

  /**
   * The package to publish into, and the version number to publish: `null`
   * when a version with this code and function is already published.
   */
  const resolveTarget = async () => {
    if (existing) return resume(existing);
    const packageName = name.trim();
    try {
      const pkg = await createPackage.mutateAsync({
        name: packageName,
        description: description.trim(),
        readme: readme || undefined,
        category_id: categoryId ?? undefined,
        tags,
        license,
      });
      adopt(pkg);
      return { pkg, version: FIRST_VERSION };
    } catch (error) {
      if (!(error instanceof BackendError) || error.status !== 409) throw error;
      const unfinished = await findUnfinishedPackage(packageName);
      if (!unfinished) throw error;
      adopt(unfinished);
      return resume(unfinished);
    }
  };

  const handlePublish = async () => {
    if (!isFormValid || inFlight.current) return;
    inFlight.current = true;
    setIsPublishing(true);
    setPublishError(null);

    try {
      const { pkg, version } = await resolveTarget();
      if (version !== null) {
        await publishVersion.mutateAsync({
          packageId: pkg.id,
          data: { version, code, function_name: functionName.trim() },
        });
      }
      if (mounted.current) router.push(`/marketplace/${pkg.slug}`);
    } catch (error) {
      console.error("[PublishPackagePage] Failed to publish package:", error);
      setPublishError(error);
    } finally {
      inFlight.current = false;
      setIsPublishing(false);
    }
  };

  const handleBack = () => {
    router.push("/marketplace");
  };

  return {
    formState,
    setters,
    handleAddTag,
    handleRemoveTag,
    fieldErrors,
    /** The name of the package that already exists, or `null` before it does. */
    lockedName: existing?.name ?? null,
    publishError,
    handlePublish,
    handleBack,
    isPublishing,
  };
}
