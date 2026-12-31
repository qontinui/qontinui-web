import { HttpClient } from "./http-client";
import { ApiConfig } from "./api-config";
import type {
  CodePackage,
  MarketplaceCategory,
  SearchFilters,
  PackageSearchResult,
  PackageInstallation,
  PackageRating,
  CreatePackageRequest,
  UpdatePackageRequest,
  PublishVersionRequest,
  InstallPackageRequest,
  RatePackageRequest,
  PackageLicense,
  PackageVersion,
  PackageScan,
  PackageScanIssue,
  PackageScanIssueSeverity,
} from "@/types/code-packages";
import { UNKNOWN_SCAN, isServedScanStatus } from "@/types/code-packages";
import type { components } from "@/lib/api-client/generated-types";
import {
  BackendError,
  backendError,
  readErrorBody,
} from "@/lib/errors/backend-error-message";

/**
 * The one served prefix for every code-package route. The backend mounts the
 * router at `/api/v1/code-packages` (`backend/app/api/v1/api.py`); no route is
 * served under `/api/v1/marketplace`.
 */
const CODE_PACKAGES = `${ApiConfig.API_BASE_URL}/api/v1/code-packages`;

/**
 * Backend API response types. The package, version and installation payloads
 * are the generated OpenAPI types, so a backend schema change is a type error
 * here rather than a silent drift.
 */
type Schemas = components["schemas"];
type BackendPackageSearchResult = Schemas["PackageSearchResult"];
type BackendPackageListResponse = Schemas["PackageListResponse"];
type BackendPopularPackageResponse = Schemas["PopularPackageResponse"];
type PackageRead = Schemas["PackageRead"];
type PackageDetailRead = Schemas["PackageDetailRead"];
type VersionRead = Schemas["VersionRead"];
type BackendCategory = Schemas["CategoryRead"];
type BackendInstallResponse = Schemas["InstallResponse"];
type BackendInstalledPackageRead = Schemas["InstalledPackageRead"];
type BackendProjectPackagesResponse = Schemas["ProjectPackagesResponse"];

interface BackendRatingRead {
  id: number;
  package_id: number;
  user_id: string;
  rating: number;
  review_text: string | null;
  created_at: string;
  updated_at: string;
}

interface BackendRatingWithUser extends BackendRatingRead {
  user_email: string;
  user_username: string;
}

/**
 * A refused version publish. When the security scan refused it, `issues` are
 * the scanner's findings; otherwise there are none.
 */
export class PublishVersionError extends BackendError {
  readonly issues: PackageScanIssue[];

  constructor(body: string, status: number) {
    super(readErrorBody(body, status), status);
    this.name = "PublishVersionError";
    this.issues = readRefusedScanIssues(body);
  }
}

/**
 * Service for managing code packages in the Community Code Marketplace
 */
export class CodePackageService {
  private httpClient: HttpClient;

  /**
   * The served categories (`GET /categories`), kept so a page of search
   * results costs one request. Only a successful read is kept; a failed one is
   * retried by the next caller, and `getCategories` replaces it.
   */
  private categoriesRequest: Promise<BackendCategory[] | null> | null = null;

  constructor(httpClient: HttpClient) {
    this.httpClient = httpClient;
  }

  /**
   * The served categories, or `null` when the route could not be read.
   * `null` is UNKNOWN: callers leave the category absent rather than guess.
   */
  private async loadCategories(): Promise<BackendCategory[] | null> {
    if (!this.categoriesRequest) {
      const request = this.fetchCategories();
      this.categoriesRequest = request;
      void request.then((categories) => {
        if (categories === null && this.categoriesRequest === request) {
          this.categoriesRequest = null;
        }
      });
    }
    return this.categoriesRequest;
  }

