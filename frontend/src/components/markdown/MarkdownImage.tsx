"use client";

/** An image in Markdown, under the rule in `image-source.ts`. */

import { useSyncExternalStore } from "react";
import { isAllowedImageSrc, storageImageOrigins } from "./image-source";

const subscribeToNothing = () => () => {};

export function MarkdownImage({
  src,
  alt,
  title,
  inLink,
}: {
  src: string | undefined;
  alt: string | undefined;
  title: string | undefined;
  /** The image is inside a link, which cannot hold another one. */
  inLink: boolean;
}) {
  // This site written out in full counts as this site. The server does not know
  // its own address, so there, and while hydrating, such an image is a link.
  const site = useSyncExternalStore(
    subscribeToNothing,
    () => window.location.origin,
    () => null
  );
  // react-markdown's URL filter has already emptied unsafe sources
  // (`javascript:`, `data:`), so there may be nothing safe to link to.
  if (!src) return <span>{alt ? `[Image: ${alt}]` : "[Image]"}</span>;
  const origins = storageImageOrigins();
  if (isAllowedImageSrc(src, site ? [site, ...origins] : origins)) {
    // eslint-disable-next-line @next/next/no-img-element -- markdown content, sizes unknown
    return <img src={src} alt={alt ?? ""} title={title} />;
  }
  const label = alt ? `Image: ${alt}` : "External image";
  if (inLink) return <span>{label}</span>;
  return (
    <a href={src} target="_blank" rel="noopener noreferrer nofollow">
      {label}
    </a>
  );
}
