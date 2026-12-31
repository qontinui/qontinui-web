"use client";

import { useState, useEffect } from "react";
import { Search, X, SlidersHorizontal } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuCheckboxItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { usePackageCategories } from "@/hooks/useCodePackages";
import type { SearchFilters } from "@/types/code-packages";

interface PackageSearchBarProps {
  onSearch: (filters: SearchFilters) => void;
  initialFilters?: SearchFilters;
  className?: string;
}

export function PackageSearchBar({
  onSearch,
  initialFilters,
  className,
}: PackageSearchBarProps) {
  const [query, setQuery] = useState(initialFilters?.query || "");
  const [selectedCategory, setSelectedCategory] = useState<number | undefined>(
    initialFilters?.category
  );
  const categoriesQuery = usePackageCategories();
  const categories = categoriesQuery.data ?? [];
  const [verifiedOnly, setVerifiedOnly] = useState(
    initialFilters?.verified_only || false
  );
  const [debouncedQuery, setDebouncedQuery] = useState(query);

  // Debounce search query
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(query);
    }, 300);

    return () => clearTimeout(timer);
  }, [query]);

  // Trigger search when filters change
  useEffect(() => {
    const filters: SearchFilters = {
      query: debouncedQuery || undefined,
      category: selectedCategory,
      verified_only: verifiedOnly,
    };
    onSearch(filters);
  }, [debouncedQuery, selectedCategory, verifiedOnly, onSearch]);

  const handleClearSearch = () => {
    setQuery("");
  };

  const handleClearFilters = () => {
    setSelectedCategory(undefined);
    setVerifiedOnly(false);
    setQuery("");
  };

  const activeFiltersCount = [
    selectedCategory !== undefined,
    verifiedOnly,
  ].filter(Boolean).length;

  return (
    <div className={cn("space-y-3", className)}>
      {/* Main Search Bar */}
      <div className="flex gap-2">
        {/* Search Input */}
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-text-muted" />
          <Input
            type="text"
            placeholder="Search packages..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="pl-10 pr-10 bg-surface-canvas/50 border-border-default focus:border-brand-primary"
          />
          {query && (
            <button
              onClick={handleClearSearch}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-text-muted hover:text-text-secondary"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Filters Dropdown */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="outline"
              className="relative bg-surface-canvas/50 border-border-default"
            >
              <SlidersHorizontal className="w-4 h-4 mr-2" />
              Filters
              {activeFiltersCount > 0 && (
                <Badge
                  variant="default"
                  className="ml-2 h-5 w-5 rounded-full p-0 flex items-center justify-center bg-brand-primary text-white text-xs"
                >
                  {activeFiltersCount}
                </Badge>
              )}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            <DropdownMenuLabel>Filter by</DropdownMenuLabel>
            <DropdownMenuSeparator />

            {/* Verified Only */}
            <DropdownMenuCheckboxItem
              checked={verifiedOnly}
              onCheckedChange={setVerifiedOnly}
            >
              Verified packages only
            </DropdownMenuCheckboxItem>

            {/* Categories, as served: none served, no section */}
            {(categories.length > 0 || categoriesQuery.isError) && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuLabel>Category</DropdownMenuLabel>
              </>
            )}
            {categories.map((category) => (
              <DropdownMenuCheckboxItem
                key={category.id}
                checked={selectedCategory === category.id}
                onCheckedChange={(checked) => {
                  setSelectedCategory(checked ? category.id : undefined);
                }}
              >
                {category.name}
              </DropdownMenuCheckboxItem>
            ))}
            {categoriesQuery.isError && categories.length === 0 && (
              <p className="px-2 py-1.5 text-xs text-muted-foreground">
                Categories could not be loaded
              </p>
            )}

            {activeFiltersCount > 0 && (
              <>
                <DropdownMenuSeparator />
                <Button
                  variant="ghost"
                  className="w-full justify-center text-xs"
                  onClick={handleClearFilters}
                >
                  Clear all filters
                </Button>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* Active Filter Chips */}
      {(selectedCategory !== undefined || verifiedOnly) && (
        <div className="flex flex-wrap gap-2">
          {selectedCategory !== undefined && (
            <Badge
              variant="secondary"
              className="gap-1 cursor-pointer hover:bg-surface-raised"
              onClick={() => setSelectedCategory(undefined)}
            >
              Category:{" "}
              {categories.find((c) => c.id === selectedCategory)?.name ??
                `#${selectedCategory}`}
              <X className="w-3 h-3" />
            </Badge>
          )}
          {verifiedOnly && (
            <Badge
              variant="secondary"
              className="gap-1 cursor-pointer hover:bg-surface-raised"
              onClick={() => setVerifiedOnly(false)}
            >
              Verified only
              <X className="w-3 h-3" />
            </Badge>
          )}
        </div>
      )}
    </div>
  );
}
