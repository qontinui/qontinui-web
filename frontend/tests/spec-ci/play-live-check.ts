/**
 * What the live check after a deploy makes of `/play`, the game with an off switch.
 *
 * The other public pages are only opened. This one also has to answer 200 and show its heading, because
 * it can be taken away (`PLAY_GAME_OFF`), and because a page that asks for a sign-in throws no error.
 *
 * Neither a switched-off page nor a missing one may roll a deploy back: the rollback would take away
 * everything else that the deploy brought, and would not bring the page back. A missing one does not hold
 * up the signed-in check either, which finds what has to be rolled back. So the run only notes it
 * (`play_missing`), and the last step of the workflow's job ends red for it.
 *
 * Pure (no Playwright import), so it can be unit-tested.
 */

export const PLAY_ROUTE = "/play";
/** The page's main heading, as a visitor reads it. A unit test keeps it equal to the page's own. */
export const PLAY_HEADING = "Can your team keep up?";

/** What one run saw of the page. */
export interface PlaySeen {
  /** The status of `/play`; null when it could not be opened. */
  status: number | null;
  hasHeading: boolean;
  /** Whether `/` links to it; null when `/` could not be read. */
  isLinked: boolean | null;
}
/** What one visit of the page itself saw. */
export type PlayLook = Pick<PlaySeen, "status" | "hasHeading">;
export interface PlayVerdict {
  state: "on" | "off" | "missing";
  why: string;
}

/**
 * Looks at the page, and once more when the first look may have been bad luck: it could not be opened, or
 * it answered 200 and its heading was not there yet.
 */
export async function lookAtPlay(
  look: () => Promise<PlayLook>
): Promise<PlayLook> {
  const first = await look();
  const isDoubtful =
    first.status === null || (first.status === 200 && !first.hasHeading);
  return isDoubtful ? look() : first;
}

export function judgePlay({
  status,
  hasHeading,
  isLinked,
}: PlaySeen): PlayVerdict {
  if (status === 200 && hasHeading) {
    return { state: "on", why: "answers 200 with its heading" };
  }
  if (status === 404 && isLinked === false) {
    return { state: "off", why: "switched off: 404, and / has no link to it" };
  }
  if (status === 404) {
    return {
      state: "missing",
      why: isLinked
        ? "answers 404 while / still links to it"
        : "answers 404, and / could not be read for a link to it",
    };
  }
  return {
    state: "missing",
    why:
      status === null
        ? "could not be opened"
        : `answers ${status} without the heading "${PLAY_HEADING}"`,
  };
}

/**
 * How a run that reached the site ends. Only an error that a page threw is a finding about the deploy (1,
 * rolled back). A missing `/play` goes to the workflow as outputs of the step, and the run ends with 0.
 */
export function endOfSmoke(
  findings: number,
  play: PlayVerdict
): { code: 0 | 1; outputs: string } {
  return {
    code: findings > 0 ? 1 : 0,
    outputs:
      play.state === "missing"
        ? `play_missing=true\nplay_why=${play.why}\n`
        : "",
  };
}
