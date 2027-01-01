/**
 * What the live check after a deploy makes of `/play`, the game with an off switch.
 *
 * The other public pages are only opened. This one also has to answer 200 and show its heading, because
 * it can be taken away (`PLAY_GAME_OFF`), and because a page that asks for a sign-in throws no error.
 *
 * Neither a switched-off page nor a missing one may roll a deploy back: the rollback would take away
 * everything else that the deploy brought, and would not bring the page back. So a page that is missing
 * ends the run red with exit code 2, which the workflow reports without a rollback.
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
export interface PlayVerdict {
  state: "on" | "off" | "missing";
  why: string;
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
 * The exit code of a run that reached the site. An error that any page threw decides first: it is a
 * finding about the deploy (1, rolled back), whatever `/play` does.
 */
export function smokeExitCode(findings: number, play: PlayVerdict): 0 | 1 | 2 {
  if (findings > 0) return 1;
  return play.state === "missing" ? 2 : 0;
}
