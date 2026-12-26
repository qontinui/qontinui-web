import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CLOSING_AT, FILM_SECONDS, chapterById } from "./chapters";

/** Remotion's player, as far as the stage speaks to it. */
class FakePlayer {
  frame: number;
  playing = false;
  readonly #heard = new Map<string, Set<() => void>>();
  constructor(
    readonly tall: boolean,
    readonly fps: number,
    from: number
  ) {
    this.frame = Math.round(from * fps);
  }
  readonly play = vi.fn(() => {
    this.playing = true;
    this.tell("play");
  });
  readonly pause = vi.fn(() => {
    this.playing = false;
    this.tell("pause");
  });
  readonly seekTo = vi.fn((frame: number) => {
    this.frame = frame;
    this.tell("frameupdate");
  });
  isPlaying = () => this.playing;
  getCurrentFrame = () => this.frame;
  addEventListener = (name: string, listener: () => void) => {
    this.#heard.set(name, (this.#heard.get(name) ?? new Set()).add(listener));
  };
  removeEventListener = (name: string, listener: () => void) =>
    void this.#heard.get(name)?.delete(listener);
  tell = (name: string) =>
    this.#heard.get(name)?.forEach((listener) => listener());
  /** Lets the film run to this moment. */
  reach(seconds: number) {
    this.frame = Math.round(seconds * this.fps);
    act(() => this.tell("frameupdate"));
  }
}

let players: FakePlayer[] = [];
let asked = 0;
interface Props {
  playerRef: (player: FakePlayer | null) => void;
  tall: boolean;
  fps: number;
  from: number;
}
function FakeFilm({ playerRef, tall, fps, from }: Props) {
  useEffect(() => {
    const player = new FakePlayer(tall, fps, from);
    players.push(player);
    playerRef(player);
    return () => playerRef(null);
  }, [playerRef, tall, fps, from]);
  return <div data-testid="player" />;
}
/** Whether the film's chunk can be loaded from now on. */
function chunk(there: boolean) {
  vi.resetModules();
  vi.doMock("./film-player", () => {
    asked++;
    if (!there) throw new Error("Loading chunk failed");
    return { default: FakeFilm };
  });
}

let media = { tall: false, calm: false };
let turned = new Set<() => void>();
/** Reports to the page how much of the picture can be seen; several values are several changes in one call. */
let see: (...shares: number[]) => void = () => {};

beforeEach(() => {
  chunk(true);
  players = [];
  asked = 0;
  media = { tall: false, calm: false };
  turned = new Set();
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query) =>
      ({
        get matches() {
          return query.includes("reduced-motion") ? media.calm : media.tall;
        },
        addEventListener: (_: string, listener: () => void) =>
          turned.add(listener),
        removeEventListener: (_: string, listener: () => void) =>
          turned.delete(listener),
      }) as unknown as MediaQueryList
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(report: (changes: { intersectionRatio: number }[]) => void) {
        see = (...shares) =>
          act(() =>
            report(shares.map((intersectionRatio) => ({ intersectionRatio })))
          );
      }
      observe() {}
      disconnect() {}
    }
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function stage() {
  const { FilmStage } = await import("./film-stage");
  return render(<FilmStage />);
}
const newest = () => players.at(-1) as FakePlayer;
const playerCame = (n = 1) => waitFor(() => expect(players).toHaveLength(n));
const button = (name: string) => screen.getByRole("button", { name });
const slider = () =>
  screen.getByRole<HTMLInputElement>("slider", {
    name: "Position in the film",
  });
const position = () => Number(slider().value);

