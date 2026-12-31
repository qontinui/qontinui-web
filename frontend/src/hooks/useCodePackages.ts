/**
 * React Query hooks for managing code packages
 *
 * Provides automatic caching, refetching, and optimistic updates for
 * code package data in the Community Code Marketplace.
 *
 * Example usage:
 *
 * function MarketplacePage() {
 *   const { data: packages, isLoading } = usePackages({ verified_only: true })
 *   const installPackage = useInstallPackage()
 *
 *   if (isLoading) return <div>Loading...</div>
 *
 *   return (
 *     <div>
 *       {packages?.packages.map(pkg => (
 *         <PackageCard
 *           key={pkg.id}
 *           package={pkg}
 *           onInstall={() => installPackage.mutate({
 *             package_id: pkg.id,
 *             project_id: currentProjectId
 *           })}
 *         />
 *       ))}
 *     </div>
 *   )
 * }
 */

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { codePackageService } from "@/services/service-factory";
import type {
  CodePackage,
  MarketplaceCategory,
  SearchFilters,
  PackageSearchResult,
  PackageInstallation,
  PackageRating,
  PackageVersion,
  CreatePackageRequest,
  UpdatePackageRequest,
  PublishVersionRequest,
  InstallPackageRequest,
  RatePackageRequest,
  ReportPackageRequest,
} from "@/types/code-packages";

// Query keys for organizing cache
export const packageKeys = {
  all: ["packages"] as const,
  lists: () => [...packageKeys.all, "list"] as const,
  list: (filters?: SearchFilters) =>
    [...packageKeys.lists(), { filters }] as const,
  /**
   * Every detail entry. A detail is cached under whatever the page fetched it
   * by — the marketplace page uses the URL slug — while mutations know only
   * the numeric id, so a mutation invalidates this prefix rather than
   * `detail(id)`, which would miss the slug-keyed entry.
   */
  details: () => [...packageKeys.all, "detail"] as const,
  detail: (idOrSlug: string) => [...packageKeys.details(), idOrSlug] as const,
  popular: () => [...packageKeys.all, "popular"] as const,
  myPackages: () => [...packageKeys.all, "my-packages"] as const,
  installed: (projectId: string) =>
    [...packageKeys.all, "installed", projectId] as const,
  ratings: (packageId: string) =>
    [...packageKeys.all, "ratings", packageId] as const,
  versions: (packageId: string) =>
    [...packageKeys.all, "versions", packageId] as const,
  categories: () => [...packageKeys.all, "categories"] as const,
};

// API service adapter - uses CodePackageService
const packageApi = {
  async searchPackages(filters?: SearchFilters): Promise<PackageSearchResult> {
    return codePackageService.searchPackages(filters);
  },

  async getPackage(id: string): Promise<CodePackage> {
    return codePackageService.getPackage(id);
  },

  async getPackageVersions(packageId: string): Promise<PackageVersion[]> {
    return codePackageService.getPackageVersions(packageId);
  },

  async getCategories(): Promise<MarketplaceCategory[]> {
    return codePackageService.getCategories();
  },

  async getPopularPackages(): Promise<CodePackage[]> {
    return codePackageService.getPopularPackages();
  },

  async getMyPackages(): Promise<CodePackage[]> {
    return codePackageService.getMyPackages();
  },

  async getInstalledPackages(
    projectId: string
  ): Promise<PackageInstallation[]> {
    return codePackageService.getInstalledPackages(projectId);
  },

  async createPackage(data: CreatePackageRequest): Promise<CodePackage> {
    return codePackageService.createPackage(data);
  },

  async updatePackage(
    id: string,
    data: UpdatePackageRequest
  ): Promise<CodePackage> {
    return codePackageService.updatePackage(id, data);
  },

  async publishVersion(
    packageId: string,
    data: PublishVersionRequest
  ): Promise<PackageVersion> {
    return codePackageService.publishVersion(packageId, data);
  },

  async installPackage(
    data: InstallPackageRequest
  ): Promise<PackageInstallation> {
    return codePackageService.installPackage(data);
  },

  async uninstallPackage(packageId: string, projectId: string): Promise<void> {
    return codePackageService.uninstallPackage(packageId, projectId);
  },

  async getRatings(packageId: string): Promise<PackageRating[]> {
    return codePackageService.getRatings(packageId);
  },

  async ratePackage(data: RatePackageRequest): Promise<PackageRating> {
    return codePackageService.ratePackage(data);
  },

  async reportPackage(_data: ReportPackageRequest): Promise<void> {
    return codePackageService.reportPackage();
  },

  async deletePackage(id: string): Promise<void> {
    return codePackageService.deletePackage(id);
  },
};

