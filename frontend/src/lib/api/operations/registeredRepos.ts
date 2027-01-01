/**
 * `GET /operations/repos`: the one reader of its body, and the lookup of a
 * session's repo in it.
 *
 * The reader is strict because "no repos" is an answer these pages act on. A
 * body it cannot read throws, so the caller shows a failed read and never an
 * empty list.
 */

import type {
  RegisteredRepo,
  RegisteredReposResponse,
} from "@/components/sessions/types";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `body` as the repo list, or an `Error` naming `what` and the fault. */
export function parseRegisteredRepos(
  body: unknown,
  what: string
): RegisteredReposResponse {
  const fail = (why: string): never => {
    throw new Error(`${what} answered with an unreadable repo list: ${why}`);
  };
  if (!isRecord(body)) return fail("the body is not an object");
  if (!Array.isArray(body.repos)) return fail("it has no repos array");
  for (const row of body.repos as unknown[]) {
    if (!isRecord(row)) return fail("a row is not an object");
    if (typeof row.repo !== "string" || row.repo === "") {
      return fail("a row has no repo name");
    }
    // Rendered as text by two pages; coord's raw object would crash them.
    if (typeof row.mirror_state !== "string") {
      return fail(`${row.repo} has no mirror_state text`);
    }
  }
  return { repos: body.repos as RegisteredRepo[] };
}

export type RegisteredRepoMatch =
  | { kind: "registered"; repo: RegisteredRepo }
  | { kind: "unregistered" }
  /** A bare name that several registered repos share. */
  | { kind: "ambiguous"; repos: string[] };

/**
 * `repo` in `repos`, ignoring case. A name without an owner matches on the
 * name part, because a session may record its repo either way.
 */
export function matchRegisteredRepo(
  repos: RegisteredRepo[],
  repo: string
): RegisteredRepoMatch {
  const wanted = repo.toLowerCase();
  const matches = repos.filter((r) => {
    const slug = r.repo.toLowerCase();
    return wanted.includes("/")
      ? slug === wanted
      : slug.slice(slug.indexOf("/") + 1) === wanted;
  });
  const [first] = matches;
  if (first === undefined) return { kind: "unregistered" };
  if (matches.length > 1) {
    return { kind: "ambiguous", repos: matches.map((r) => r.repo) };
  }
  return { kind: "registered", repo: first };
}
