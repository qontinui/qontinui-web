/**
 * The reasons agents write beside `blocked`, in one plain sentence. Pure (R8).
 *
 * They are free text. Only shapes that recur are known here, each read from
 * its start, and the sentence says no more than the text does. Anything else
 * is `null` and is shown as it was written. Who must act is said only where
 * the text names the operator.
 */

export interface BlockWords {
  /** What it waits for. */
  says: string;
  /** The operator question the text names: the first part of its id. */
  question: string | null;
  /** What is set up to end it, when the text says so. */
  ends: string | null;
}

const short = (repo: string) => repo.split("/").pop() ?? repo;

function listed(names: readonly string[]): string {
  return names.length < 2
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** `runner 17.6d, coord 15.1d; session …`: the names before the figures. */
function heldRepos(inside: string): string[] {
  const names = (inside.split(";")[0] ?? "")
    .split(",")
    .map((part) => /^\s*([\w./-]+)(?: HOLD)? [\d.]+d\s*$/.exec(part)?.[1]);
  // One that cannot be read would be missing from the sentence.
  return names.every((name) => name !== undefined) ? names.map(short) : [];
}

function intake(repos: readonly string[], backlog: boolean): string | null {
  if (repos.length === 0) return null;
  const many = repos.length > 1;
  return `Waits until ${listed(repos)} ${many ? "take" : "takes"} new work again${
    backlog
      ? `: ${many ? "their backlogs are" : "its backlog is"} too long`
      : ""
  }.`;
}

type Shape = [RegExp, (m: RegExpExecArray) => string | null];

const ALSO_ANSWER = "It is also noted as waiting for your answer.";
const ANSWER = "Noted as waiting for your answer to a question.";
export const APPROVAL = "Noted as waiting for your approval.";

/** After the word "HELD". */
const HELD: readonly Shape[] = [
  [/^behind operator question [0-9a-f]{8}/, () => ANSWER],
  [/^behind gate \S+ \(operator_approval\)/, () => APPROVAL],
  [
    /^: repo_intake HOLD( repo_backlog)? \(([^)]*)\)/,
    (m) => intake(heldRepos(m[2] ?? ""), m[1] !== undefined),
  ],
  [
    /^by (?:the )?repo-intake cap \(([^)]*)\)/,
    (m) => intake(heldRepos(m[1] ?? ""), false),
  ],
  [
    /^(?:behind|at [^:]+:) ([\w.-]+(?:\/[\w.-]+)?) repo_intake(?: HOLD( repo_backlog)?(?: [\d.]+d)?)?(?= ?[(;]|$)/,
    (m) => intake([short(m[1] ?? "")], m[2] !== undefined),
  ],
  [
    /^behind ([\w.-]+\/)?([\w.-]+)#(\d+)(?: \(and #(\d+)\))?(?! \(and)(?=\s*(?:$|;|\(session\b|[,.]\s*(?:resume|recheck) gate\b))(?!.*#\d)/i,
    (m) =>
      `Waits for pull request${m[4] ? "s" : ""} ${m[2]} #${m[3]}${m[4] ? ` and #${m[4]}` : ""}.`,
  ],
  [
    /^behind resume gate \S+: coord worktree allocation refused blocking=disk(?: \(free ([\d.]+) ?GB < reserve ([\d.]+) ?GB)?/,
    (m) =>
      `Waits for free disk space.${m[1] ? ` There was ${m[1]} GB, and ${m[2]} GB must stay free.` : ""}`,
  ],
  [
    /^(?:: build worktree allocation refused on disk|behind disk budget)\b/,
    () => "Waits for free disk space.",
  ],
  [
    /^[^;(]*\bdisk ([\d.]+) ?GB free < ([\d.]+) ?GB/,
    (m) =>
      `Waits for free disk space. There was ${m[1]} GB, and it takes ${m[2]} GB.`,
  ],
  [
    /^behind the worktree cap on device \S+, active (\d+) of max (\d+)/,
    (m) =>
      `Waits for room for another working copy on its computer: ${m[1]} were in use, ${m[2]} are allowed.`,
  ],
  [
    /^behind live session \S+ unpushed\b/,
    () => "Waits for another session to push its change.",
  ],
  [
    /^behind ([\w.-]+\/[\w.-]+) lane \S+ batch \d+/,
    (m) => `Waits behind another batch of changes in ${short(m[1] ?? "")}.`,
  ],
];

const OTHER: readonly Shape[] = [
  [
    /^derived: `shipped` withheld by verification_refuted\b/,
    () =>
      "Not counted as shipped: a check found that its result does not hold.",
  ],
  [
    /^waiting (?:on|for) (?:the )?operator question [0-9a-f]{8}[0-9a-f-]*/i,
    () => ANSWER,
  ],
  [
    /^Rust test run: heavy build slot busy$/,
    () => "Waits for a free build slot to run its tests.",
  ],
  [
    /^PR #(\d+) landing on ([\w.-]+) main$/,
    (m) => `Waits until pull request #${m[1]} is on main in ${m[2]}.`,
  ],
  [
    /^(part \d+) landing on ([\w.-]+) main$/,
    (m) => `Waits until ${m[1]} is on main in ${m[2]}.`,
  ],
];

const OVER =
  "(?:expired|closed|cancell?ed|withdrawn|fired|denied|rejected|refused by|cleared|failed|retired|replaced|superseded|consumed)";

function endsText(raw: string): string | null {
  // A gate that is over ends nothing.
  if (
    new RegExp(`\\bgates?\\b[^;]*\\b${OVER}\\b`, "i").test(raw) ||
    new RegExp(`\\b${OVER} (?:\\w+ )?gates?\\b`, "i").test(raw)
  ) {
    return null;
  }
  if (
    /(?<!\bno )\bresume gates? [0-9a-f]{8}[0-9a-f-]*(?=[.,;:]|$| \+| \((?:pr_merged|unit_status|time_elapsed|session|device|due|at|in|on|for|when|after|until)\b)/i.test(
      raw
    )
  ) {
    return "A gate is set to take it up again then.";
  }
  if (
    /(?<!\bno )\brecheck gate [0-9a-f]{8}[0-9a-f-]*(?=[.,;:]|$| \+| \((?:pr_merged|unit_status|time_elapsed|session|device|due|at|in|on|for|when|after|until)\b)/i.test(
      raw
    )
  ) {
    return "A gate is set to look at it again then.";
  }
  return null;
}

/** A text can name a second thing it waits for, after the first. */
const OPERATOR_TOO = /operator|approv|question|\b(?:you|your|human|owner)\b/i;
/** "operator question 6bd95fa5 and aed42b7b": the second has no name. */
const MORE_IDS =
  /\bquestions? [0-9a-f]{8}[0-9a-f-]*\s*(?:,|and|or|&|\+|\/)\s*(?:and )?[0-9a-f]{8}\b/i;
const QUESTION = /\boperator question ([0-9a-f]{8})/gi;
const SETTLED = /\b(?:no|not|closed|answered|withdrawn|settled|resolved)\b/i;

/**
 * What the text says of the operator beside the wait `says` names: nothing, a
 * question that can be looked up, or `null` for what only the text can say.
 */
function beside(
  says: string,
  text: string,
  rest: string
): { says: string; question: string | null } | null {
  const ids = [
    ...new Set([...text.matchAll(QUESTION)].map((m) => m[1] as string)),
  ];
  const own = says === ANSWER || says === APPROVAL;
  // All of the text, less what the sentence or the question accounts for.
  const others = (
    says === APPROVAL ? text.replace("(operator_approval)", "") : text
  ).replace(QUESTION, "");
  if (ids.length > 1 || MORE_IDS.test(text) || OPERATOR_TOO.test(others)) {
    return null;
  }
  const [question = null] = ids;
  if (question === null || own) return { says, question };
  return SETTLED.test(rest)
    ? null
    : { says: `${says} ${ALSO_ANSWER}`, question };
}

/** The first question a text names that is shown as it was written. */
export function questionNamed(raw: string): string | null {
  return /(?<!\bno )\boperator question ([0-9a-f]{8})/i.exec(raw)?.[1] ?? null;
}

/** What `says` waits for besides the operator's answer, or `null`. */
export function besideAnswer(says: string): string | null {
  return says === ANSWER ? null : says.replace(` ${ALSO_ANSWER}`, "");
}

export function blockWords(raw: string): BlockWords | null {
  const text = raw.trim();
  const held = /^held\b\s*/i.exec(text);
  const rest = held ? text.slice(held[0].length) : text;
  for (const [shape, words] of held ? HELD : OTHER) {
    const match = shape.exec(rest);
    const says = match && words(match);
    if (!says) continue;
    const whole = beside(says, text, rest.slice(match[0].length));
    return whole && { ...whole, ends: endsText(text) };
  }
  return null;
}

/** The scanner's own note: it copied the word from the document. */
export function copiedFromPlan(raw: string): boolean {
  return /^plan file status edge: [\w-]+ -> blocked$/.test(raw.trim());
}