/**
 * Hook to search and filter packages
 *
 * Features:
 * - Automatic caching
 * - Background refetching when data becomes stale
 * - Maintains previous data during refetch (prevents loading flicker)
 *
 * @param filters - Search and filter criteria
 */
export function usePackages(filters?: SearchFilters) {
  return useQuery({
    queryKey: packageKeys.list(filters),
    queryFn: () => packageApi.searchPackages(filters),
    placeholderData: (previousData) => previousData,
    staleTime: 30000, // Consider data fresh for 30 seconds
  });
}

/**
 * Hook to fetch a single package
 *
 * @param id - The package's URL slug (what `getPackage` resolves)
 * @param enabled - Whether to run the query (defaults to true)
 */
export function usePackageDetails(id: string, enabled = true) {
  return useQuery({
    queryKey: packageKeys.detail(id),
    queryFn: () => packageApi.getPackage(id),
    enabled: enabled && !!id,
    placeholderData: (previousData) => previousData,
    staleTime: 60000, // Details stay fresh for 1 minute
  });
}

/**
 * Hook to fetch the categories the API serves, by id and name.
 *
 * The one reader behind the search filter and the publish form's picker. Its
 * stale time is what bounds how old a category list an open page can show.
 */
export function usePackageCategories() {
  return useQuery({
    queryKey: packageKeys.categories(),
    queryFn: () => packageApi.getCategories(),
    staleTime: 300000, // Stay fresh for 5 minutes
  });
}

/**
 * Hook to fetch popular/trending packages
 *
 * Features:
 * - Fetches top packages by downloads, rating, or trending score
 * - Useful for homepage/featured sections
 */
export function usePopularPackages() {
  return useQuery({
    queryKey: packageKeys.popular(),
    queryFn: () => packageApi.getPopularPackages(),
    placeholderData: (previousData) => previousData,
    staleTime: 300000, // Stay fresh for 5 minutes
  });
}

/**
 * Hook to fetch packages published by the current user
 *
 * Features:
 * - Lists all packages created by the authenticated user
 * - Useful for "My Packages" page
 */
export function useMyPackages() {
  return useQuery({
    queryKey: packageKeys.myPackages(),
    queryFn: () => packageApi.getMyPackages(),
    placeholderData: (previousData) => previousData,
    staleTime: 30000,
  });
}

/**
 * Hook to fetch packages installed in a specific project
 *
 * @param projectId - Project ID to check installations
 * @param enabled - Whether to run the query
 */
export function useInstalledPackages(projectId: string, enabled = true) {
  return useQuery({
    queryKey: packageKeys.installed(projectId),
    queryFn: () => packageApi.getInstalledPackages(projectId),
    enabled: enabled && !!projectId,
    // No placeholder: the cards offer removal from this project, so another
    // project's list must not stand in while this one loads.
    staleTime: 30000,
  });
}

/**
 * Hook to fetch ratings for a package
 *
 * @param packageId - Package ID to fetch ratings for
 * @param enabled - Whether to run the query
 */
export function usePackageRatings(packageId: string, enabled = true) {
  return useQuery({
    queryKey: packageKeys.ratings(packageId),
    queryFn: () => packageApi.getRatings(packageId),
    enabled: enabled && !!packageId,
    placeholderData: (previousData) => previousData,
    staleTime: 60000,
  });
}

/**
 * Hook to fetch every published version of a package, newest first, each
 * carrying the security scan status the API served for it
 *
 * @param packageId - Numeric package ID (as a string)
 * @param enabled - Whether to run the query
 */
export function usePackageVersions(packageId: string, enabled = true) {
  return useQuery({
    queryKey: packageKeys.versions(packageId),
    queryFn: () => packageApi.getPackageVersions(packageId),
    enabled: enabled && !!packageId,
    staleTime: 60000,
  });
}

/**
 * Hook to create a new package
 *
 * Features:
 * - Automatically invalidates and refetches package lists on success
 * - Returns mutation state (isLoading, error, etc.)
 */
export function useCreatePackage() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (data: CreatePackageRequest) => packageApi.createPackage(data),
    // Not repeatable: a second create of a committed one answers "name taken".
    retry: false,
    onSuccess: () => {
      // Invalidate lists to show new package
      queryClient.invalidateQueries({ queryKey: packageKeys.lists() });
      queryClient.invalidateQueries({ queryKey: packageKeys.myPackages() });
      // The create response names no latest version, so it is not seeded as
      // a detail entry; any cached detail is refetched instead.
      queryClient.invalidateQueries({ queryKey: packageKeys.details() });
    },
  });
}