  private async fetchCategories(): Promise<BackendCategory[] | null> {
    try {
      const response = await this.httpClient.fetch(
        `${CODE_PACKAGES}/categories`
      );
      if (!response.ok) return null;
      const body: unknown = await response.json();
      return Array.isArray(body) ? (body as BackendCategory[]) : null;
    } catch {
      return null;
    }
  }

  /**
   * The served categories, read now. A successful read also replaces the
   * list the package mappers resolve names from, so a category added while
   * the page is open reaches both. How often it runs is the caller's
   * (`usePackageCategories`).
   */
  async getCategories(): Promise<MarketplaceCategory[]> {
    const categories = await this.fetchCategories();
    if (categories === null) {
      throw new Error("Categories could not be loaded");
    }
    this.categoriesRequest = Promise.resolve(categories);
    return categories.map(({ id, name }) => ({ id, name }));
  }

  /**
   * Search and filter packages
   */
  async searchPackages(filters?: SearchFilters): Promise<PackageSearchResult> {
    const params = new URLSearchParams();

    if (filters?.query) params.append("query", filters.query);
    if (filters?.category !== undefined)
      params.append("category", String(filters.category));
    if (filters?.tags)
      filters.tags.forEach((tag) => params.append("tags", tag));
    if (filters?.verified_only) params.append("verified_only", "true");
    if (filters?.min_rating !== undefined)
      params.append("min_rating", filters.min_rating.toString());
    if (filters?.limit) params.append("limit", filters.limit.toString());

    // Calculate offset from page and limit
    const limit = filters?.limit || 20;
    const page = filters?.page || 1;
    const offset = (page - 1) * limit;
    params.append("offset", offset.toString());

    const response = await this.httpClient.fetch(
      `${CODE_PACKAGES}/packages?${params.toString()}`
    );

    if (!response.ok) {
      throw new Error("Failed to search packages");
    }

    const data: BackendPackageListResponse = await response.json();

    // Transform backend response to frontend format
    const categories = await this.loadCategories();
    return {
      packages: data.packages.map((p) =>
        this.transformBackendPackageToFrontend(p, categories)
      ),
      total: data.total,
      page,
      limit: data.limit,
      total_pages: Math.ceil(data.total / data.limit),
    };
  }

  /**
   * Get a single package by its URL slug (the `/marketplace/[slug]` route)
   */
  async getPackage(slug: string): Promise<CodePackage> {
    const response = await this.httpClient.fetch(
      `${CODE_PACKAGES}/packages/by-slug/${encodeURIComponent(slug)}`
    );

    if (!response.ok) {
      throw new Error("Package not found");
    }

    const data: PackageDetailRead = await response.json();
    return this.transformBackendDetailToFrontend(data);
  }

  /**
   * Get every published version of a package, newest first, each with the
   * security scan status the API served for it
   */
  async getPackageVersions(packageId: string): Promise<PackageVersion[]> {
    const response = await this.httpClient.fetch(
      `${CODE_PACKAGES}/packages/${encodeURIComponent(packageId)}/versions`
    );

    if (!response.ok) {
      throw new Error("Failed to fetch package versions");
    }

    const data: VersionRead[] = await response.json();
    return data.map((v) => toPackageVersion(v));
  }

  /**
   * Get popular packages
   */
  async getPopularPackages(): Promise<CodePackage[]> {
    const response = await this.httpClient.fetch(
      `${CODE_PACKAGES}/packages/popular`
    );

    if (!response.ok) {
      throw new Error("Failed to fetch popular packages");
    }

    const data: BackendPopularPackageResponse = await response.json();
    const categories = await this.loadCategories();
    return data.packages.map((p) =>
      this.transformBackendPackageToFrontend(p, categories)
    );
  }

  /**
   * Get packages published by the current user
   */
  async getMyPackages(): Promise<CodePackage[]> {
    const response = await this.httpClient.fetch(
      `${CODE_PACKAGES}/users/me/packages`
    );

    if (!response.ok) {
      throw new Error("Failed to fetch user packages");
    }

    const data: BackendPackageSearchResult[] = await response.json();
    const categories = await this.loadCategories();
    return data.map((p) =>
      this.transformBackendPackageToFrontend(p, categories)
    );
  }

