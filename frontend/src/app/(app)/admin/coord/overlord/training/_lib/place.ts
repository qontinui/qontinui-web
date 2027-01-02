/** Where a comment stands: in the address, and on the page. Pure. */

/** The query of the address, so that a reload opens the comment again; null: none. */
export function withComment(search: string, comment: string | null): string {
  const query = new URLSearchParams(search);
  if (comment === null) query.delete("comment");
  else query.set("comment", comment);
  const text = query.toString();
  return text && `?${text}`;
}

/** The id of the element that shows a comment, or the form of a new one. */
export const commentElement = (id: string) => `overlord-comment-${id}`;