/**
 * Hook to update an existing package.
 *
 * No optimistic cache write: the detail page caches under the slug, not the
 * id this mutation is given, so a write keyed by id would land nowhere. The
 * whole detail prefix is invalidated on success instead.
 */
export function useUpdatePackage() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: UpdatePackageRequest }) =>
      packageApi.updatePackage(id, data),
    onSuccess: () => {
      // Refetch to ensure consistency — the whole detail prefix, since the
      // detail page caches under the slug, not this id.
      queryClient.invalidateQueries({ queryKey: packageKeys.details() });
      queryClient.invalidateQueries({ queryKey: packageKeys.lists() });
      queryClient.invalidateQueries({ queryKey: packageKeys.myPackages() });
    },
  });
}

/**
 * Hook to publish a new version of a package
 *
 * Features:
 * - Publishes new version with its code and entry function
 * - The server scans it before answering; a refused scan rejects
 */
export function usePublishVersion() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      packageId,
      data,
    }: {
      packageId: string;
      data: PublishVersionRequest;
    }) => packageApi.publishVersion(packageId, data),
    // Not repeatable: a refused scan spends the version number, so a resend
    // would answer "already exists" in place of the scan's issues.
    retry: false,
    onSuccess: (_version, { packageId }) => {
      // Refetch every detail entry (the page caches under the slug, not this
      // id) so the new version and its scan are read from the server.
      queryClient.invalidateQueries({ queryKey: packageKeys.details() });
      queryClient.invalidateQueries({
        queryKey: packageKeys.versions(packageId),
      });
      queryClient.invalidateQueries({ queryKey: packageKeys.lists() });
      queryClient.invalidateQueries({ queryKey: packageKeys.myPackages() });
    },
  });
}

/**
 * Hook to install a package into a project
 *
 * Features:
 * - Installs package and dependencies
 * - Updates installed packages list
 * - Tracks installation status
 */
export function useInstallPackage() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (data: InstallPackageRequest) =>
      packageApi.installPackage(data),
    onSuccess: (_installation, variables) => {
      // Update installed packages list
      queryClient.invalidateQueries({
        queryKey: packageKeys.installed(variables.project_id),
      });

      // Update package stats (download count). The detail page caches
      // under the slug, so the whole detail prefix is invalidated.
      queryClient.invalidateQueries({ queryKey: packageKeys.details() });
      queryClient.invalidateQueries({
        queryKey: packageKeys.versions(variables.package_id),
      });
    },
  });
}

/**
 * Hook to uninstall a package from a project
 *
 * Features:
 * - Removes package from project
 * - Optimistic removal from UI
 */
export function useUninstallPackage() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      packageId,
      projectId,
    }: {
      packageId: string;
      projectId: string;
    }) => packageApi.uninstallPackage(packageId, projectId),
    // Not repeatable: a second send of a committed removal answers
    // "not installed".
    retry: false,
    // On a refusal too: "not installed" means the list shown is out of date.
    // After a removal the mutation settles only once the list is fresh; a
    // refusal is reported at once, without waiting for the refetch.
    onSettled: (_data, error, variables) => {
      const refetched = Promise.all([
        queryClient.invalidateQueries({
          queryKey: packageKeys.installed(variables.projectId),
        }),
        // Also the package details, to update the install count if shown
        queryClient.invalidateQueries({ queryKey: packageKeys.details() }),
      ]);
      return error ? undefined : refetched;
    },
  });
}

/**
 * Hook to rate/review a package
 *
 * Features:
 * - Submit rating (1-5 stars) and optional review
 * - Updates package rating statistics
 */
export function useRatePackage() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (data: RatePackageRequest) => packageApi.ratePackage(data),
    onSuccess: (_newRating, variables) => {
      // Invalidate ratings list
      queryClient.invalidateQueries({
        queryKey: packageKeys.ratings(variables.package_id),
      });

      // Invalidate package details to update average rating
      queryClient.invalidateQueries({ queryKey: packageKeys.details() });
    },
  });
}

/**
 * Hook to report a package for violations
 *
 * Features:
 * - Report malicious code, copyright violations, spam, etc.
 * - Triggers review by staff
 */
export function useReportPackage() {
  return useMutation({
    mutationFn: (data: ReportPackageRequest) => packageApi.reportPackage(data),
  });
}

/**
 * Hook to delete a package
 *
 * Features:
 * - Only available to package owner or staff
 * - Removes package and all versions
 */
export function useDeletePackage() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => packageApi.deletePackage(id),
    onSuccess: () => {
      // Invalidate all package queries
      queryClient.invalidateQueries({ queryKey: packageKeys.lists() });
      queryClient.invalidateQueries({ queryKey: packageKeys.myPackages() });
    },
  });
}