  /**
   * Get packages installed in a specific project
   */
  async getInstalledPackages(
    projectId: string
  ): Promise<PackageInstallation[]> {
    const response = await this.httpClient.fetch(
      `${CODE_PACKAGES}/projects/${projectId}/packages`
    );

    if (!response.ok) {
      throw new Error("Failed to fetch installed packages");
    }

    const data: BackendProjectPackagesResponse = await response.json();
    return data.packages.map((i) =>
      this.transformBackendInstallationToFrontend(i)
    );
  }

  /**
   * Create a new package. It has no version until `publishVersion`.
   */
  async createPackage(data: CreatePackageRequest): Promise<CodePackage> {
    const body: Schemas["PackageCreate"] = {
      name: data.name,
      description: data.description,
      long_description: data.readme,
      category_id: data.category_id,
      tags: data.tags,
      license: data.license,
    };
    const response = await this.httpClient.fetch(`${CODE_PACKAGES}/packages`, {
      method: "POST",
      body: JSON.stringify(body),
    });

    if (!response.ok) throw await backendError(response);

    const backendData: PackageRead = await response.json();
    return this.transformPackageReadToFrontend(backendData);
  }

  /**
   * Update an existing package. A field left `undefined` is not sent, and the
   * server keeps its value.
   */
  async updatePackage(
    id: string,
    data: UpdatePackageRequest
  ): Promise<CodePackage> {
    const body: Schemas["PackageUpdate"] = {
      description: data.description,
      long_description: data.readme,
      category_id: data.category_id,
      tags: data.tags,
      license: data.license,
    };
    const response = await this.httpClient.fetch(
      `${CODE_PACKAGES}/packages/${id}`,
      {
        method: "PUT",
        body: JSON.stringify(body),
      }
    );

    if (!response.ok) throw await backendError(response);

    const backendData: PackageRead = await response.json();
    return this.transformPackageReadToFrontend(backendData);
  }

  /**
   * Publish a new version of a package. The server scans it before answering:
   * a refused scan throws a `PublishVersionError` carrying its issues.
   */
  async publishVersion(
    packageId: string,
    data: PublishVersionRequest
  ): Promise<PackageVersion> {
    const body: Omit<Schemas["VersionCreate"], "dependencies"> = {
      version: data.version,
      code_content: data.code,
      function_name: data.function_name,
      changelog: data.changelog,
    };
    const response = await this.httpClient.fetch(
      `${CODE_PACKAGES}/packages/${packageId}/versions`,
      {
        method: "POST",
        body: JSON.stringify(body),
      }
    );

    if (!response.ok) {
      throw new PublishVersionError(await response.text(), response.status);
    }

    const published: VersionRead = await response.json();
    return toPackageVersion(published);
  }

  /**
   * Install a package to a project
   */
  async installPackage(
    data: InstallPackageRequest
  ): Promise<PackageInstallation> {
    const body: Schemas["InstallRequest"] = {
      project_id: data.project_id,
      version_id:
        data.version_id === undefined ? undefined : Number(data.version_id),
    };
    const response = await this.httpClient.fetch(
      `${CODE_PACKAGES}/packages/${data.package_id}/install`,
      {
        method: "POST",
        body: JSON.stringify(body),
      }
    );

    if (!response.ok) throw await backendError(response);

    const backendData: BackendInstallResponse = await response.json();
    return this.transformBackendInstallResponseToFrontend(backendData);
  }

  /**
   * Uninstall a package from a project
   */
  async uninstallPackage(packageId: string, projectId: string): Promise<void> {
    const body: Schemas["UninstallRequest"] = { project_id: projectId };
    const response = await this.httpClient.fetch(
      `${CODE_PACKAGES}/packages/${packageId}/uninstall`,
      {
        method: "POST",
        body: JSON.stringify(body),
      }
    );

    if (!response.ok) throw await backendError(response);
  }

