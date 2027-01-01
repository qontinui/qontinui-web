"use client";

import type { PlayerRef } from "@remotion/player";
import { Maximize, Minimize, Pause, Play, RotateCcw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { SignupLink } from "../chrome";
import {
  CHAPTERS,
  CLOSING_AT,
  FILM_LENGTH,
  FILM_SECONDS,
  chapterAt,
  chapterById,
  timeText,
} from "./chapters";
import { duskAt } from "./days";
import type LoadedPlayer from "./film-player";
import "./film-stage.css";

/**
 * The film on the page: the blueprint ground it plays on, the picture, and its controls.
 *
 * The player (Remotion and the scenes) is a separate chunk, asked for once the visitor starts to use
 * the page; until then a still of the first frame stands in its place, and it stays there when the
 * chunk cannot be loaded. The film starts by itself when it comes into view, pauses when it leaves, and
 * never starts by itself for someone who asked for less motion or pressed pause. The picture is hidden
 * from assistive technology: the same story is on the page as text (`FilmInWords`).
 */

/** The portrait cut, for phones held upright. */
const TALL = "(max-width: 860px) and (orientation: portrait)";
/** The frame the still was taken from; the player opens on it, so the change cannot be seen. */
const STILL_AT = 0.9;
/** For someone who will not see it move by itself: the customer's page on day 14. */
const CALM_STILL_AT = chapterById("day14").from + 1.2;
/** When the page's buttons join the film's closing words. */
const BUTTONS_AT = CLOSING_AT + 0.9;

/** Seconds an arrow key moves the film. */
const NUDGE: Readonly<Record<string, number>> = {
  ArrowRight: 5,
  ArrowUp: 5,
  ArrowLeft: -5,
  ArrowDown: -5,
};

/** The first of these shows that someone is using the page. A screen reader's press can be a bare click. */
const WAKE = [
  "pointermove",
  "pointerdown",
  "touchstart",
  "wheel",
  "scroll",
  "keydown",
  "click",
] as const;

export function FilmStage() {
  const stageRef = useRef<HTMLElement>(null);
  const pictureRef = useRef<HTMLDivElement>(null);
  const rangeRef = useRef<HTMLInputElement>(null);
  const timeRef = useRef<HTMLSpanElement>(null);
  /** What the clock says now, for the eye and for a screen reader. */
  const spokenRef = useRef("");
  const [FilmPlayer, setFilmPlayer] = useState<typeof LoadedPlayer | null>(
    null
  );
  const [missing, setMissing] = useState(false);
  const [player, setPlayer] = useState<PlayerRef | null>(null);
  const [cut, setCut] = useState<{ tall: boolean; calm: boolean } | null>(null);
  const [playing, setPlaying] = useState(false);
  const [ended, setEnded] = useState(false);
  const [closing, setClosing] = useState(false);
  const [chapterId, setChapterId] = useState(CHAPTERS[0]?.id);
  const [seen, setSeen] = useState(false);
  const [canFill, setCanFill] = useState(false);
  const [filled, setFilled] = useState(false);
  const [away, setAway] = useState(false);
  /** The visitor's own wish: set by the play button, null until they touch it. */
  const wish = useRef<boolean | null>(null);
  const started = useRef(false);
  const early = useRef(false);
  /** Where the film stands, for a player that comes later: the first one, or the other cut after the phone was turned. */
  const place = useRef(0);
  const fps = cut?.tall ? 30 : 60;

  useEffect(() => {
    // iPhones have no full screen for anything but a video element.
    setCanFill(document.fullscreenEnabled === true);
    const change = () => {
      setFilled(Boolean(document.fullscreenElement));
      setAway(document.hidden);
    };
    document.addEventListener("fullscreenchange", change);
    document.addEventListener("visibilitychange", change);
    return () => {
      document.removeEventListener("fullscreenchange", change);
      document.removeEventListener("visibilitychange", change);
    };
  }, []);

  const load = useCallback(() => {
    setMissing(false);
    import("./film-player").then(
      (chunk) => setFilmPlayer(() => chunk.default),
      () => setMissing(true)
    );
  }, []);

  // Ask for the player once someone is using the page.
  useEffect(() => {
    const wake = () => {
      stop();
      load();
      setCut({
        tall: window.matchMedia(TALL).matches,
        calm: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
      });
    };
    const stop = () =>
      WAKE.forEach((name) => window.removeEventListener(name, wake, true));
    WAKE.forEach((name) =>
      window.addEventListener(name, wake, { capture: true, passive: true })
    );
    if (window.scrollY > 4) wake();
    return stop;
  }, [load]);

  // Turning a phone changes the cut.
  useEffect(() => {
    if (!cut) return;
    const query = window.matchMedia(TALL);
    const change = () =>
      setCut((now) => (now ? { ...now, tall: query.matches } : now));
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }, [cut]);

  useEffect(() => {
    const picture = pictureRef.current;
    if (!picture) return;
    // On a busy page several changes come in one call, the newest last.
    const observer = new IntersectionObserver(
      (changes) => setSeen((changes.at(-1)?.intersectionRatio ?? 0) > 0.55),
      { threshold: [0, 0.55, 0.6] }
    );
    observer.observe(picture);
    return () => observer.disconnect();
  }, []);

  const show = useCallback((seconds: number) => {
    place.current = seconds;
    const chapter = chapterAt(seconds);
    setChapterId(chapter.id);
    setClosing(seconds >= BUTTONS_AT);
    const dusk = duskAt(seconds);
    stageRef.current?.style.setProperty(
      "--dusk",
      `${(dusk * 100).toFixed(1)}%`
    );
    stageRef.current?.style.setProperty(
      "--twilight",
      `${(4 * dusk * (1 - dusk) * 62).toFixed(1)}%`
    );
    const range = rangeRef.current;
    if (range) {
      range.value = seconds.toFixed(1);
      range.style.setProperty("--played", (seconds / FILM_SECONDS).toFixed(3));
    }
    // This runs on every frame; the words change once a second.
    const spoken = `${timeText(seconds)}, ${chapter.title}`;
    if (spoken === spokenRef.current) return;
    spokenRef.current = spoken;
    range?.setAttribute("aria-valuetext", spoken);
    if (timeRef.current) timeRef.current.textContent = timeText(seconds);
  }, []);

  useEffect(() => {
    if (!player) return;
    if (started.current) player.seekTo(Math.round(place.current * fps));
    setPlaying(player.isPlaying());
    // Until it has played, the film stands on a chosen still, and its clock on zero.
    const onFrame = () =>
      started.current && show(player.getCurrentFrame() / fps);
    const onPlay = () => {
      setPlaying(true);
      setEnded(false);
    };
    const onPause = () => setPlaying(false);
    const onEnded = () => {
      setPlaying(false);
      setEnded(true);
    };
    player.addEventListener("frameupdate", onFrame);
    player.addEventListener("play", onPlay);
    player.addEventListener("pause", onPause);
    player.addEventListener("ended", onEnded);
    onFrame();
    return () => {
      player.removeEventListener("frameupdate", onFrame);
      player.removeEventListener("play", onPlay);
      player.removeEventListener("pause", onPause);
      player.removeEventListener("ended", onEnded);
    };
  }, [player, fps, show]);

  // Play while it can be seen, unless the visitor decided otherwise.
  const visible = seen && !away;
  useEffect(() => {
    if (!player || !cut || ended) return;
    // Pressed before the player was there: it starts now, wherever the picture stands.
    if (early.current) {
      early.current = false;
      started.current = true;
      player.play();
      return;
    }
    const want = wish.current ?? !cut.calm;
    if (visible && want) {
      started.current = true;
      player.play();
    } else if (!visible && started.current) {
      player.pause();
    }
  }, [player, cut, visible, ended]);

  // `#film` is this section. Whoever follows a link here gets the play button in focus; a press on the
  // section's ground also puts the focus on it, and leaves it there.
  const pressed = useRef(-Infinity);
  const toControls = () =>
    stageRef.current?.querySelector("button")?.focus({ preventScroll: true });
  useEffect(() => {
    if (document.activeElement === stageRef.current) toControls();
  }, []);

  const toggle = () => {
    if (missing) load();
    wish.current = !playing;
    if (playing) {
      player?.pause();
      return;
    }
    early.current = !player;
    if (ended || (cut?.calm && !started.current)) seek(0);
    started.current = true;
    player?.play();
  };
  const seek = (seconds: number) => {
    started.current = true;
    setEnded(false);
    player?.seekTo(Math.round(seconds * fps));
    show(seconds);
  };
  const jump = (seconds: number) => {
    seek(seconds + 0.02);
    wish.current = true;
    early.current = !player;
    player?.play();
  };
  const leaveFullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  };
  const fullscreen = () => {
    if (document.fullscreenElement) leaveFullscreen();
    else stageRef.current?.requestFullscreen?.()?.catch(() => {}); // The browser may refuse; the film goes on in the page.
  };

  const PlayIcon = ended ? RotateCcw : playing ? Pause : Play;
  const now = CHAPTERS.findIndex(({ id }) => id === chapterId);
  return (
    <section
      className="ql-film"
      id="film"
      ref={stageRef}
      tabIndex={-1}
      onPointerDown={(event) => (pressed.current = event.timeStamp)}
      onFocus={(event) => {
        if (
          event.target === event.currentTarget &&
          event.timeStamp - pressed.current > 1000
        )
          toControls();
      }}
      data-playing={playing || undefined}
      aria-labelledby="ql-film-title"
    >
      <h2 className="ql-visually-hidden" id="ql-film-title">
        An example project, day by day
      </h2>
      <div
        className="ql-film-picture"
        ref={pictureRef}
        onClick={toggle}
        aria-hidden="true"
      >
        <picture>
          <source media={TALL} srcSet="/landing/film-still-tall.webp" />
          <img
            src="/landing/film-still.webp"
            alt=""
            loading="lazy"
            decoding="async"
            hidden={player !== null}
          />
        </picture>
        {cut && FilmPlayer ? (
          // Its style changes on every frame, and the UI Bridge reads the layout for each change on the page
          // that does not carry this mark. There is nothing in here to register: all controls are below.
          <div className="ql-film-player" data-ui-bridge-inspector="">
            <FilmPlayer
              key={cut.tall ? "tall" : "wide"}
              playerRef={setPlayer}
              tall={cut.tall}
              fps={fps}
              from={cut.calm ? CALM_STILL_AT : STILL_AT}
            />
          </div>
        ) : null}
        {playing || ended || closing || missing ? null : (
          <span className="ql-film-start">
            <Play />
          </span>
        )}
      </div>
      <p className="ql-film-missing" role="status">
        {missing ? (
          <span>
            The film could not be loaded. Press Play to try again, or read it
            below.
          </span>
        ) : null}
      </p>
      {closing ? (
        <div className="ql-film-closing">
          <div>
            <SignupLink
              className="ql-btn ql-btn-primary"
              id="landing-film-start-project"
            >
              Start a project
            </SignupLink>
            <a
              className="ql-btn ql-btn-plain"
              href="#try"
              onClick={leaveFullscreen}
              data-ui-bridge-id="landing-film-try"
            >
              Try the example
            </a>
          </div>
        </div>
      ) : null}
      <div className="ql-film-controls" role="group" aria-label="Film controls">
        <button
          type="button"
          className="ql-film-play"
          onClick={toggle}
          data-ui-bridge-id="landing-film-play"
        >
          <PlayIcon aria-hidden="true" />
          <span>{ended ? "Watch again" : playing ? "Pause" : "Play"}</span>
        </button>
        <div className="ql-film-track">
          <div className="ql-film-scrub">
            <span className="ql-film-segments" aria-hidden="true">
              {CHAPTERS.map((chapter) => (
                <i key={chapter.id} style={{ flexGrow: chapter.seconds }} />
              ))}
            </span>
            <input
              ref={rangeRef}
              type="range"
              min={0}
              max={FILM_SECONDS}
              step={0.1}
              defaultValue={0}
              aria-label="Position in the film"
              onChange={(event) => seek(Number(event.currentTarget.value))}
              onKeyDown={(event) => {
                const by = NUDGE[event.key];
                if (by === undefined) return;
                event.preventDefault();
                seek(
                  Math.min(
                    FILM_SECONDS,
                    Math.max(0, Number(event.currentTarget.value) + by)
                  )
                );
              }}
              data-ui-bridge-id="landing-film-position"
            />
          </div>
          <ol className="ql-film-chapters">
            {CHAPTERS.map((chapter, i) => (
              <li key={chapter.id} style={{ flexGrow: chapter.seconds }}>
                <button
                  type="button"
                  onClick={() => jump(chapter.from)}
                  aria-current={i === now ? "step" : undefined}
                >
                  <b>{i + 1}</b> <span>{chapter.title}</span>
                </button>
              </li>
            ))}
          </ol>
        </div>
        <span className="ql-film-time">
          <b aria-hidden="true">{CHAPTERS[now]?.title}</b>
          <span>
            <span ref={timeRef}>0:00</span> / {FILM_LENGTH}
          </span>
        </span>
        {canFill ? (
          <button
            type="button"
            className="ql-film-full"
            onClick={fullscreen}
            aria-label={filled ? "Leave full screen" : "Full screen"}
          >
            {filled ? (
              <Minimize aria-hidden="true" />
            ) : (
              <Maximize aria-hidden="true" />
            )}
          </button>
        ) : null}
      </div>
      <p className="ql-film-note">
        An example project. The company, the people and the days are invented.
        The price is ours, for businesses only: an estimate, plus VAT, with our
        own time, the AI models and the computers we use in it; running the
        program afterwards is extra. We have not finished a project at this
        price yet. Some of what you see is still being built.
      </p>
    </section>
  );
}
