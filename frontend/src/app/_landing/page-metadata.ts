import type { Metadata, ResolvingMetadata } from "next";

/**
 * What search results and link previews say about `/work` and `/signup`.
 *
 * A page's own `openGraph` and `twitter` replace the ones it inherits, card image included, and the image
 * files lie in the root segment (`app/opengraph-image.tsx`, `app/twitter-image.tsx`), which only `/`
 * shares. So these pages take the image over by hand.
 */
export const pageMetadata =
  (title: string, description: string) =>
  async (_props: unknown, parent: ResolvingMetadata): Promise<Metadata> => {
    const { openGraph, twitter } = await parent;
    return {
      title,
      description,
      openGraph: {
        title,
        description,
        siteName: "Qontinui",
        type: "website",
        images: openGraph?.images,
      },
      twitter: {
        card: "summary_large_image",
        title,
        description,
        images: twitter?.images,
      },
    };
  };
