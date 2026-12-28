"use client";

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { PackageCodePreview } from "@/components/marketplace/PackageCodePreview";
import { usePackageCategories } from "@/hooks/useCodePackages";

interface PreviewTabProps {
  name: string;
  description: string;
  categoryId: number | null;
  tags: string[];
  code: string;
}

export function PreviewTab({
  name,
  description,
  categoryId,
  tags,
  code,
}: PreviewTabProps) {
  const category = usePackageCategories().data?.find(
    (c) => c.id === categoryId
  );

  return (
    <Card className="bg-muted/50 border-border">
      <CardHeader>
        <CardTitle>Package Preview</CardTitle>
        <CardDescription>
          How your package will appear in the marketplace
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div>
          <h3 className="text-2xl font-bold text-foreground mb-2">
            {name || "Package Name"}
          </h3>
          <p className="text-muted-foreground">
            {description || "Package description"}
          </p>
        </div>

        {(category || tags.length > 0) && (
          <div className="flex flex-wrap gap-2">
            {category && <Badge variant="outline">{category.name}</Badge>}
            {tags.map((tag) => (
              <Badge key={tag} variant="secondary">
                {tag}
              </Badge>
            ))}
          </div>
        )}

        {code && (
          <div>
            <h4 className="font-semibold text-foreground mb-2">Code Preview</h4>
            <PackageCodePreview
              code={code}
              language="python"
              fileName={`${name || "package"}.py`}
              maxHeight="400px"
            />
          </div>
        )}
      </CardContent>
    </Card>
  );
}
