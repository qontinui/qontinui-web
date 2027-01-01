/**
 * Plays the game at `/play` in a browser, and measures what it shows. The tests are in
 * `pages/play.spec.ts`.
 *
 * The page's own time is simulated (`page.clock`): it stands still unless `pass` moves it, so a game
 * of 300 days needs seconds, and every press happens at a known moment.
 */

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

import {
  expect,
  type BrowserContext,
  type Locator,
  type Page,
} from "@playwright/test";

import type { GamesRecord } from "../../../src/app/_landing/play/fixtures/record";
import type { Choice, Decisions } from "../../../src/app/_landing/play/game";
import {
  BUTTONS,
  DESK_LABEL,
  LEAVE,
  OWN_FIGURES,
  titleOf,
} from "../../../src/app/_landing/play/words";

export const KEY = "qontinui:play";
/** A press counts for nothing for 400 ms after a new screen. */
const QUIET = 450;
/** One day of the running clock. */
export const DAY = 280;
/** The page's header stays over the page. */
export const HEADER = 65;

export interface Size {
  width: number;
  height: number;
}
export const PHONE: Size = { width: 360, height: 740 };
export const SMALLEST: Size = { width: 320, height: 568 };
export const LAPTOP: Size = { width: 1280, height: 800 };
export const DESKTOP: Size = { width: 1920, height: 1080 };
export const SIZES = [PHONE, SMALLEST, LAPTOP, DESKTOP] as const;
export const nameOf = ({ width, height }: Size) => `${width}x${height}`;
/** From this width on both companies stand side by side. */
export const isWide = ({ width }: Size) => width >= 900;

/** What the calculation gives for every game, written by `write-games.ts`. */
export const RECORD = JSON.parse(
  readFileSync(
    join(__dirname, "../../../src/app/_landing/play/fixtures/games.json"),
    "utf8"
  )
) as GamesRecord;

/** "0 four | 14 take:developer | 42 -" as a list of decisions. */
export const gameOf = (key: string): Decisions =>
  key.split(" | ").map((decision) => {
    const [day, choices = "-"] = decision.split(" ");
    return [
      Number(day),
      choices === "-" ? [] : (choices.split("+") as Choice[]),
    ] as const;
  });

/** Dollars as the page writes them: in tens. */
export const dollars = (amount: number) =>
  `$${(Math.round(amount / 10) * 10).toLocaleString("en-US")}`;

// ---- time

/** Lets the page's time pass. */
export const pass = (page: Page, ms: number) => page.clock.runFor(ms);
/** Until a press counts again. */
export const settle = (page: Page) => pass(page, QUIET);

// ---- analytics

/** The scripts of the two analytics services that the page loads. */
const GOOGLE_SCRIPT = "https://www.googletagmanager.com/gtag/js*";
const VERCEL_SCRIPT = "**/_vercel/insights/script.js";
/** Keeps both services out of a test: what is played here is no visit. */
export async function withoutAnalytics(context: BrowserContext) {
  for (const script of [GOOGLE_SCRIPT, VERCEL_SCRIPT]) {
    await context.route(script, (route) =>
      route.fulfill({ contentType: "text/javascript", body: "" })
    );
  }
}

/** One message to an analytics service: to whom, and everything in it. */
export interface Hit {
  to: "google" | "vercel";
  text: string;
}
/**
 * In place of both services' scripts, one that tells everything it can learn: what the page hands over
 * to them, and, at every step of the browser's history, every change of the title, every press and the
 * end of the visit, the page's address and title. None of it leaves this computer.
 */
