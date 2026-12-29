"use client";

import { useEffect, useRef } from "react";

/**
 * What a runner's "could not be verified" message means, and what to do. The
 * runner links straight here, so `id` is part of an address in the field.
 */
export function RefusedUpdateHelp({
  id,
  ready,
}: {
  id: string;
  /** The panel above has its final height. */
  ready: boolean;
}) {
  const ref = useRef<HTMLElement>(null);

  const settled = useRef(false);

  // The browser scrolled here before the release above had loaded, and that
  // pushed this section down. Once only: a later "Check again" is about the
  // panel above.
  useEffect(() => {
    if (!ready || settled.current) return;
    settled.current = true;
    if (window.location.hash === `#${id}`) {
      ref.current?.scrollIntoView?.();
    }
  }, [id, ready]);

  return (
    <section
      id={id}
      ref={ref}
      className="scroll-mt-24 rounded-xl border border-border bg-card p-6"
    >
      <h2 className="mb-3 text-lg font-semibold text-foreground">
        Your runner said an update could not be verified?
      </h2>
      <div className="space-y-2 text-sm text-muted-foreground">
        <p>
          The runner checks our signature on every update before it installs
          anything. That check did not pass, so it refused the update. Nothing
          on your computer was changed, and the runner you have keeps working.
        </p>
        <p>
          The safe next step is to install the verified version offered on this
          page. If none is offered right now, keep the runner you have and check
          back later. Do not install an update from anywhere this page does not
          link to.
        </p>
      </div>
    </section>
  );
}
