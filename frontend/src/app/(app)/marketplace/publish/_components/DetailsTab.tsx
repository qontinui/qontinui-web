"use client";

import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { usePackageCategories } from "@/hooks/useCodePackages";
import type { PackageLicense } from "@/types/code-packages";
import { LICENSES, type PublishFieldErrors } from "../types";

interface DetailsTabProps {
  name: string;
  /** True once the package exists on the server: its name is then fixed. */
  nameLocked: boolean;
  description: string;
  functionName: string;
  categoryId: number | null;
  tags: string[];
  tagInput: string;
  license: PackageLicense;
  fieldErrors: PublishFieldErrors;
  onNameChange: (value: string) => void;
  onDescriptionChange: (value: string) => void;
  onFunctionNameChange: (value: string) => void;
  onCategoryChange: (value: number | null) => void;
  onTagInputChange: (value: string) => void;
  onAddTag: () => void;
  onRemoveTag: (tag: string) => void;
  onLicenseChange: (value: PackageLicense) => void;
}

/** The Select value for "no category": Radix refuses an empty one. */
const NO_CATEGORY = "none";

/**
 * The rule a filled-in field breaks (an empty field is not nagged at here),
 * and the attributes that tie it to the field with that id.
 */
function fieldError(id: string, value: string, error?: string) {
  if (!value || !error) return { attributes: {}, message: null };
  const errorId = `${id}-error`;
  return {
    attributes: { "aria-invalid": true, "aria-describedby": errorId },
    message: (
      <p id={errorId} className="text-xs text-destructive">
        {error}
      </p>
    ),
  };
}

export function DetailsTab({
  name,
  nameLocked,
  description,
  functionName,
  categoryId,
  tags,
  tagInput,
  license,
  fieldErrors,
  onNameChange,
  onDescriptionChange,
  onFunctionNameChange,
  onCategoryChange,
  onTagInputChange,
  onAddTag,
  onRemoveTag,
  onLicenseChange,
}: DetailsTabProps) {
  const categoriesQuery = usePackageCategories();
  const categories = categoriesQuery.data ?? [];

  const nameError = fieldError("name", name, fieldErrors.name);
  const descriptionError = fieldError(
    "description",
    description,
    fieldErrors.description
  );
  const functionNameError = fieldError(
    "functionName",
    functionName,
    fieldErrors.functionName
  );

  return (
    <div className="space-y-6">
      <Card className="bg-muted/50 border-border">
        <CardHeader>
          <CardTitle>Basic Information</CardTitle>
          <CardDescription>
            Provide essential details about your package
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="name">Package Name *</Label>
            <Input
              id="name"
              placeholder="my-awesome-package"
              value={name}
              onChange={(e) => onNameChange(e.target.value)}
              disabled={nameLocked}
              {...nameError.attributes}
              className="bg-muted border-border"
            />
            {nameLocked ? (
              <p className="text-xs text-muted-foreground">
                This package already exists, so its name is fixed. Publishing
                adds a version to it.
              </p>
            ) : (
              nameError.message
            )}
          </div>

          <div className="space-y-2">
            <Label htmlFor="description">Description *</Label>
            <Textarea
              id="description"
              placeholder="A brief description of what your package does..."
              value={description}
              onChange={(e) => onDescriptionChange(e.target.value)}
              rows={3}
              {...descriptionError.attributes}
              className="bg-muted border-border resize-none"
            />
            {descriptionError.message}
          </div>

          <div className="space-y-2">
            <Label htmlFor="functionName">Function Name *</Label>
            <Input
              id="functionName"
              placeholder="main_function"
              value={functionName}
              onChange={(e) => onFunctionNameChange(e.target.value)}
              {...functionNameError.attributes}
              className="bg-muted border-border"
            />
            <p className="text-xs text-muted-foreground">
              The main function that will be executed when this package is used
            </p>
            {functionNameError.message}
          </div>

          {categories.length > 0 && (
            <div className="space-y-2">
              <Label htmlFor="category">Category</Label>
              <Select
                value={categoryId === null ? NO_CATEGORY : String(categoryId)}
                onValueChange={(v) =>
                  onCategoryChange(v === NO_CATEGORY ? null : Number(v))
                }
              >
                <SelectTrigger id="category" className="bg-muted border-border">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_CATEGORY}>No category</SelectItem>
                  {categories.map((category) => (
                    <SelectItem key={category.id} value={String(category.id)}>
                      {category.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {categoriesQuery.isError && categories.length === 0 && (
            <p className="text-xs text-muted-foreground">
              Categories could not be loaded. You can publish without one.
            </p>
          )}

          <div className="space-y-2">
            <Label htmlFor="tags">Tags</Label>
            <div className="flex gap-2">
              <Input
                id="tags"
                placeholder="Add a tag..."
                value={tagInput}
                onChange={(e) => onTagInputChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    onAddTag();
                  }
                }}
                className="bg-muted border-border"
              />
              <Button type="button" onClick={onAddTag} variant="outline">
                Add
              </Button>
            </div>
            {tags.length > 0 && (
              <div className="flex flex-wrap gap-2 mt-2">
                {tags.map((tag) => (
                  <Badge
                    key={tag}
                    variant="secondary"
                    className="cursor-pointer hover:bg-muted"
                    onClick={() => onRemoveTag(tag)}
                  >
                    {tag} ×
                  </Badge>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-2">
            <Label htmlFor="license">License *</Label>
            <Select
              value={license}
              onValueChange={(v) => onLicenseChange(v as PackageLicense)}
            >
              <SelectTrigger id="license" className="bg-muted border-border">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {LICENSES.map((lic) => (
                  <SelectItem key={lic} value={lic}>
                    {lic}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
