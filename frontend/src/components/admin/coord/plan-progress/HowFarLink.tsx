import Link from "next/link";
import type { ComponentProps } from "react";
import { planHref } from "./links";

/** From anything that names a plan to the page that says how far it got. */
export function HowFarLink({
  slug,
  ...rest
}: { slug: string } & Omit<ComponentProps<typeof Link>, "href" | "children">) {
  return (
    <Link {...rest} href={planHref(slug)}>
      How far it got
    </Link>
  );
}