describe("the film on the page", () => {
  it("is asked for once someone uses the page, and plays by itself when it comes into view", async () => {
    await stage();
    expect(asked).toBe(0);
    fireEvent.scroll(window);
    await playerCame();
    expect(newest().play).not.toHaveBeenCalled();
    see(0.7);
    expect(newest().play).toHaveBeenCalledTimes(1);
    expect(button("Pause")).toBeInTheDocument();
  });

  it("goes by the newest of several changes that are reported at once", async () => {
    await stage();
    fireEvent.scroll(window);
    await playerCame();
    see(0.7, 0);
    expect(newest().playing).toBe(false);
    see(0, 0.7);
    expect(newest().playing).toBe(true);
  });

  it("stops while it cannot be seen, behind another tab too, and goes on afterwards", async () => {
    await stage();
    fireEvent.scroll(window);
    await playerCame();
    see(1);
    const hidden = vi.spyOn(document, "hidden", "get");
    const hide = (now: boolean) => {
      hidden.mockReturnValue(now);
      fireEvent(document, new Event("visibilitychange"));
    };
    hide(true);
    expect(newest().playing).toBe(false);
    hide(false);
    expect(newest().playing).toBe(true);
    see(0.1);
    expect(newest().playing).toBe(false);
  });

  it("stays paused for someone who paused it", async () => {
    await stage();
    fireEvent.scroll(window);
    await playerCame();
    see(1);
    fireEvent.click(button("Pause"));
    see(0);
    see(1);
    expect(newest().playing).toBe(false);
  });

  it("shows a large Play sign on the picture while it stands still, and none while it plays", async () => {
    const { container } = await stage();
    const sign = () => container.querySelector(".ql-film-start");
    expect(sign()).not.toBeNull();
    fireEvent.scroll(window);
    await playerCame();
    see(1);
    expect(sign()).toBeNull();
    fireEvent.click(container.querySelector(".ql-film-picture") as Element);
    expect(newest().playing).toBe(false);
    expect(sign()).not.toBeNull();
    fireEvent.click(sign() as Element);
    expect(newest().playing).toBe(true);
  });

  it("puts the play button in focus for someone who follows a link to the film", async () => {
    const { container } = await stage();
    act(() => container.querySelector<HTMLElement>("#film")?.focus());
    expect(button("Play")).toHaveFocus();
  });

  it("leaves the focus where a press on its ground has put it", async () => {
    const { container } = await stage();
    const film = container.querySelector<HTMLElement>("#film") as HTMLElement;
    fireEvent.pointerDown(film);
    act(() => film.focus());
    expect(film).toHaveFocus();
  });

  it("plays for someone who pressed Play before it was there, with only the controls in view", async () => {
    await stage();
    see(0.2);
    fireEvent.click(button("Play"));
    await playerCame();
    await waitFor(() => expect(newest().playing).toBe(true));
    // Out of view it stops, as always.
    see(0.7);
    see(0);
    expect(newest().playing).toBe(false);
  });

  it("does not start by itself with reduced motion; Play starts it at its beginning, even pressed before it is there", async () => {
    media.calm = true;
    await stage();
    // A bare click, as a screen reader makes it: no pointer, no key.
    fireEvent.click(button("Play"));
    await playerCame();
    see(1);
    expect(newest().seekTo).toHaveBeenLastCalledWith(0);
    expect(newest().playing).toBe(true);
  });

  it("with reduced motion stands on a picture of day 14, its clock on zero", async () => {
    media.calm = true;
    await stage();
    fireEvent.scroll(window);
    await playerCame();
    see(1);
    expect(newest().playing).toBe(false);
    expect(newest().frame / newest().fps).toBeGreaterThan(
      chapterById("day14").from
    );
    expect(position()).toBe(0);
    expect(button("1 Your prompt")).toHaveAttribute("aria-current", "step");
  });

  it("goes on where it was when a phone is turned, in the other cut", async () => {
    media.tall = true;
    await stage();
    fireEvent.scroll(window);
    await playerCame();
    see(1);
    expect(newest()).toMatchObject({ tall: true, fps: 30 });
    newest().reach(36);
    media.tall = false;
    act(() => turned.forEach((listener) => listener()));
    await playerCame(2);
    expect(newest()).toMatchObject({ tall: false, fps: 60 });
    expect(newest().seekTo).toHaveBeenCalledWith(36 * 60);
    expect(newest().playing).toBe(true);
  });

  it("says so when it cannot be loaded, and Play asks for it again", async () => {
    chunk(false);
    await stage();
    fireEvent.scroll(window);
    const message =
      /could not be loaded\. Press Play to try again, or read it below/;
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.queryByTestId("player")).toBeNull();
    chunk(true);
    fireEvent.click(button("Play"));
    await playerCame();
    see(1);
    expect(screen.queryByText(message)).toBeNull();
    expect(newest().playing).toBe(true);
  });

  it("moves five seconds with an arrow key, and not past its ends", async () => {
    await stage();
    fireEvent.scroll(window);
    await playerCame();
    fireEvent.keyDown(slider(), { key: "ArrowLeft" });
    expect(position()).toBe(0);
    fireEvent.keyDown(slider(), { key: "ArrowRight" });
    expect(newest().seekTo).toHaveBeenLastCalledWith(5 * 60);
    expect(slider()).toHaveAttribute("aria-valuetext", "0:05, Your prompt");
    fireEvent.change(slider(), { target: { value: String(FILM_SECONDS) } });
    fireEvent.keyDown(slider(), { key: "ArrowUp" });
    expect(position()).toBeCloseTo(FILM_SECONDS, 1);
  });

  it("goes to a chapter and plays it", async () => {
    await stage();
    fireEvent.scroll(window);
    await playerCame();
    see(1);
    fireEvent.click(button("4 First report"));
    const { from } = chapterById("report");
    expect(newest().frame / newest().fps).toBeCloseTo(from, 1);
    expect(newest().playing).toBe(true);
    expect(button("4 First report")).toHaveAttribute("aria-current", "step");
  });

  it("puts the way to sign up on its closing words, and offers to play again at the end", async () => {
    await stage();
    fireEvent.scroll(window);
    await playerCame();
    see(1);
    newest().reach(CLOSING_AT - 1);
    expect(screen.queryByRole("link", { name: "Start a project" })).toBeNull();
    newest().reach(CLOSING_AT + 1.5);
    expect(
      screen.getByRole("link", { name: "Start a project" })
    ).toHaveAttribute("href", "/signup");
    expect(
      screen.getByRole("link", { name: "Try the example" })
    ).toHaveAttribute("href", "#try");
    act(() => newest().tell("ended"));
    fireEvent.click(button("Watch again"));
    expect(newest().seekTo).toHaveBeenLastCalledWith(0);
    expect(newest().playing).toBe(true);
  });
});