  /**
   * Get ratings for a package
   */
  async getRatings(packageId: string): Promise<PackageRating[]> {
    const response = await this.httpClient.fetch(
      `${CODE_PACKAGES}/packages/${packageId}/ratings`
    );

    if (!response.ok) {
      throw new Error("Failed to fetch ratings");
    }

    const data: BackendRatingWithUser[] = await response.json();
    return data.map((r) => this.transformBackendRatingToFrontend(r));
  }

  /**
   * Rate a package
   */
  async ratePackage(data: RatePackageRequest): Promise<PackageRating> {
    const response = await this.httpClient.fetch(
      `${CODE_PACKAGES}/packages/${data.package_id}/ratings`,
      {
        method: "POST",
        body: JSON.stringify({
          rating: data.rating,
          review_text: data.review,
        }),
      }
    );

    if (!response.ok) {
      throw new Error("Failed to rate package");
    }

    const backendData: BackendRatingRead = await response.json();
    return this.transformBackendRatingToFrontend(backendData);
  }

  /**
   * Report a package for violations
   */
  async reportPackage(): Promise<void> {
    // Report endpoint not yet implemented in backend
    throw new Error("Report package endpoint not yet implemented");
  }

  /**
   * Delete a package
   */
  async deletePackage(id: string): Promise<void> {
    const response = await this.httpClient.fetch(
      `${CODE_PACKAGES}/packages/${id}`,
      {
        method: "DELETE",
      }
    );

    if (!response.ok) {
      throw new Error("Failed to delete package");
    }
  }

  /**
   * Transform backend package search result to frontend format
   */
  private transformBackendPackageToFrontend(
    pkg: BackendPackageSearchResult,
    categories: BackendCategory[] | null
  ): CodePackage {
    // The category's name, resolved from the served categories list. An
    // id the list does not carry (or a list that could not be read) leaves the
    // category absent rather than reading as "other".
    const category = categories?.find((c) => c.id === pkg.category_id);
    return this.buildPackage(pkg, category?.name);
  }

  private buildPackage(
    pkg: BackendPackageSearchResult,
    category: string | undefined
  ): CodePackage {
    return {
      id: pkg.id.toString(),
      slug: pkg.slug,
      name: pkg.name,
      description: pkg.description,
      ...(category ? { category } : {}),
      tags: pkg.tags || [],
      // The payload serves only `author_id`, not a name, so no author is made up.
      ...(pkg.license ? { license: pkg.license as PackageLicense } : {}),
      visibility: "public" as const,
      // A search result names the latest version but carries no version
      // record, so `latest_version` is left absent rather than made up.
      latest_version_number: pkg.latest_version,
      created_at: pkg.created_at,
      updated_at: pkg.created_at,
      total_downloads: pkg.total_downloads,
      // `avg_rating` is null for an unrated package: absent, not 0.
      ...(pkg.avg_rating != null ? { average_rating: pkg.avg_rating } : {}),
      verified: pkg.is_verified,
      featured: false,
      deprecated: false,
      function_name: "",
    };
  }

  /**
   * Transform the `PackageRead` the create and update routes serve. It names
   * no latest version, so `latest_version` and `latest_version_number` stay
   * absent and any scan read from it is `unknown`.
   */
  private transformPackageReadToFrontend(pkg: PackageRead): CodePackage {
    const basePackage = this.buildPackage(
      {
        id: pkg.id,
        name: pkg.name,
        slug: pkg.slug,
        description: pkg.description,
        author_id: pkg.author_id,
        category_id: pkg.category_id ?? null,
        category_name: pkg.category?.name ?? null,
        license: pkg.license ?? null,
        tags: pkg.tags ?? [],
        is_verified: pkg.is_verified,
        total_downloads: pkg.total_downloads,
        avg_rating: pkg.avg_rating,
        latest_version: null,
        created_at: pkg.created_at,
      },
      pkg.category?.name
    );
    // `null` would read "no published version"; the payload does not say.
    delete basePackage.latest_version_number;
    return {
      ...basePackage,
      ...(pkg.long_description
        ? { long_description: pkg.long_description }
        : {}),
      updated_at: pkg.updated_at,
    };
  }

