"use client";

import { Player, type PlayerRef } from "@remotion/player";
import type { Ref } from "react";

import { FILM_SECONDS } from "./chapters";
import { Film } from "./composition";

/**
 * The film in its player. Only `film-stage.tsx` loads it, once someone uses the page, so Remotion and
 * the scenes form their own chunk and never weigh on the page's first load. The controls belong to
 * the stage; the player brings none.
 */
export default function FilmPlayer({
  playerRef,
  tall,
  fps,
  from,
}: {
  playerRef: Ref<PlayerRef>;
  tall: boolean;
  fps: number;
  from: number;
}) {
  return (
    <Player
      ref={playerRef}
      component={Film}
      durationInFrames={Math.round(FILM_SECONDS * fps)}
      fps={fps}
      compositionWidth={tall ? 1080 : 1920}
      compositionHeight={tall ? 1350 : 1080}
      initialFrame={Math.round(from * fps)}
      style={{ width: "100%", height: "100%" }}
      controls={false}
      clickToPlay={false}
      doubleClickToFullscreen={false}
      spaceKeyToPlayOrPause={false}
      browserMediaControlsBehavior={{ mode: "do-nothing" }}
      moveToBeginningWhenEnded={false}
      acknowledgeRemotionLicense
      noSuspense
      overflowVisible
      // The film is silent. Unless the player is told so, it waits for the browser's leave to make
      // sound, which only a click or a key gives: someone who merely scrolls here would never see it play.
      initiallyMuted
      numberOfSharedAudioTags={0}
    />
  );
}
