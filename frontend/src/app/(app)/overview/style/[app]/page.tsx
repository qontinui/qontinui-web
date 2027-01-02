"use client";

/** Project Overview — the style of one product, by the id the list gave it. */

import { useParams } from "next/navigation";
import { LoadFailure } from "@/components/overview/LoadFailure";
import { useOverviewProject } from "../../_hooks/useOverviewProject";
import { ProductStyle } from "../_components/ProductStyle";

export default function StyleProductPage() {
  // An id holds no sign that an address would spell differently.
  const { app } = useParams<{ app: string }>();
  const { tenantsError, unresolved } = useOverviewProject();
  if (tenantsError)
    return (
      <LoadFailure
        what={unresolved}
        message={tenantsError}
        uiBridgeId="overview.style-product.tenants.error"
      />
    );
  return <ProductStyle appId={app} withList />;
}