  /**
   * Transform backend package detail to frontend format
   */
  private transformBackendDetailToFrontend(
    pkg: PackageDetailRead
  ): CodePackage {
    const latest = pkg.latest_version ?? null;
    const basePackage = this.buildPackage(
      {
        id: pkg.id,
        name: pkg.name,
        slug: pkg.slug,
        description: pkg.description,
        author_id: pkg.author_id,
        category_id: pkg.category_id ?? null,
        category_name: pkg.category?.name ?? null,
        license: pkg.license ?? null,
        tags: pkg.tags ?? [],
        is_verified: pkg.is_verified,
        total_downloads: pkg.total_downloads,
        avg_rating: pkg.avg_rating,
        latest_version: latest?.version ?? null,
        created_at: pkg.created_at,
      },
      pkg.category?.name
    );

    return {
      ...basePackage,
      ...(pkg.long_description
        ? { long_description: pkg.long_description }
        : {}),
      latest_version: latest ? toPackageVersion(latest) : null,
      updated_at: pkg.updated_at,
      rating_count: pkg.total_ratings,
    };
  }

  /**
   * Transform backend installation to frontend format. An installation names
   * the installed version but carries no scan for it, so its scan is
   * `unknown`, and it carries no latest-version record for the package.
   */
  private transformBackendInstallationToFrontend(
    installation: BackendInstalledPackageRead
  ): PackageInstallation {
    const version = unscannedVersion({
      id: installation.version_id,
      version: installation.version,
      package_id: installation.package_id,
      created_at: installation.installed_at,
    });
    return {
      id: installation.id.toString(),
      package_id: installation.package_id.toString(),
      package: installedPackageShell(installation.package_id, {
        slug: installation.package_slug,
        name: installation.package_name,
        description: installation.package_description,
        created_at: installation.installed_at,
        updated_at: installation.updated_at,
      }),
      version_id: installation.version_id.toString(),
      version,
      project_id: "",
      user_id: "",
      installed_at: installation.installed_at,
      enabled: installation.status === "active",
    };
  }

  /**
   * Transform backend install response to frontend format. Like an
   * installation, it carries no scan, so the installed version's scan is
   * `unknown`.
   */
  private transformBackendInstallResponseToFrontend(
    response: BackendInstallResponse
  ): PackageInstallation {
    const version = unscannedVersion({
      id: response.version_id,
      version: response.package_version,
      package_id: response.package_id,
      created_at: response.installed_at,
    });
    return {
      id: response.id.toString(),
      package_id: response.package_id.toString(),
      package: installedPackageShell(response.package_id, {
        slug: "",
        name: response.package_name,
        description: "",
        created_at: response.installed_at,
        updated_at: response.installed_at,
      }),
      version_id: response.version_id.toString(),
      version,
      project_id: response.project_id,
      user_id: "",
      installed_at: response.installed_at,
      enabled: response.status === "active",
    };
  }

  /**
   * Transform backend rating to frontend format
   */
  private transformBackendRatingToFrontend(
    rating: BackendRatingRead | BackendRatingWithUser
  ): PackageRating {
    const userInfo =
      "user_username" in rating
        ? {
            username: rating.user_username,
            avatar_url: undefined,
          }
        : {
            username: "Unknown",
            avatar_url: undefined,
          };

    return {
      id: rating.id.toString(),
      package_id: rating.package_id.toString(),
      user_id: rating.user_id,
      rating: rating.rating,
      review: rating.review_text || undefined,
      created_at: rating.created_at,
      updated_at: rating.updated_at,
      user: userInfo,
    };
  }
}

