import { LandingFooter, LandingHeader } from "../chrome";
import type { FirstAnswer } from "./first-screen";
import { TEAM_IDS } from "./game";
import { PlayGame } from "./play-game";
import { start } from "./rules";
import { answerText, firstHint, teamMonth, teamMonthShort } from "./words";
import "./play.css";

/**
 * `/play`: a short game in which the visitor's own people build the program that Halvorn orders from us.
 * The server works out the three first answers, so the first screen with its amounts is in the page's
 * HTML. It never sees a visitor's decisions: those stay in the browser.
 */
const FIRST_ANSWERS: readonly FirstAnswer[] = TEAM_IDS.map((id) => ({
  id,
  ...answerText(start(), id),
  month: teamMonth(id),
  monthShort: teamMonthShort(id),
}));

export function PlayPage() {
  return (
    <div className="qn-landing qp-page">
      <LandingHeader current="play" />
      <main className="ql-wrap qp-main">
        <PlayGame answers={FIRST_ANSWERS} hint={firstHint()} />
      </main>
      <LandingFooter />
    </div>
  );
}
