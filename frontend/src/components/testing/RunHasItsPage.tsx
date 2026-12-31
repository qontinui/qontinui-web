"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * Stands in place of a page for integration tests whose address names a run
 * (`?run=`), as addresses did before: it sends the reader on to the run's page.
 */
export function RunHasItsPage({ href }: { href: string }) {
  const router = useRouter();
  useEffect(() => router.replace(href), [router, href]);
  return (
    <p role="status" className="py-12 text-center text-text-muted">
      Loading…
    </p>
  );
}
