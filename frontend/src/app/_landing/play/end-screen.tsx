import { useId, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";

import { BuiltPicture } from "../built-picture";
import { External } from "../chrome";
import { NEW_FINISH_DAY } from "../film/project";
import { HalvornBill, YourBill } from "./bill";
import {
  BEST,
  LAST_DAY,
  differences,
  nextStop,
  replay,
  type Decisions,
} from "./game";
import type { PlayState } from "./play-state";
import {
  BUTTONS,
  DECIDES_TITLE,
  FIRST,
  LEFT_OUT,
  LINK_COPIED,
  NOT_A_FORECAST,
  ORDER_NOTE,
  OUR_PRICE,
  REAL_WORK,
  STILL_BUILT,
  WHY_NO_TEAM,
  adviceText,
  backToDay,
  bestGameText,
  betterButton,
  copyYourself,
  decidesTexts,
  decisionsText,
  perDayTexts,
  resultLines,
  scoreText,
  shownGameText,
  whereDaysWentText,
} from "./words";

/** Closed at first; what is in it is worked out when somebody opens it. */
function Fold({
  title,
  children,
}: {
  title: string;
  children: () => ReactNode;
}) {
  const [wasOpened, setOpened] = useState(false);
  return (
    <details onToggle={() => setOpened(true)}>
      <summary>{title}</summary>
      {wasOpened ? children() : null}
    </details>
  );
}

const { pizzeria, portal } = REAL_WORK.products;
/** The screens of `/work`, with one sentence each. */
const Products = () => (
  <div className="qp-products">
    <figure>
      <BuiltPicture
        wide="/landing/portofino-desktop.webp"
        phone="/landing/portofino-phone-menu.webp"
        alt={pizzeria.picture}
      />
      <figcaption>
        <b>{pizzeria.name}</b> {pizzeria.text}{" "}
        <External href={pizzeria.link.url}>{pizzeria.link.text}</External>
      </figcaption>
    </figure>
    <figure>
      <BuiltPicture
        wide="/landing/b2b-hero.webp"
        phone="/landing/b2b-phone.webp"
        alt={portal.picture}
      />
      <figcaption>
        <b>{portal.name}</b> {portal.text}
      </figcaption>
    </figure>
  </div>
);

/** One other game, in words, and the button that shows it. */
function Suggestion({
  text,
  game,
  onShow,
}: {
  text: string;
  /** Left out where there is no other game to show. */
  game: Decisions | null;
  onShow: (game: Decisions) => void;
}) {
  const id = useId();
  return (
    <div>
      <p id={id}>{text}</p>
      {game ? (
        <button
          type="button"
          className="qp-link"
          aria-describedby={id}
          onClick={() => onShow(game)}
        >
          {BUTTONS.showGame}
        </button>
      ) : null}
    </div>
  );
}
function Better({
  decisions,
  onShow,
}: {
  decisions: Decisions;
  onShow: (game: Decisions) => void;
}) {
  const advice = useMemo(() => adviceText(decisions), [decisions]);
  return (
    <>
      <Suggestion
        text={advice.text}
        game={advice.game?.decisions ?? null}
        onShow={onShow}
      />
      <Suggestion
        text={bestGameText()}
        game={differences(BEST, decisions) > 0 ? BEST : null}
        onShow={onShow}
      />
    </>
  );
}

/** Copies the page's bare address: nothing of the game, and nothing that somebody else added to it. */
function CopyLink({ onSpeak }: { onSpeak: (text: string) => void }) {
  const [told, setTold] = useState("");
  const copy = async () => {
    const address = `${window.location.origin}${window.location.pathname}`;
    let text = LINK_COPIED;
    try {
      await navigator.clipboard.writeText(address);
    } catch {
      // Refused, or there is no clipboard: then the address stands there.
      text = copyYourself(address);
    }
    setTold(text);
    onSpeak(text);
  };
  return (
    <>
      <button type="button" className="qp-link" onClick={() => void copy()}>
        {BUTTONS.copy}
      </button>
      {told ? <p className="qp-copied">{told}</p> : null}
    </>
  );
}

function Reasons({ game }: { game: Decisions }) {
  const decides = useMemo(() => decidesTexts(game), [game]);
  return (
    <>
      <section>
        <h2>{WHY_NO_TEAM.title}</h2>
        {WHY_NO_TEAM.texts.map((text) => (
          <p key={text}>{text}</p>
        ))}
      </section>
      <section>
        <h2>{DECIDES_TITLE}</h2>
        <ul>
          {decides.map(({ first, rest }) => (
            <li key={first}>
              <b>{first}</b> {rest}
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

export function EndScreen({
  state,
  onUndo,
  onAgain,
  onShow,
  onSpeak,
}: {
  state: PlayState;
  onUndo: () => void;
  onAgain: () => void;
  /** Shows a game that the player did not play, or with null their own again. */
  onShow: (game: Decisions | null) => void;
  onSpeak: (text: string) => void;
}) {
  const { decisions: own, before, shown } = state;
  const game = shown ?? own;
  const end = useMemo(() => replay(game), [game]);
  /** After "Skip to the end" the way back leads to the stop at which the player was. */
  const backTo = useMemo(
    () => (before ? nextStop(before.decisions) : null),
    [before]
  );
  const perDay = perDayTexts(end);
  const ownGame = (
    <button type="button" className="qp-link" onClick={() => onShow(null)}>
      {BUTTONS.ownGame}
    </button>
  );
  return (
    <div className="qp-end">
      {shown ? (
        <div className="qp-shown">
          <p className="qp-bold">{shownGameText(own, shown)}</p>
          {ownGame}
        </div>
      ) : null}
      <h1 tabIndex={-1}>
        {resultLines(end).map((line) => (
          <span key={line}>{line} </span>
        ))}
      </h1>
      <p className="qp-bold">{perDay.bold}</p>
      <p>{perDay.rest}</p>
      <p>{OUR_PRICE}</p>
      <p>{STILL_BUILT}</p>
      <section>
        <h2>{REAL_WORK.title}</h2>
        <p>{REAL_WORK.text}</p>
        <Fold title={BUTTONS.products}>{() => <Products />}</Fold>
      </section>
      <div className="qp-order">
        <Link className="ql-btn ql-btn-primary" href="/#start">
          {BUTTONS.order}
        </Link>
        <p>{ORDER_NOTE}</p>
      </div>
      <div className="qp-bills">
        <section>
          <h2 className="qp-h">{FIRST.halvorn.name}</h2>
          <HalvornBill />
        </section>
        <section>
          <h2 className="qp-y">{FIRST.you.name}</h2>
          <YourBill s={end} />
        </section>
      </div>
      <p className="qp-bold">{scoreText(game, { isOwnGame: !shown })}</p>
      <p>{LEFT_OUT}</p>
      <p>{NOT_A_FORECAST}</p>
      <div className="qp-more">
        <button type="button" className="qp-link" onClick={onAgain}>
          {BUTTONS.again}
        </button>
        {shown ? (
          ownGame
        ) : (
          <button type="button" className="qp-link" onClick={onUndo}>
            {backTo === null ? BUTTONS.undo : backToDay(backTo)}
          </button>
        )}
        <CopyLink onSpeak={onSpeak} />
      </div>
      <Reasons game={game} />
      <div className="qp-folds">
        <Fold
          title={betterButton((end.finishedOn ?? LAST_DAY) > NEW_FINISH_DAY)}
        >
          {() => <Better decisions={game} onShow={onShow} />}
        </Fold>
        <Fold title={BUTTONS.whereDaysWent}>
          {() => (
            <>
              <p>{whereDaysWentText(end)}</p>
              <p>{decisionsText(game, end)}</p>
            </>
          )}
        </Fold>
      </div>
    </div>
  );
}
