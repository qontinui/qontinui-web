import type { ReactNode } from "react";
import { CoordAdminOnly } from "@/components/admin/coord/CoordAdminOnly";
import type { Entry } from "../../_rules/_lib/ruleModel";

/**
 * What changes an entry. Only an administrator of the project gets it, and only
 * where coord can change the entry; else `otherwise` stands in its place.
 */
export function IfChangeable({
  entry,
  otherwise = null,
  children,
}: {
  entry: Entry;
  otherwise?: ReactNode;
  children: ReactNode;
}) {
  if (entry.editable) {
    return <CoordAdminOnly fallback={otherwise}>{children}</CoordAdminOnly>;
  }
  return (
    <>
      {otherwise}
      <p>
        This rule is stored as one block of text, so it can only be read here.
      </p>
    </>
  );
}