export async function recordAnalytics(context: BrowserContext): Promise<Hit[]> {
  const hits: Hit[] = [];
  const listen = (to: string, queue: string) => `(() => {
    const send = (what, more) => fetch("/__hit/${to}", { method: "POST", keepalive: true, body: JSON.stringify(
      { what, more, address: location.href, title: document.title, from: document.referrer }) });
    const given = (one) => send("given", "length" in one ? Array.from(one) : [one]);
    const queue = (window.${queue} = window.${queue} || []);
    const push = queue.push.bind(queue);
    queue.push = (...all) => { all.forEach((one) => given(one)); return push(...all); };
    Array.from(queue).forEach((one) => given(one));
    for (const step of ["pushState", "replaceState"]) {
      const go = history[step].bind(history);
      history[step] = (...all) => { const done = go(...all); send(step); return done; };
    }
    new MutationObserver(() => send("title")).observe(document.head, { childList: true, subtree: true, characterData: true });
    addEventListener("click", (event) => send("click", event.target.closest("a")?.href ?? null), true);
    addEventListener("pagehide", () => send("pagehide"));
  })()`;
  for (const [script, to, queue] of [
    [GOOGLE_SCRIPT, "google", "dataLayer"],
    [VERCEL_SCRIPT, "vercel", "vaq"],
  ] as const) {
    await context.route(script, (route) =>
      route.fulfill({
        contentType: "text/javascript",
        body: listen(to, queue),
      })
    );
    await context.route(`**/__hit/${to}`, (route) => {
      hits.push({ to, text: route.request().postData() ?? "" });
      return route.fulfill({ status: 204 });
    });
  }
  return hits;
}

// ---- opening the page