/**
 * Read a served version's scan. Each of the five served statuses passes
 * through unchanged; a status string outside them reads `unknown`, never a
 * pass. Issues come from `security_scan_result.issues` (the scanner's
 * `SecurityScanResult`, `backend/app/services/security/models.py`).
 */
function readPackageScan(
  status: string,
  result: VersionRead["security_scan_result"]
): PackageScan {
  const scan: PackageScan = {
    status: isServedScanStatus(status) ? status : "unknown",
    issues: readScanIssues(result?.issues),
  };
  if (typeof result?.scanned_at === "string") {
    scan.scanned_at = result.scanned_at;
  }
  return scan;
}

const ISSUE_SEVERITIES: readonly PackageScanIssueSeverity[] = [
  "info",
  "low",
  "medium",
  "high",
  "critical",
];

/**
 * The issues of a publish the scan refused. The error envelope spreads the
 * refusal's fields at its top level (`backend/app/middleware/error_handler.py`),
 * so the scan is `scan_result` beside `message`.
 */
function readRefusedScanIssues(body: string): PackageScanIssue[] {
  try {
    const parsed = JSON.parse(body) as {
      scan_result?: { issues?: unknown } | null;
    } | null;
    return readScanIssues(parsed?.scan_result?.issues);
  } catch {
    return [];
  }
}

function readScanIssues(raw: unknown): PackageScanIssue[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (item): item is Record<string, unknown> =>
        typeof item === "object" && item !== null
    )
    .map((item) => {
      const severity = ISSUE_SEVERITIES.find((s) => s === item.severity);
      const issue: PackageScanIssue = {
        severity: severity ?? "unknown",
        description: typeof item.message === "string" ? item.message : "",
      };
      if (typeof item.line_number === "number") {
        issue.line_number = item.line_number;
      }
      return issue;
    });
}

/** Build a frontend version from a served `VersionRead`. */
function toPackageVersion(v: VersionRead): PackageVersion {
  const version: PackageVersion = {
    id: String(v.id),
    version: v.version,
    package_id: String(v.package_id),
    code: v.code_content,
    function_name: v.function_name,
    dependencies: (v.dependencies ?? []).map((dep) => ({
      package_id: dep.name ?? "",
      package_name: dep.name ?? "",
      version_constraint: dep.version ?? "",
      optional: false,
    })),
    created_at: v.created_at,
    downloads: v.download_count,
    compatibility: {},
    security_scan: readPackageScan(
      v.security_scan_status,
      v.security_scan_result
    ),
  };
  if (v.changelog) version.changelog = v.changelog;
  return version;
}

/**
 * A version named by an installation payload, which serves its id and number
 * but no code, downloads or scan — so the scan is `unknown`.
 */
function unscannedVersion(fields: {
  id: number;
  version: string;
  package_id: number;
  created_at: string;
}): PackageVersion {
  return {
    id: String(fields.id),
    version: fields.version,
    package_id: String(fields.package_id),
    code: "",
    dependencies: [],
    created_at: fields.created_at,
    downloads: 0,
    compatibility: {},
    security_scan: { ...UNKNOWN_SCAN, issues: [] },
  };
}

/**
 * The package an installation payload names. It carries no latest-version
 * record, category, author, licence or download count, so all of those stay
 * absent and readers hide them.
 */
function installedPackageShell(
  packageId: number,
  fields: {
    slug: string;
    name: string;
    description: string;
    created_at: string;
    updated_at: string;
  }
): CodePackage {
  return {
    id: String(packageId),
    slug: fields.slug,
    name: fields.name,
    description: fields.description,
    tags: [],
    visibility: "public",
    created_at: fields.created_at,
    updated_at: fields.updated_at,
    verified: false,
    featured: false,
    deprecated: false,
    function_name: "",
  };
}
