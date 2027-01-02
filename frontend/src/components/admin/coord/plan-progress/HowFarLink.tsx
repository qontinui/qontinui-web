import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import { planHref } from "./links";

/** From anything that names a plan to the page that says how far it got. */
export function HowFarLink({
  slug,
  icon,
  ...rest
}: { slug: string; icon?: ReactNode } & Omit<
  ComponentProps<typeof Link>,
  "href" | "children"
>) {
  return (
    <Link {...rest} href={planHref(slug)}>
      {icon}
      How far it got
    </Link>
  );
}