export interface Opening {
  size?: Size;
  /** A game that this tab has kept. */
  kept?: Decisions;
}
/** Opens the page, and stops its time once its script has started. */
export async function open(page: Page, { size = PHONE, kept }: Opening = {}) {
  await page.setViewportSize(size);
  if (kept) {
    await page.addInitScript(
      ({ key, value }) => {
        if (sessionStorage.getItem(key) === null) {
          sessionStorage.setItem(key, value);
        }
      },
      {
        key: KEY,
        value: JSON.stringify({ version: RECORD.version, decisions: kept }),
      }
    );
  }
  // From now on, and not much later, so that a session still holds for whoever is signed in.
  const now = new Date();
  await page.clock.install({ time: now });
  await page.goto("/play");
  await ready(page);
  await page.clock.pauseAt(new Date(now.getTime() + 60_000));
}
/** The script has started, and the fonts are there, so that what is measured stays. */
export async function ready(page: Page) {
  await expect(page.getByText("The game is loading.")).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

// ---- the screens

export const main = (page: Page) => page.getByRole("main");
export const heading = (page: Page) => page.getByRole("heading", { level: 1 });
export const answers = (page: Page) =>
  main(page).locator(".qp-answers > button");
export const skipButton = (page: Page) =>
  main(page).getByRole("button", { name: BUTTONS.skip, exact: true });
export const undoButton = (page: Page) =>
  main(page).getByRole("button", { name: BUTTONS.undo });
/** The line on the running clock that says where the decision led. */
export const ledLine = (page: Page) => main(page).locator(".qp-led");
export const standing = (page: Page) =>
  main(page).locator(".qp-decide").getByRole("heading", { level: 2 });
export const several = (page: Page) =>
  main(page).getByRole("checkbox", { name: BUTTONS.several });
export const deskButton = (page: Page, desk: keyof typeof DESK_LABEL) =>
  main(page).getByRole("button", {
    name: new RegExp(`^${DESK_LABEL[desk]}: `),
  });
export const answer = (page: Page, choice: Choice | null): Locator =>
  answers(page).filter({
    has: page.getByText(choice === null ? LEAVE.card : titleOf(choice), {
      exact: true,
    }),
  });
export const team = (page: Page, choice: Choice): Locator =>
  main(page).getByRole("button", { name: new RegExp(`^${titleOf(choice)}`) });

export type ScreenName = "first" | "stop" | "clock" | "end";
/** Which screen stands there, and its day. */
export const screenOf = (
  page: Page
): Promise<{ screen: ScreenName; day: number }> =>
  page.evaluate(() => {
    const has = (selector: string) => document.querySelector(selector) !== null;
    const day = /^Day (\d+)/.exec(
      document.querySelector("h1")?.textContent ?? ""
    );
    return {
      screen: has(".qp-first")
        ? "first"
        : has(".qp-skip")
          ? "clock"
          : has(".qp-decide")
            ? "stop"
            : "end",
      day: Number(day?.[1] ?? 0),
    };
  });

/** What this tab has kept of the game. */
export const keptGame = (page: Page): Promise<Decisions> =>
  page.evaluate((key) => {
    const text = sessionStorage.getItem(key);
    return text === null ? [] : JSON.parse(text).decisions;
  }, KEY);

// ---- playing

/** Lets the clock run until it stops by itself. */
export async function arrive(page: Page) {
  await expect(skipButton(page)).toBeVisible();
  // The longest run is 28 days to a stop, or to day 148 and then at most six seconds.
  for (let day = 0; day < 210; day += 7) {
    await pass(page, 7 * DAY);
    if ((await screenOf(page)).screen !== "clock") return;
  }
  throw new Error(
    `The clock does not arrive: ${await heading(page).innerText()}`
  );
}
export async function skip(page: Page) {
  await settle(page);
  await skipButton(page).click();
  await expect(skipButton(page)).toHaveCount(0);
}
/** Presses one change, on the card or behind the first of the four desks that has it. */
async function pressChange(page: Page, choice: Choice) {
  const wanted = answer(page, choice);
  for (const desk of [null, "plan", "build", "check", "test"] as const) {
    if (desk) {
      await settle(page);
      await deskButton(page, desk).click();
      await expect(deskButton(page, desk)).toHaveAttribute(
        "aria-expanded",
        "true"
      );
    }
    if ((await wanted.count()) > 0) {
      await settle(page);
      await wanted.click();
      return;
    }
  }
  throw new Error(`No button offers "${titleOf(choice)}"`);
}
/** Makes the decisions of one stop; afterwards the clock runs. */
export async function decide(page: Page, choices: readonly Choice[]) {
  await settle(page);
  const [only] = choices;
  if (choices.length > 1) {
    await several(page).check();
    for (const choice of choices) await pressChange(page, choice);
    await settle(page);
    await main(page).getByRole("button", { name: LEAVE.held }).click();
  } else if (only === undefined) {
    await answer(page, null).click();
  } else {
    await pressChange(page, only);
  }
  await expect(skipButton(page)).toBeVisible();
}

export interface Visits {
  /** At every stop, before its decision. */
  stop?: (day: number) => Promise<void>;
  /** On every running clock, as it starts after the decision of this day. */
  clock?: (from: number) => Promise<void>;
  /** How the clock gets to its end. */
  onward?: (page: Page) => Promise<void>;
}
/** Plays a whole game by pressing its buttons, and ends on the last screen. */
export async function playGame(
  page: Page,
  decisions: Decisions,
  { stop, clock, onward = skip }: Visits = {}
) {
  const [first, ...later] = decisions;
  const [choice] = first?.[1] ?? [];
  if (choice === undefined) throw new Error("A game begins with a team");
  await settle(page);
  await team(page, choice).click();
  await expect(skipButton(page)).toBeVisible();
  await clock?.(0);
  await onward(page);
  const wanted = new Map(later);
  for (;;) {
    const { screen, day } = await screenOf(page);
    if (screen === "end") break;
    expect(screen).toBe("stop");
    await stop?.(day);
    await decide(page, wanted.get(day) ?? []);
    wanted.delete(day);
    await clock?.(day);
    await onward(page);
  }
  expect([...wanted.keys()], "stops that the game never came to").toEqual([]);
}

// ---- the last screen

/** Opens one fold of the page; what it holds stands there afterwards. */
export async function openFold(page: Page, title: string): Promise<Locator> {
  const fold = main(page)
    .locator("details")
    .filter({ has: page.locator("summary").getByText(title, { exact: true }) })
    .last();
  await settle(page);
  await fold.locator("summary").first().click();
  await expect(fold).toHaveAttribute("open", "");
  await expect(fold.locator("p").first()).toBeVisible();
  return fold;
}
/** The long lists at the end of the last screen: they look the same after every game. */
const LISTS = [BUTTONS.switches, BUTTONS.figures, OWN_FIGURES.title];
/**
 * Opens all of them, with the groups of the bill, and waits for the pictures; `lists: false` leaves the
 * long lists closed.
 */
export async function openEveryFold(page: Page, { lists = true } = {}) {
  let closed = main(page).locator("details:not([open]) > summary:visible");
  if (!lists) {
    for (const title of LISTS) closed = closed.filter({ hasNotText: title });
  }
  await settle(page);
  // A fold gets its content a moment after the press, and there can be more folds in it.
  const empty = main(page).locator("details[open]:not(:has(> summary + *))");
  while ((await closed.count()) > 0) {
    await closed.first().click();
    await expect(empty).toHaveCount(0);
  }
  await expect(main(page).locator("img").first()).toBeVisible();
}
/** What the player's bill on the screen comes to. */
export const yourTotal = (page: Page) =>
  main(page).locator(".qp-bill.qp-y .qp-total > :last-child").innerText();

// ---- measuring, inside the page

/** One line of text, as high as its letters and not as its line. */
export interface TextLine {
  text: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
}
export interface Layout {
  /** How far the page reaches beyond the side of the screen. */
  overflow: number;
  lines: TextLine[];
  /** Pairs of lines that lie over each other. */
  overlaps: string[];
  /** Lines cut off by their box, or outside of it or of the screen. */
  cut: string[];
  /** Finishing days on the track that touch their pole. */
  poles: string[];
}
/** Everything a reader sees of header and game, line by line. */
export const layoutOf = (page: Page): Promise<Layout> =>
  page.evaluate(() => {
    const root = document.documentElement;
    const lines: Array<TextLine & { from: Element }> = [];
    const cut: string[] = [];
    const pen = document.createElement("canvas").getContext("2d")!;
    const walker = document.createTreeWalker(
      document.querySelector(".qn-landing")!,
      NodeFilter.SHOW_TEXT
    );
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = (node.nodeValue ?? "").trim();
      const from = node.parentElement!;
      if (!text || from.closest(".ql-visually-hidden, noscript")) continue;
      if (!from.checkVisibility({ visibilityProperty: true })) continue;
      const style = getComputedStyle(from);
      pen.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const ink = pen.measureText(text);
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const box of range.getClientRects()) {
        if (box.width < 1) continue;
        // The box of a line is the font's; its letters stand on the baseline in it.
        const baseline =
          (box.top + box.bottom) / 2 +
          (ink.fontBoundingBoxAscent - ink.fontBoundingBoxDescent) / 2;
        const line = {
          text: text.slice(0, 40),
          left: box.left,
          right: box.right,
          top: baseline - ink.actualBoundingBoxAscent,
          bottom: baseline + ink.actualBoundingBoxDescent,
          from,
        };
        lines.push(line);
        if (line.left < 0 || line.right > root.clientWidth) {
          cut.push(`"${line.text}" leaves the screen`);
        }
        for (let on: Element | null = from; on; on = on.parentElement) {
          const isBox = on.matches(
            "button, .qp-co, .qp-flag, .qp-under, .qp-desk"
          );
          const { overflowX, overflowY } = getComputedStyle(on);
          if (!isBox && overflowX === "visible" && overflowY === "visible")
            continue;
          if (on === document.body || on === root) break;
          const edge = on.getBoundingClientRect();
          if (
            line.left < edge.left - 1 ||
            line.right > edge.right + 1 ||
            line.top < edge.top - 1 ||
            line.bottom > edge.bottom + 1
          ) {
            cut.push(`"${line.text}" leaves ${on.className || on.tagName}`);
          }
        }
      }
    }
    const overlaps: string[] = [];
    lines.forEach((a, i) => {
      for (const b of lines.slice(i + 1)) {
        const wide = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const high = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (wide > 1 && high > 1) overlaps.push(`"${a.text}" × "${b.text}"`);
      }
    });
    const poles = [...document.querySelectorAll(".qp-finish")].flatMap(
      (flag) => {
        const edge = flag.getBoundingClientRect();
        const pole =
          edge.right - parseFloat(getComputedStyle(flag).borderRightWidth);
        const last = lines.filter(({ from }) => from === flag);
        return last.every(({ right }) => right <= pole - 2)
          ? []
          : [`"${flag.textContent}" touches its pole`];
      }
    );
    return {
      // Below 0 where room is kept for a scroll bar.
      overflow: Math.max(0, root.scrollWidth - root.clientWidth),
      lines: lines.map(({ from: _, ...line }) => line),
      overlaps,
      cut,
      poles,
    };
  });
