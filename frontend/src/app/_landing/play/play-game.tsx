"use client";

import { FirstScreen, type FirstAnswer } from "./first-screen";
import { PAGE } from "./words";

/** The game in the browser: its first screen, which is in the server's HTML, too. */
export function PlayGame({
  answers,
  hint,
}: {
  answers: readonly FirstAnswer[];
  hint: string;
}) {
  return (
    <div>
      <p className="qp-loading qp-with-script">{PAGE.loading}</p>
      <noscript>
        <p className="qp-loading">{PAGE.noScript}</p>
      </noscript>
      <FirstScreen
        answers={answers}
        hint={hint}
        note=""
        last={null}
        isReady={false}
        onChoose={() => {}}
      />
    </div>
  );
}
