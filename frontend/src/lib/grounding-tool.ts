/**
 * Whether the grounding capture tool is on. The routes under
 * `/api/grounding-isolated` ask for no sign-in, so they answer 404 when it is
 * off, and the page `/dev/grounding/capture-host`, which loads them, is empty.
 * The tool's two other pages have the same rule in their own file.
 */
export const GROUNDING_TOOL_ENABLED =
  process.env.NODE_ENV === "development" ||
  process.env.NEXT_PUBLIC_GROUNDING_GALLERY === "true";
