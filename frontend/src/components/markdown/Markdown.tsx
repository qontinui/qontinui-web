/**
 * The one way to render Markdown. Everything else in `src/` is refused a direct
 * import of react-markdown by ESLint (`eslint.config.mjs`), so that no view can
 * miss what is settled here:
 *
 * - Images follow one rule (`image-source.ts`): this site and the known storage
 *   hosts load; any other image becomes a link the reader can choose to open.
 *   A caller cannot replace the `img` component.
 * - NO `rehype-raw`, and no way to pass a rehype plugin: raw HTML in a document
 *   is an injection vector. react-markdown escapes HTML by default.
 *
 * GitHub-flavoured Markdown is on unless a caller passes its own plugins.
 */

import React from "react";
import ReactMarkdown, {
  type Components,
  type ExtraProps,
  type Options,
} from "react-markdown";
import remarkGfm from "remark-gfm";
import { MarkdownImage } from "./MarkdownImage";

export type MarkdownComponents = Omit<Components, "img">;
export type HastElement = NonNullable<ExtraProps["node"]>;

/** Set on an image that is inside a link. */
const IN_LINK = "dataInLink";

interface TreeNode {
  type: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: TreeNode[];
}

/** A README badge is an image inside a link. A link cannot hold another one,
 *  so a refused image there has to know to be text. */
function markImagesInLinks() {
  const visit = (node: TreeNode, inLink: boolean): void => {
    if (inLink && node.tagName === "img" && node.properties) {
      node.properties[IN_LINK] = true;
    }
    for (const child of node.children ?? []) {
      visit(child, inLink || node.tagName === "a");
    }
  };
  return (tree: TreeNode) => visit(tree, false);
}

const REHYPE_PLUGINS: Options["rehypePlugins"] = [markImagesInLinks];
const DEFAULT_REMARK_PLUGINS: Options["remarkPlugins"] = [remarkGfm];

const Image: Components["img"] = ({ src, alt, title, node }) => (
  <MarkdownImage
    src={typeof src === "string" ? src : undefined}
    alt={alt}
    title={title}
    inLink={Boolean(node?.properties?.[IN_LINK])}
  />
);

const IMAGE_ONLY: Components = { img: Image };

export function Markdown({
  children,
  components,
  remarkPlugins = DEFAULT_REMARK_PLUGINS,
}: {
  children: string | null | undefined;
  components?: MarkdownComponents;
  remarkPlugins?: Options["remarkPlugins"];
}) {
  return (
    <ReactMarkdown
      remarkPlugins={remarkPlugins}
      rehypePlugins={REHYPE_PLUGINS}
      // `img` last: the image rule is not a caller's to replace.
      components={components ? { ...components, img: Image } : IMAGE_ONLY}
    >
      {children}
    </ReactMarkdown>
  );
}