/** No text lies over another, is cut, or leaves the screen. */
export async function expectTidy(page: Page, where: string) {
  // Further down, the site's header lies over the text, as it should.
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  const { lines, ...faults } = await layoutOf(page);
  expect(lines.length, `${where}: text was found`).toBeGreaterThan(5);
  expect(faults, where).toEqual({
    overflow: 0,
    overlaps: [],
    cut: [],
    poles: [],
  });
}

/**
 * Every control of the game that is less than 44 px high or wide, or that something else covers at one
 * of 15 points: five across and three down, 2 px from the edges, and 4 px at the round corners.
 */
export const missedTargets = (page: Page) =>
  page.evaluate(() => {
    const missed: string[] = [];
    let count = 0;
    const controls = document.querySelectorAll<HTMLElement>(
      'main :is(button, a, label, summary, input:not([type="checkbox"]))'
    );
    for (const control of controls) {
      if (!control.checkVisibility({ visibilityProperty: true })) continue;
      count += 1;
      const name = (control.textContent ?? "").trim().slice(0, 30);
      control.scrollIntoView({ block: "center", behavior: "instant" });
      const { left, top, width, height } = control.getBoundingClientRect();
      if (width < 44 || height < 44) {
        missed.push(`"${name}" is ${width} x ${height}`);
      }
      for (const across of [0, 0.25, 0.5, 0.75, 1]) {
        for (const down of [0, 0.5, 1]) {
          const isCorner = across % 1 === 0 && down % 1 === 0;
          const inset = isCorner ? 4 : 2;
          const x = left + inset + across * (width - 2 * inset);
          const y = top + inset + down * (height - 2 * inset);
          const hit = document.elementFromPoint(x, y);
          if (!hit || !control.contains(hit)) {
            missed.push(
              `"${name}" at ${across}/${down} lies under ${hit?.className || hit?.tagName}`
            );
          }
        }
      }
    }
    window.scrollTo({ top: 0, behavior: "instant" });
    return { count, missed };
  });

