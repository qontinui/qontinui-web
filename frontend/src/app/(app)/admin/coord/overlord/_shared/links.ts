/** Where the overlord's pages lead: to each other, and to what a record names. */

/** How a link looks that stands in a text. */
export const LINK = "text-foreground underline underline-offset-2";

export const ACTIVITY_PAGE = "/admin/coord/overlord";
export const RULES_PAGE = `${ACTIVITY_PAGE}/rules`;
export const TRAINING_PAGE = `${ACTIVITY_PAGE}/training`;

const withId = (page: string, name: string, id: string) =>
  `${page}?${name}=${encodeURIComponent(id)}`;

/** A decision on the Activity page, which finds an older one only by its session. */
export const decisionHref = (id: string, session: string | null = null) =>
  withId(ACTIVITY_PAGE, "decision", id) +
  (session === null ? "" : `&session=${encodeURIComponent(session)}`);

/** A rule; with a version, also how it read in that version of the rules. */
export const ruleHref = (id: string, version: number | null = null) =>
  withId(RULES_PAGE, "rule", id) +
  (version === null ? "" : `&version=${version}`);

/** The form for a new rule, filled in from a comment. */
export const makeRuleHref = (comment: string) =>
  withId(RULES_PAGE, "add", comment);

/** A comment on the Training page. */
export const commentHref = (id: string) => withId(TRAINING_PAGE, "comment", id);

export const SESSIONS_PAGE = "/sessions";
export const UNFINISHED_PAGE = "/admin/coord/unfinished";

export const sessionHref = (id: string) =>
  `${SESSIONS_PAGE}/${encodeURIComponent(id)}`;

/** A session that coord started, by the id it gave it. */
export const startedHref = (id: string) =>
  `/admin/coord/agents/${encodeURIComponent(id)}`;

export const questionHref = (id: string) =>
  `/admin/coord/questions/${encodeURIComponent(id)}`;

/** A pull request, named as `owner/repo#12`. */
export const pullRequestHref = (named: string) =>
  `https://github.com/${named.replace("#", "/pull/")}`;

/** A note that an agent wrote into coord, by its whole id. */
export const noteHref = (id: string) =>
  withId("/admin/coord/findings", "id", id);
