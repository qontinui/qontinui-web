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

/** After the word "HELD". */
const HELD: readonly Shape[] = [
  [
    /^behind operator question [0-9a-f]{8}/,
    () => "Noted as waiting for your answer to a question.",
  ],
  [
    /^behind gate \S+ \(operator_approval\)/,
    () => "Noted as waiting for your approval.",
  ],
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

function endsText(raw: string): string | null {
  // A gate that is over ends nothing.
  if (/\bgates?\b[^;]*\b(?:expired|closed|cancelled|withdrawn)\b/i.test(raw)) {
    return null;
  }
  if (
    /(?<!\bno )\bresume gates? [0-9a-f]{8}[0-9a-f-]*(?=[.,;:]|$| [(+])/i.test(
      raw
    )
  ) {
    return "A gate is set to take it up again then.";
  }
  if (
    /(?<!\bno )\brecheck gate [0-9a-f]{8}[0-9a-f-]*(?=[.,;:]|$| [(+])/i.test(
      raw
    )
  ) {
    return "A gate is set to look at it again then.";
  }
  return null;
}

export function blockWords(raw: string): BlockWords | null {
  const text = raw.trim();
  const held = /^held\b\s*/i.exec(text);
  const rest = held ? text.slice(held[0].length) : text;
  for (const [shape, words] of held ? HELD : OTHER) {
    const match = shape.exec(rest);
    const says = match && words(match);
    if (!says) continue;
    return {
      says,
      question: says.startsWith("Noted as waiting for your")
        ? (/\boperator question ([0-9a-f]{8})/.exec(text)?.[1] ?? null)
        : null,
      ends: endsText(text),
    };
  }
  return null;
}

/** The scanner's own note: it copied the word from the document. */
export function copiedFromPlan(raw: string): boolean {
  return /^plan file status edge: [\w-]+ -> blocked$/.test(raw.trim());
}