// ---- what runs in the page beside it

const require = createRequire(__filename);
interface AxeRun {
  violations: Array<{
    id: string;
    nodes: Array<{ target: unknown[]; failureSummary?: string }>;
  }>;
  passes: unknown[];
}
/** The accessibility rules, all of them, on the page as it stands. */
export async function accessibilityFaults(page: Page): Promise<string[]> {
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  await page.evaluate(() => {
    const own = window as unknown as {
      axe: { run: () => Promise<AxeRun> };
      axeRun?: AxeRun | undefined;
    };
    own.axeRun = undefined;
    void own.axe.run().then((run) => (own.axeRun = run));
  });
  const runOf = () =>
    page.evaluate(
      () => (window as unknown as { axeRun?: AxeRun }).axeRun ?? null
    );
  // It waits between its rules, on the page's own time. In small steps, so that no screen passes by.
  let run = await runOf();
  for (let steps = 0; run === null && steps < 200; steps++) {
    await pass(page, 5);
    run = await runOf();
  }
  if (run === null) throw new Error("axe did not come to an end");
  if (run.passes.length < 10) {
    return [`only ${run.passes.length} rules were checked`];
  }
  return run.violations.map(
    ({ id, nodes }) =>
      `${id}: ${nodes.map((n) => `${n.target} ${n.failureSummary}`).join("; ")}`
  );
}

/** The UI Bridge's own runtime, before the page's first script, as the public lane of the style gate adds it. */
export async function addUiBridge(page: Page) {
  await page.addInitScript({
    path: require.resolve("@qontinui/ui-bridge/injected/bundle.global.js"),
  });
}
