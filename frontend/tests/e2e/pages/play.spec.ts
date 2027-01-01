/**
 * The game at `/play`, played in a browser: its figures against the calculation, its layout at the
 * sizes it is made for, its clock, its keyboard, and what leaves the browser while somebody plays.
 *
 * The page is public, so every test but one comes without a sign-in, as its visitors do. Nothing here
 * needs an answer of the backend: the game runs in the browser.
 */

import { expect, test, type Page, type Request } from "@playwright/test";
// Types only: what `window.__uiBridgeInjected` is.
import type {} from "@qontinui/ui-bridge/injected";

import { FIGURES } from "../../../src/app/_landing/play/figures";
import { BEST, type Decisions } from "../../../src/app/_landing/play/game";
import { TYPICAL } from "../../../src/app/_landing/play/fixtures/typical";
import {
  BUTTONS,
  FIRST,
  NO_MORE,
  PAGE,
  TERMS,
  TITLE,
  LEFT_OUT,
  OWN_FIGURES,
  LINK_COPIED,
  betterButton,
  figuresCount,
  figuresIntro,
  firstHint,
  titleOf,
} from "../../../src/app/_landing/play/words";
import {
  DAY,
  DESKTOP,
  HEADER,
  KEY,
  LAPTOP,
  PHONE,
  RECORD,
  SIZES,
  SMALLEST,
  accessibilityFaults,
  addUiBridge,
  answer,
  answers,
  arrive,
  decide,
  deskButton,
  dollars,
  expectTidy,
  gameOf,
  heading,
  isWide,
  keptGame,
  ledLine,
  main,
  missedTargets,
  nameOf,
  open,
  openEveryFold,
  openFold,
  pass,
  playGame,
  ready,
  recordAnalytics,
  screenOf,
  settle,
  several,
  skip,
  skipButton,
  standing,
  team,
  undoButton,
  withoutAnalytics,
  yourTotal,
  type Size,
} from "../helpers/play-game";

test.use({ storageState: { cookies: [], origins: [] } });
test.beforeEach(({ context }) => withoutAnalytics(context));

/**
 * Games with something special to show. Between them each of the four desks is marked, and they hold
 * the longest texts of the smallest phone.
 */
const SAMPLE = {
  everyDesk:
    "0 two | 14 agent:build | 42 freelance:tester | 70 take:product | 98 - | 126 -",
  onTime:
    "0 two | 14 freelance:product | 42 take:developer | 70 take:developer | 98 freelance:tester | 126 scrum:on",
  longest:
    "0 four | 14 take:developer | 42 agent:check | 70 freelance:developer | 98 scrum:on | 126 less:developer:freelance",
  freelancers:
    "0 two | 14 agent:plan | 42 freelance:developer | 70 take:tester | 98 take:developer | 126 agent:build",
  late: "0 four | 14 - | 42 - | 70 freelance:senior | 98 freelance:developer | 126 agent:build",
  slowest: "0 two | 14 - | 42 - | 70 - | 98 - | 126 -",
  quick: "0 six | 14 agent:check | 42 agent:build | 70 agent:test",
} as const;
const DESKS = ["plan", "build", "check", "test"] as const;
/** The stop of day 14 after "Four people". */
const AT_DAY_14: Decisions = [[0, ["four"]]];

const boxOf = async (page: Page, selector: string) => {
  const box = await main(page).locator(selector).first().boundingBox();
  if (!box) throw new Error(`${selector} is not on the screen`);
  return { ...box, bottom: box.y + box.height };
};

test.describe("The figures of a game", () => {
  for (const size of SIZES) {
    test(`a typical first game ends as it was calculated, ${nameOf(size)}`, async ({
      page,
    }) => {
      const key =
        "0 four | 14 take:developer | 42 agent:check | 70 take:developer | 98 agent:build";
      const game = RECORD.inFull[key]!;
      expect(gameOf(key)).toEqual(TYPICAL.first);
      const seen: number[] = [];
      await open(page, { size });
      await playGame(page, TYPICAL.first, {
        // At this size the clock runs all the way; at the others "Skip" ends it.
        ...(size === PHONE ? { onward: arrive } : {}),
        stop: async (day) => {
          seen.push(day);
          const at = game.at.find((stop) => stop.day === day)!;
          const paid = RECORD.halvorn[day]!;
          await expect(heading(page)).toHaveText(`Day ${day}`);
          const you = main(page).locator(".qp-co.qp-y");
          const halvorn = main(page).locator(".qp-co.qp-h");
          for (const text of [
            `${dollars(at.out)} to others`,
            `${at.days} days of your people`,
            `Bill so far: ${dollars(at.bill)}`,
            `${Math.floor(at.done * 100)}% done`,
          ]) {
            await expect(you).toContainText(text, { useInnerText: true });
          }
          for (const text of [
            `${dollars(paid)} to us`,
            "0 days of its people",
            isWide(size)
              ? `${dollars(paid)} of $45,500 in all, plus VAT`
              : "Price: $45,500 plus VAT",
          ]) {
            await expect(halvorn).toContainText(text, { useInnerText: true });
          }
        },
        clock: async (from) => {
          if (from < 98) return;
          const led = ledLine(page);
          await expect(led).toContainText(`on day ${game.day}`);
          await expect(led).toContainText(`for ${dollars(game.bill)} in all`);
          await expect(led).toContainText(NO_MORE);
        },
      });
      expect(seen).toEqual([14, 42, 70, 98]);
      for (const line of [
        "You kept up with Halvorn.",
        `You were done first: day ${game.day} against day 148.`,
        `You paid ${dollars(45_500 - Math.round(game.out / 10) * 10)} less than Halvorn, but gave ${game.days} days of your people.`,
      ]) {
        await expect(heading(page)).toContainText(line);
      }
    });
  }

  test("our own best game can be pressed, and costs what the first screen says", async ({
    page,
  }) => {
    await open(page);
    const promised = /in time for (\$[\d,]+) in all/.exec(
      await main(page).getByText(firstHint()).innerText()
    )?.[1];
    const { day, bill, out, days } =
      RECORD.inFull[
        "0 two | 14 take:product+agent:plan+agent:build | 42 - | 70 less:product:own+take:tester"
      ]!;
    expect(promised).toBe(dollars(bill));
    let led = "";
    await playGame(page, BEST, {
      clock: async () => {
        led = await ledLine(page).innerText();
      },
    });
    expect(led).toContain(NO_MORE);
    expect(led).toContain(`on day ${day}, for ${promised} in all`);
    await expect(heading(page)).toContainText(`day ${day} against day 148`);
    await expect(heading(page)).toContainText(
      `gave ${days} days of your people`
    );
    await expect(heading(page)).toContainText(
      `You paid ${dollars(45_500 - Math.round(out / 10) * 10)} less`
    );
  });
});

/** Games that end in each of the ways of which the last screen speaks differently. */
const ENDS = {
  onTime:
    "0 two | 14 freelance:product | 42 agent:build | 70 freelance:developer | 98 less:developer:own",
  late: "0 two | 14 agent:build | 42 take:tester | 70 agent:plan | 98 take:developer | 126 -",
  paidMore:
    "0 two | 14 freelance:product | 42 freelance:developer | 70 - | 98 freelance:developer",
  paidAlike:
    "0 two | 14 agent:plan | 42 take:developer | 70 - | 98 agent:build | 126 freelance:tester",
} as const;
const lastRow = (page: Page) => main(page).locator(".qp-more");

test.describe("Advice on the last screen", () => {
  for (const [name, isLate] of [
    ["late", true],
    ["onTime", false],
  ] as const) {
    test(`keeps its promise when somebody follows it: ${name}`, async ({
      page,
    }) => {
      const own = gameOf(ENDS[name]);
      await open(page);
      await playGame(page, own);
      const result = await heading(page).innerText();
      expect(result.includes("You did not keep up")).toBe(isLate);
      const better = await openFold(page, betterButton(isLate));
      const advice = await better.locator("p").first().innerText();
      const [, at, what, day, total] =
        /on day (\d+), (?:make only one decision: )?(.+?)\. With your later decisions as they were, you would have been done on day (\d+), for (\$[\d,]+) in all/.exec(
          advice
        ) ?? [];
      expect(total, advice).toBeTruthy();
      const keepsIt = async () => {
        await expect(heading(page)).toContainText(new RegExp(`day ${day}\\b`));
        expect(await yourTotal(page)).toBe(total);
      };

      // First the page shows that game, and leads back to the one that was played.
      await settle(page);
      await better
        .getByRole("button", { name: BUTTONS.showGame })
        .first()
        .click();
      await keepsIt();
      await expect(main(page).locator(".qp-shown")).toBeInViewport();
      expect(await keptGame(page)).toEqual(own);
      await settle(page);
      await lastRow(page)
        .getByRole("button", { name: BUTTONS.ownGame })
        .click();
      await expect(heading(page)).toHaveText(result, { useInnerText: true });

      // Then somebody plays it, with the button that the advice names.
      await settle(page);
      await main(page).getByRole("button", { name: BUTTONS.again }).click();
      const later = new Map(own.slice(1));
      await settle(page);
      await team(page, own[0]![1][0]!).click();
      await skip(page);
      for (;;) {
        const { screen, day: stop } = await screenOf(page);
        if (screen === "end") break;
        if (stop === Number(at)) {
          await settle(page);
          await answers(page)
            .filter({ has: page.getByText(new RegExp(`^${what}$`, "i")) })
            .click();
        } else {
          await decide(page, later.get(stop) ?? []);
        }
        await skip(page);
      }
      await keepsIt();
      expect(await keptGame(page)).not.toEqual(own);
    });
  }
});

test.describe("The bills and the last screen", () => {
  for (const size of SIZES) {
    test(`have nothing over another, closed and open, ${nameOf(size)}`, async ({
      page,
    }) => {
      await open(page, { size });
      // At a desk two are enough: the longest heading, and the most lines in the bill.
      const names = isWide(size)
        ? (["late", "paidAlike"] as const)
        : (["onTime", "late", "paidMore", "paidAlike"] as const);
      for (const name of names) {
        await page.evaluate(
          ([key, value]) => sessionStorage.setItem(key, value),
          [
            KEY,
            JSON.stringify({
              version: RECORD.version,
              decisions: gameOf(ENDS[name]),
            }),
          ] as const
        );
        await page.reload();
        await ready(page);
        await expectTidy(page, `${name}, closed`);
        await openEveryFold(page, { lists: name === names.at(-1) });
        await expectTidy(page, `${name}, open`);
      }
      const { count, missed } = await missedTargets(page);
      expect(missed).toEqual([]);
      // 39 fields with their names, a link for each source, and every fold and button around them.
      const links = FIGURES.filter(({ url }) => url).length;
      expect(links).toBeGreaterThan(30);
      expect(count).toBeGreaterThanOrEqual(2 * 39 + links + 20);

      // What is in the price, and what is left out, in no smaller type than the rest.
      for (const text of [...TERMS.map((term) => term.text), LEFT_OUT]) {
        const line = main(page)
          .getByText(text)
          .and(page.locator(":not(.qp-figures *)"));
        await expect(line).toBeVisible();
        await expect(line).toHaveCSS("font-size", "16px");
      }
      // The amounts of a bill stand in one column.
      const edges = await main(page)
        .locator(".qp-bill")
        .evaluateAll((bills) =>
          bills.map((bill) =>
            [...bill.querySelectorAll(".qp-row > :last-child")].map((amount) =>
              Math.round(
                bill.getBoundingClientRect().right -
                  amount.getBoundingClientRect().right
              )
            )
          )
        );
      expect(edges.map((bill) => bill.length > 4)).toEqual([true, true]);
      expect(new Set(edges.flat())).toEqual(new Set([0]));
      const halvorn = await boxOf(page, ".qp-bill.qp-h");
      const you = await boxOf(page, ".qp-bill.qp-y");
      if (isWide(size)) {
        expect(halvorn.y).toBe(you.y);
        expect(halvorn.x + halvorn.width).toBeLessThan(you.x);
      } else {
        expect(halvorn.bottom).toBeLessThan(you.y);
      }
    });

    test(`the bill opens from the numbers of a stop, ${nameOf(size)}`, async ({
      page,
    }) => {
      await open(page, { size, kept: gameOf(ENDS.late).slice(0, 3) });
      await expect(heading(page)).toHaveText("Day 70");
      const numbers = main(page).getByRole("button", { name: /^Bill so far/ });
      const total = (await numbers.innerText()).replace("Bill so far: ", "");
      await numbers.click();
      const bill = main(page).locator(".qp-bill");
      await expect(bill.locator(".qp-sum h3").first()).toBeInViewport();
      await expect(
        main(page).locator("summary").getByText(BUTTONS.bill)
      ).toBeInViewport();
      expect(await yourTotal(page)).toBe(total);
      // Each line, without another press.
      await expect(bill.locator("details:not([open])")).toHaveCount(0);
      await expectTidy(page, "the bill at a stop");
      expect((await missedTargets(page)).missed).toEqual([]);
    });
  }

  test("Copy the link copies the address and nothing else", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await open(page, { kept: gameOf(ENDS.late) });
    await main(page).getByRole("button", { name: BUTTONS.copy }).click();
    await expect(main(page).locator(".qp-copied")).toHaveText(LINK_COPIED);
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      page.url()
    );
    expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe(
      "/play"
    );
  });
});

test.describe("The figures on the last screen", () => {
  const ownField = (page: Page, label: string) =>
    main(page).getByRole("textbox", { name: new RegExp(`^${label}`) });
  const ownResult = (page: Page) =>
    main(page).locator(".qp-own-result .qp-bold");
  /** Whether the focus is in a field that nothing lies over. */
  const isFieldInSight = (page: Page) =>
    page.evaluate(() => {
      const field = document.activeElement!;
      const { left, top, right, bottom } = field.getBoundingClientRect();
      const hit = (y: number) =>
        document.elementFromPoint((left + right) / 2, y) === field;
      return field.matches("input.ql-input") && hit(top + 2) && hit(bottom - 2);
    });

  for (const size of [PHONE, LAPTOP]) {
    test(`can be read, tried and changed, ${nameOf(size)}`, async ({
      page,
    }) => {
      await open(page, { size, kept: TYPICAL.first });
      const said = await heading(page).innerText();

      // The line under the bill leads to the list; the four that decide the result stand open.
      await settle(page);
      await main(page)
        .locator(".qp-bill.qp-y")
        .getByRole("button", { name: BUTTONS.figures })
        .click();
      const title = main(page)
        .locator(".qp-folds summary")
        .filter({ hasText: BUTTONS.figures });
      await expect(title).toBeFocused();
      const { y } = (await title.boundingBox())!;
      expect(y).toBeGreaterThanOrEqual(HEADER - 1);
      expect(y).toBeLessThanOrEqual(HEADER + 4);
      await expect(main(page).getByText(figuresIntro())).toBeVisible();
      await expect(main(page).locator(".qp-figures dt:visible")).toHaveCount(4);

      // The nine examples, as the plan's table has them for this game.
      const examples = await openFold(page, BUTTONS.switches);
      await expect(examples.locator("[data-switch] .qp-value")).toHaveText([
        "done on day 141, for $253,650",
        "done on day 141, for $18,810",
        "done on day 141, for $153,570",
        "done on day 31, for $46,670",
        "done on day 26, for $41,510",
        "done on day 141, for $270,790",
        "done on day 108, for $184,190",
        "done on day 141, for $434,590",
        "done on day 193, for $266,070",
        "done on day 148, for $250,900",
      ]);

      // An agent three times as dear, once more with somebody's own figures, comma and point.
      const own = await openFold(page, OWN_FIGURES.title);
      await expect(ownResult(page)).toHaveText(
        "With our figures: done on day 141, for $253,650."
      );
      await own.locator("summary").filter({ hasText: "The AI agent" }).click();
      const small = ownField(page, "The AI agent helps with the writing");
      const large = ownField(page, "The AI agent writes most of the code");
      await small.fill("600,0");
      await page.keyboard.press("Tab");
      await expect(large).toBeFocused();
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.type("6.000");
      await expect(ownResult(page)).toHaveText(
        "Estimate from your own figures: done on day 141, for $270,790. With ours: done on day 141, for $253,650."
      );
      await expect(large).toHaveAccessibleDescription(
        /We read: \$6,000 a month for each developer\.$/
      );
      // By keyboard down and up the page: never under the header or the result, which stays in sight.
      for (const key of [
        ...Array<string>(8).fill("Tab"),
        ...Array<string>(8).fill("Shift+Tab"),
      ]) {
        await page.keyboard.press(key);
        expect(await isFieldInSight(page), key).toBe(true);
        await expect(ownResult(page)).toBeInViewport({ ratio: 1 });
      }
      // What is wrong stays there, with the reason, and ours counts.
      await expect(large).toBeFocused();
      await large.fill("6,000,00");
      await expect(large).toHaveValue("6,000,00");
      await expect(large).toHaveAttribute("aria-invalid", "true");
      await expect(own.getByText(/^We cannot read this/)).toBeVisible();
      await expectTidy(page, "a field that is wrong");
      await small.fill("60000");
      await expect(
        own.getByText(
          "We read: $60,000 a month for each developer. Possible: $0 to $50,000 a month for each developer. Until then, our figure counts."
        )
      ).toBeVisible();
      await expect(ownResult(page)).toHaveText(/^With our figures: /);

      await own.getByRole("button", { name: OWN_FIGURES.reset }).click();
      await expect(small).toHaveValue("200");
      await expect(large).toHaveValue("2,000");
      await expect(own.locator("[aria-invalid=true]")).toHaveCount(0);

      // The next game uses the page's own figures again.
      await large.fill("50000");
      await expect(ownResult(page)).toHaveText(/^Estimate from your own/);
      await expect(heading(page)).toHaveText(said, { useInnerText: true });
      await main(page).getByRole("button", { name: BUTTONS.again }).click();
      await expect(
        main(page).getByText("Last time: done on day 141, for $253,650 in all.")
      ).toBeVisible();
      await settle(page);
      await team(page, "four").click();
      await skip(page);
      const { bill } = Object.values(RECORD.inFull)[0]!.at[0]!;
      await expect(
        main(page).getByRole("button", { name: /^Bill so far/ })
      ).toHaveText(`Bill so far: ${dollars(bill)}`, { useInnerText: true });
    });
  }
});

test.describe("The first screen", () => {
  for (const size of SIZES) {
    test(`says what the game is before it asks, ${nameOf(size)}`, async ({
      page,
    }) => {
      await open(page, { size });
      await expectTidy(page, nameOf(size));
      await expect(heading(page)).toHaveText(TITLE);
      const isTiny = size === SMALLEST;
      const which = isWide(size) ? "wide" : "narrow";
      // In the order in which they stand, above the first answer.
      const texts = [
        FIRST.advertising,
        TITLE,
        isTiny ? FIRST.taskShort : FIRST.task,
        ...(isWide(size)
          ? []
          : (["you", "halvorn"] as const).map(
              (who) => `${FIRST[who].name}${FIRST[who][which]}`
            )),
        FIRST.goal,
        FIRST.question,
        FIRST.length,
      ];
      let above = HEADER;
      for (const text of texts) {
        const line = main(page)
          .locator("p:visible, h1, h2")
          .filter({ hasText: text })
          .first();
        const box = (await line.boundingBox())!;
        expect(box, text).not.toBeNull();
        expect(
          box.y,
          `"${text}" stands below the line before it`
        ).toBeGreaterThanOrEqual(above);
        above = box.y + box.height - 1;
        expect(above, `"${text}" is on the screen`).toBeLessThanOrEqual(
          size.height
        );
      }
      const months = ["$22,000", "$39,000", "$59,000"];
      await expect(answers(page)).toHaveCount(months.length);
      for (const [i, month] of months.entries()) {
        const one = answers(page).nth(i);
        await expect(one).toBeEnabled();
        await expect(
          one.getByText(month).and(page.locator(":visible"))
        ).toHaveCount(1);
        const box = (await one.boundingBox())!;
        expect(box.height).toBeGreaterThanOrEqual(44);
        if (isTiny) {
          // c12: the first of the three begins on the smallest screen.
          if (i === 0) expect(box.y).toBeLessThanOrEqual(524);
        } else if (size === PHONE) {
          expect(box.y + box.height).toBeLessThanOrEqual(size.height);
        }
      }
      if (isWide(size)) {
        const halvorn = await boxOf(page, ".qp-intro.qp-wide .qp-h");
        const you = await boxOf(page, ".qp-intro.qp-wide .qp-y");
        expect(halvorn.y).toBe(you.y);
        expect(halvorn.x + halvorn.width).toBeLessThan(you.x);
        await expect(main(page).locator(".qp-floor:visible")).toHaveCount(2);
      }
    });
  }
});

test.describe("A stop", () => {
  test("has its figures and its first answer high enough on a phone", async ({
    page,
  }) => {
    for (const first of ["two", "four", "six"] as const) {
      const context = page.context();
      for (const size of [PHONE, SMALLEST]) {
        const tab = await context.newPage();
        await open(tab, { size, kept: [[0, [first]]] });
        await expect(heading(tab)).toHaveText("Day 14");
        const answerBox = await boxOf(tab, ".qp-ans");
        if (size === PHONE) {
          expect((await boxOf(tab, ".qp-totals")).y, "c7").toBeLessThanOrEqual(
            170
          );
          expect(answerBox.y, "c8").toBeLessThanOrEqual(480);
          expect(answerBox.height, "c9").toBeGreaterThanOrEqual(44);
        } else {
          expect(answerBox.y, "c11").toBeLessThanOrEqual(524);
        }
        await tab.close();
      }
    }
  });

  test("shows its first answer to the end on the smallest phone, from day 42 on", async ({
    page,
  }) => {
    await open(page, { size: SMALLEST });
    const low: string[] = [];
    let stops = 0;
    // The two other games are measured below, at this size too.
    for (const key of [
      SAMPLE.onTime,
      SAMPLE.freelancers,
      SAMPLE.late,
      SAMPLE.slowest,
      SAMPLE.quick,
    ]) {
      await playGame(page, gameOf(key), {
        stop: async (day) => {
          await expectTidy(page, `${key}, day ${day}`);
          if (day < 42) return;
          stops += 1;
          const { bottom } = await boxOf(page, ".qp-ans");
          if (bottom > SMALLEST.height)
            low.push(`${key}, day ${day}: ${bottom}`);
        },
      });
      await settle(page);
      await main(page).getByRole("button", { name: BUTTONS.again }).click();
    }
    expect(stops).toBe(18);
    expect(low).toEqual([]);
  });

  for (const size of [SMALLEST, PHONE, LAPTOP]) {
    test(`has no text over another, whichever desk is marked or open, ${nameOf(size)}`, async ({
      page,
    }) => {
      const marked = new Set<string>();
      const opened = new Set<string>();
      await open(page, { size });
      const keys = [SAMPLE.everyDesk, SAMPLE.longest];
      for (const key of keys) {
        await playGame(page, gameOf(key), {
          stop: async (day) => {
            await expectTidy(page, `${key}, day ${day}`);
            if (size === SMALLEST && day >= 42) {
              const { bottom } = await boxOf(page, ".qp-ans");
              expect(bottom, `${key}, day ${day}`).toBeLessThanOrEqual(
                size.height
              );
            }
            const mark = main(page).locator("button[data-mark]");
            if ((await mark.count()) > 0) {
              marked.add((await mark.getAttribute("data-desk"))!);
            }
            // One desk at each stop; over a game each of them.
            const desk = DESKS.find((name) => !opened.has(`${key} ${name}`));
            if (!desk) return;
            await settle(page);
            await deskButton(page, desk).click();
            await expect(deskButton(page, desk)).toHaveAttribute(
              "aria-expanded",
              "true"
            );
            await expectTidy(page, `${key}, day ${day}, ${desk} open`);
            await settle(page);
            await deskButton(page, desk).click();
            await expect(deskButton(page, desk)).toHaveAttribute(
              "aria-expanded",
              "false"
            );
            opened.add(`${key} ${desk}`);
          },
          clock: async (from) => {
            await expectTidy(page, `${key}, the clock from day ${from}`);
            await pass(page, 5 * DAY);
            await expectTidy(page, `${key}, the clock after day ${from}`);
          },
        });
        await expectTidy(page, `${key}, the last screen`);
        await settle(page);
        await main(page).getByRole("button", { name: BUTTONS.again }).click();
      }
      expect([...marked].sort()).toEqual([...DESKS].sort());
      expect(opened.size).toBe(keys.length * DESKS.length);
    });
  }
});

test("the widest numbers of a game stay in their half of the phone", async ({
  page,
}) => {
  await open(page);
  let days = 0;
  await playGame(page, gameOf(SAMPLE.slowest), {
    stop: (day) => expectTidy(page, `day ${day}`),
    clock: async (from) => {
      if (from < 126) return;
      // The last clock: 22 days to day 148, and then six seconds to the end.
      for (const ms of [20 * DAY, 3_000, 2_000]) {
        await pass(page, ms);
        await expectTidy(page, `${ms} ms on, on the last clock`);
        const text = await main(page).locator(".qp-co.qp-y").innerText();
        days = Number(/(\d+) days/.exec(text)?.[1]);
      }
    },
  });
  // Three wide digits; with two there is always room.
  expect(days).toBeGreaterThan(200);
});

test.describe("The controls", () => {
  for (const size of [...SIZES, { width: 1024, height: 768 }]) {
    test(`can be hit to their edges on every screen, ${nameOf(size)}`, async ({
      page,
    }) => {
      const check = async (where: string, least: number) => {
        const { count, missed } = await missedTargets(page);
        expect(missed, where).toEqual([]);
        expect(count, `${where}: controls`).toBeGreaterThanOrEqual(least);
      };
      await open(page, { size });
      await check("first screen", 3);
      await settle(page);
      await team(page, "two").click();
      await expect(skipButton(page)).toBeVisible();
      await check("clock", 2);
      await skip(page);
      // The bill, four desks, answers, "Leave it", three controls below them, the bill again, and what happened.
      await check("stop", 13);
      for (const desk of DESKS) {
        await settle(page);
        await deskButton(page, desk).click();
        await expect(deskButton(page, desk)).toHaveAttribute(
          "aria-expanded",
          "true"
        );
        await check(`${desk} open`, 10);
      }
      await settle(page);
      await main(page).getByRole("button", { name: BUTTONS.toTheEnd }).click();
      await expect(
        main(page).getByRole("link", { name: BUTTONS.order })
      ).toBeVisible();
      // Products, the order, four groups of the bill, the figures, three controls, and five folds.
      await check("last screen", 15);
    });
  }
});

/**
 * Notes where Skip, Undo and the page's edges are, after every change the page makes to itself. What
 * nothing has changed cannot have moved, so this is every frame.
 */
const watchPlaces = (page: Page) =>
  page.evaluate(() => {
    const places = {
      changes: 0,
      skip: [] as string[],
      undo: [] as string[],
      width: [] as string[],
    };
    Object.assign(window, { places });
    const note = (list: string[], place: string) => {
      if (!list.includes(place)) list.push(place);
    };
    const look = () => {
      const skip = document.querySelector(".qp-skip");
      if (!skip) return;
      places.changes += 1;
      const undo = document.querySelector(".qp-led + button")!;
      const at = (element: Element) => {
        const { left, top, width, height } = element.getBoundingClientRect();
        return [left, top, width, height].map((n) => n.toFixed(2)).join(" ");
      };
      note(places.skip, at(skip));
      note(places.undo, at(undo));
      const root = document.documentElement;
      note(places.width, `${root.clientWidth} ${root.scrollWidth}`);
    };
    look();
    new MutationObserver(look).observe(document.querySelector("main")!, {
      attributes: true,
      characterData: true,
      childList: true,
      subtree: true,
    });
  });
interface Places {
  changes: number;
  skip: string[];
  undo: string[];
  width: string[];
}
const placesOf = (page: Page): Promise<Places> =>
  page.evaluate(() => (window as unknown as { places: Places }).places);

test.describe("The clock", () => {
  for (const size of [PHONE, LAPTOP]) {
    test(`is ended by every press of Skip that lasts 120 ms, ${nameOf(size)}`, async ({
      page,
    }) => {
      await open(page, { size });
      const pressSkip = async (after: number) => {
        await pass(page, after);
        const { x, y, width, height } = (await skipButton(page).boundingBox())!;
        await page.mouse.move(x + width / 2, y + height / 2);
        await page.mouse.down();
        await pass(page, 120);
        await page.mouse.up();
        await expect(skipButton(page), `pressed after ${after} ms`).toHaveCount(
          0
        );
      };
      // A day begins every 280 ms: some presses last over that moment, some do not.
      const moments = [410, 460, 500, 555, 600, 660, 700, 740, 790, 835];
      for (const [i, moment] of moments.entries()) {
        await settle(page);
        if (i % 5 === 0) {
          if (i > 0)
            await main(page)
              .getByRole("button", { name: BUTTONS.again })
              .click();
          await settle(page);
          await team(page, "two").click();
        } else {
          await answer(page, null).click();
        }
        await expect(skipButton(page)).toBeVisible();
        await pressSkip(moment);
        const { screen, day } = await screenOf(page);
        expect({ screen, day }).toEqual({
          screen: "stop",
          day: [14, 42, 70, 98, 126][i % 5],
        });
        if (i % 5 === 4) {
          await settle(page);
          await main(page)
            .getByRole("button", { name: BUTTONS.toTheEnd })
            .click();
        }
      }
    });
  }

  for (const size of [SMALLEST, PHONE, LAPTOP]) {
    test(`moves neither Skip nor Undo while it runs, ${nameOf(size)}`, async ({
      page,
    }) => {
      await open(page, { size });
      let runs = 0;
      await playGame(page, TYPICAL.first, {
        onward: async () => {
          runs += 1;
          await watchPlaces(page);
          await arrive(page);
          const { changes, skip: skips, undo, width } = await placesOf(page);
          // Each run has at least 14 days.
          expect(changes).toBeGreaterThanOrEqual(14);
          expect(skips, "Skip").toHaveLength(1);
          expect(undo, "Undo").toHaveLength(1);
          expect(width, "the page's width").toHaveLength(1);
        },
      });
      expect(runs).toBe(5);
    });
  }

  test("leaves the page where it is when the scroll bar comes and goes", async ({
    browser,
    storageState,
    baseURL,
  }) => {
    // Playwright hides scroll bars, so this needs a browser of its own.
    const own = await browser.browserType().launch({
      ignoreDefaultArgs: ["--hide-scrollbars"],
    });
    try {
      // High enough that the first screen fits and a stop does not.
      const size = { width: 1280, height: 1000 };
      const context = await own.newContext({
        storageState,
        baseURL,
        viewport: size,
      });
      await withoutAnalytics(context);
      const page = await context.newPage();
      const edges = () =>
        page.evaluate(() => {
          const root = document.documentElement;
          const { left, right } = document
            .querySelector("main")!
            .getBoundingClientRect();
          return {
            at: [left, right],
            scrolls: root.scrollHeight > root.clientHeight,
          };
        });
      await open(page, { size });
      const before = await edges();
      const seen = [before];
      await playGame(page, AT_DAY_14, {
        stop: async () => void seen.push(await edges()),
        clock: async () => void seen.push(await edges()),
      });
      seen.push(await edges());
      // With a bar on some screens only; otherwise this would show nothing.
      expect(new Set(seen.map(({ scrolls }) => scrolls)).size).toBe(2);
      expect(new Set(seen.map(({ at }) => at.join(" "))).size).toBe(1);
    } finally {
      await own.close();
    }
  });

  test("can be ended with Escape", async ({ page }) => {
    await open(page, { kept: AT_DAY_14 });
    await decide(page, []);
    await pass(page, 3 * DAY);
    await page.keyboard.press("Escape");
    await expect(heading(page)).toHaveText("Day 42");
    await expect(skipButton(page)).toHaveCount(0);
    expect(await keptGame(page)).toEqual([...AT_DAY_14, [14, []]]);
  });

  test("waits behind the box for signing in, and leaves Escape to it", async ({
    page,
  }) => {
    await open(page, { size: LAPTOP, kept: AT_DAY_14 });
    await decide(page, []);
    await pass(page, 3 * DAY);
    await expect(heading(page)).toHaveText("Day 17");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    const box = page.getByRole("dialog", { name: "Sign in" });
    await expect(box).toBeVisible();
    await pass(page, 10 * DAY);
    // Behind the box the page is hidden from `getByRole`.
    await expect(page.locator("h1")).toHaveText("Day 17");
    await page.keyboard.press("Escape");
    await expect(box).toHaveCount(0);
    await expect(heading(page)).toHaveText("Day 17");
    await pass(page, DAY);
    await expect(heading(page)).toHaveText("Day 18");
  });
});

test.describe("A double-click", () => {
  /** Two clicks at one place, 100 ms apart; the second only when the first has had its effect. */
  const doubleClick = async (
    page: Page,
    target: ReturnType<typeof answer>,
    firstDone: () => Promise<void>
  ) => {
    await settle(page);
    await target.scrollIntoViewIfNeeded();
    const { x, y, width, height } = (await target.boundingBox())!;
    const at = [x + width / 2, y + height / 2] as const;
    await page.mouse.click(...at);
    await firstDone();
    await pass(page, 100);
    // `click` with a count of 2 would press twice more, and a desk would be open again.
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });
    await pass(page, 20);
  };
  const clockRuns = (page: Page) => () =>
    expect(skipButton(page)).toBeVisible();

  for (const size of [PHONE, LAPTOP]) {
    test(`on an answer decides once, ${nameOf(size)}`, async ({ page }) => {
      await open(page, { size });
      await doubleClick(page, team(page, "four"), clockRuns(page));
      await expect(skipButton(page)).toBeVisible();
      expect(await keptGame(page)).toEqual(AT_DAY_14);
      await skip(page);
      const choices = await answers(page).evaluateAll((all) =>
        all.map((one) => one.getAttribute("data-choice"))
      );
      expect(choices).toHaveLength(4);
      for (const [i, choice] of choices.entries()) {
        await doubleClick(page, answers(page).nth(i), clockRuns(page));
        await expect(skipButton(page)).toBeVisible();
        expect(await keptGame(page)).toEqual([
          ...AT_DAY_14,
          [14, choice === null ? [] : [choice]],
        ]);
        await settle(page);
        await undoButton(page).click();
        await expect(heading(page)).toHaveText("Day 14");
      }
    });

    test(`on an answer decides once where the next answers follow at once, ${nameOf(size)}`, async ({
      page,
    }) => {
      // Without the clock the next stop lies under the pointer.
      await page.emulateMedia({ reducedMotion: "reduce" });
      await open(page, { size, kept: AT_DAY_14 });
      await doubleClick(page, answers(page).first(), () =>
        expect(heading(page)).toHaveText("Day 42")
      );
      await expect(heading(page)).toHaveText("Day 42");
      expect(await keptGame(page)).toHaveLength(2);
      // With several decisions at one stop, the card deals its answers anew.
      await settle(page);
      await several(page).check();
      const held = main(page).getByText(/^Decided for day 42: /);
      await doubleClick(page, answers(page).first(), () =>
        expect(held).toBeVisible()
      );
      const [, decided = ""] = (await held.innerText()).split(": ");
      expect(decided).not.toMatch(/ and |, /);
    });

    test(`on a desk opens it, ${nameOf(size)}`, async ({ page }) => {
      await open(page, { size, kept: AT_DAY_14 });
      for (const desk of DESKS) {
        const button = deskButton(page, desk);
        const isOpen = () =>
          expect(button).toHaveAttribute("aria-expanded", "true");
        await doubleClick(page, button, isOpen);
        await isOpen();
      }
      expect(await keptGame(page)).toEqual(AT_DAY_14);
    });

    test(`on Skip comes to the next stop and no further, ${nameOf(size)}`, async ({
      page,
    }) => {
      await open(page, { size, kept: AT_DAY_14 });
      await decide(page, []);
      await doubleClick(page, skipButton(page), () =>
        expect(heading(page)).toHaveText("Day 42")
      );
      await expect(heading(page)).toHaveText("Day 42");
      expect(await keptGame(page)).toEqual([...AT_DAY_14, [14, []]]);
    });
  }
});

test.describe("Whoever comes back, or comes another way", () => {
  test("a reload in the middle shows the same stop", async ({ page }) => {
    await open(page);
    await settle(page);
    await team(page, "four").click();
    await skip(page);
    await decide(page, ["take:developer"]);
    await skip(page);
    await expect(main(page).getByText(PAGE.kept)).toHaveCount(1);
    const before = await main(page).locator(".qp-stop").innerText();
    await page.reload();
    await ready(page);
    await expect(heading(page)).toHaveText("Day 42");
    expect(await main(page).locator(".qp-stop").innerText()).toBe(before);
    // While the clock runs, its decision is made already.
    await decide(page, ["agent:check"]);
    await page.reload();
    await ready(page);
    await expect(heading(page)).toHaveText("Day 70");
  });

  test("a game with older figures is not played on, and the page says so", async ({
    page,
  }) => {
    await page.addInitScript(
      ([key, value]) => sessionStorage.setItem(key!, value!),
      [
        KEY,
        JSON.stringify({ version: RECORD.version - 1, decisions: AT_DAY_14 }),
      ]
    );
    await open(page);
    await expect(heading(page)).toHaveText(TITLE);
    await expect(main(page).getByText(PAGE.corrected)).toBeVisible();
  });

  test("with storage switched off the game goes on, and does not say that it is kept", async ({
    page,
  }) => {
    // What a browser does whose visitor blocks site data: even the name of the storage is refused.
    await page.addInitScript(() => {
      for (const name of ["sessionStorage", "localStorage"]) {
        Object.defineProperty(window, name, {
          get() {
            throw new DOMException("Site data is blocked", "SecurityError");
          },
        });
      }
    });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await open(page);
    let stops = 0;
    await playGame(page, TYPICAL.first, {
      stop: async () => {
        stops += 1;
        await expect(
          main(page).getByText("“To others” is what you pay")
        ).toHaveCount(1);
        await expect(main(page).getByText(PAGE.kept)).toHaveCount(0);
      },
    });
    expect(stops).toBe(4);
    await expect(heading(page)).toContainText("day 141 against day 148");
    expect(errors).toEqual([]);
  });

  test("without a script the first screen is whole, and says what is missing", async ({
    browser,
    storageState,
    baseURL,
  }) => {
    const context = await browser.newContext({
      javaScriptEnabled: false,
      storageState,
      baseURL,
      viewport: PHONE,
    });
    const page = await context.newPage();
    await page.goto("/play");
    // Playwright finds no text inside <noscript>, so these go by their class.
    const notes = main(page).locator(".qp-loading:visible");
    await expect(notes).toHaveCount(1);
    await expect(notes).toHaveText(PAGE.noScript);
    await expect(heading(page)).toHaveText(TITLE);
    await expect(main(page).getByText(FIRST.advertising)).toBeVisible();
    await expect(main(page).getByText(firstHint())).toBeVisible();
    await expect(answers(page)).toHaveCount(3);
    for (const month of [
      "$22,000 a month",
      "$39,000 a month",
      "$59,000 a month",
    ]) {
      await expect(
        answers(page).getByText(month, { exact: true })
      ).toBeVisible();
    }
    for (const one of await answers(page).all())
      await expect(one).toBeDisabled();
    await context.close();
  });

  test("with reduced motion an answer leads straight to the next stop", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await open(page);
    await settle(page);
    await team(page, "four").click();
    await expect(heading(page)).toHaveText("Day 14");
    await expect(skipButton(page)).toHaveCount(0);
    // Nobody has seen the clock say where the first answer led.
    await expect(main(page).locator(".qp-told")).toHaveText(
      /^With four people you finish on day 206, /
    );
    await settle(page);
    await answer(page, "take:developer").click();
    await expect(heading(page)).toHaveText("Day 42");
    await expect(skipButton(page)).toHaveCount(0);
    await expect(main(page).locator(".qp-told")).toHaveText(/^Last decision: /);
    expect(
      await page.evaluate(
        () =>
          document.getAnimations().filter((one) => one.playState === "running")
            .length
      )
    ).toBe(0);
  });

  test("a whole game can be played by keyboard", async ({ page }) => {
    await open(page);
    /** Tab until the wanted control has the focus, as somebody without a mouse gets there. */
    const tabTo = async (target: ReturnType<typeof answer>) => {
      for (let i = 0; i < 40; i++) {
        if (await target.evaluate((one) => one === document.activeElement))
          return;
        await page.keyboard.press("Tab");
      }
      throw new Error(`Tab never comes to ${await target.innerText()}`);
    };
    const pressEnter = async () => {
      await settle(page);
      await page.keyboard.press("Enter");
    };
    await tabTo(team(page, "four"));
    await pressEnter();
    await expect(skipButton(page)).toBeFocused();
    await pressEnter();
    await expect(heading(page)).toHaveText("Day 14");
    await expect(heading(page)).toBeFocused();
    await expect(page.getByRole("status").first()).toContainText(
      "Day 14. Halvorn: $4,090 to us"
    );

    // A desk opens, its answers follow, and closing it gives the focus back to it.
    await tabTo(deskButton(page, "build"));
    await pressEnter();
    await expect(deskButton(page, "build")).toHaveAttribute(
      "aria-expanded",
      "true"
    );
    await expect(deskButton(page, "build")).toBeFocused();
    const back = main(page).getByRole("button", { name: BUTTONS.suggestions });
    await tabTo(back);
    await pressEnter();
    await expect(back).toHaveCount(0);
    await expect(deskButton(page, "build")).toBeFocused();

    // Two decisions at one stop; what was pressed is gone, so the focus goes to where things stand.
    await tabTo(several(page));
    await settle(page);
    await page.keyboard.press("Space");
    await expect(several(page)).toBeChecked();
    await page.keyboard.press("Shift+Tab");
    await expect(answer(page, null)).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await pressEnter();
    await expect(main(page).getByText(/^Decided for day 14: /)).toBeVisible();
    await expect(standing(page)).toBeFocused();
    await tabTo(main(page).getByRole("button", { name: /^That is all/ }));
    await pressEnter();

    for (let stops = 0; stops < 6; stops++) {
      await expect(skipButton(page)).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(heading(page)).toBeFocused();
      if ((await screenOf(page)).screen === "end") break;
      await tabTo(answer(page, null));
      await pressEnter();
    }
    await expect(heading(page)).toContainText("with Halvorn");
    // To our own best game and back; each time the focus goes to the result.
    const result = await heading(page).innerText();
    await tabTo(main(page).locator(".qp-folds summary").first());
    await pressEnter();
    await tabTo(
      main(page).getByRole("button", { name: BUTTONS.showGame }).last()
    );
    await pressEnter();
    await expect(heading(page)).toBeFocused();
    await expect(heading(page)).not.toHaveText(result, { useInnerText: true });
    await page.keyboard.press("Shift+Tab");
    await pressEnter();
    await expect(heading(page)).toHaveText(result, { useInnerText: true });
    await expect(heading(page)).toBeFocused();
    await tabTo(main(page).getByRole("button", { name: BUTTONS.again }));
    await pressEnter();
    await expect(heading(page)).toHaveText(TITLE);
    await expect(heading(page)).toBeFocused();
    await expect(
      main(page).getByText(/^Last time: done on day /)
    ).toBeVisible();
  });
});

/** What an analytics script learns at one moment. */
interface LearntFromPage {
  what: string;
  more: unknown[];
  address: string;
  title: string;
}

test("nothing of the game leaves this browser tab, analytics included", async ({
  context,
  baseURL,
}) => {
  interface Sent {
    /** Method and address, without the token that Next gives a page it loads ahead. */
    what: string;
    all: string;
  }
  // Later routes come first, so this takes the place of `withoutAnalytics`.
  const hits = await recordAnalytics(context);
  /** One visit of the same length, with a game or without. */
  const visit = async (play: boolean) => {
    hits.length = 0;
    const tab = await context.newPage();
    const sent: Sent[] = [];
    const note = (what: string, body: string) =>
      sent.push({
        what,
        all: `${what} ${body}`.replace(/%([2-7][0-9a-f])/gi, (_, code) =>
          String.fromCharCode(parseInt(code, 16))
        ),
      });
    await open(tab, { size: PHONE });
    const state = () =>
      tab.evaluate(async () => ({
        address: location.href,
        title: document.title,
        steps: history.length,
        name: window.name,
        cookie: document.cookie,
        local: Object.entries(localStorage),
        session: Object.entries(sessionStorage),
        databases: (await indexedDB.databases()).map(({ name }) => name),
      }));
    const before = await state();
    tab.on("request", (request: Request) => {
      const url = new URL(request.url());
      url.searchParams.delete("_rsc");
      note(
        `${request.method()} ${url.href}`,
        `${request.url()} ${JSON.stringify(request.headers())} ${request.postData() ?? ""}`
      );
    });
    tab.on("websocket", (socket) => {
      note(`SOCKET ${socket.url()}`, "");
      socket.on("framesent", ({ payload }) =>
        note(`SOCKET ${socket.url()}`, String(payload))
      );
    });
    if (play) {
      await playGame(tab, TYPICAL.first, { onward: arrive });
      const better = await openFold(tab, betterButton(false));
      await settle(tab);
      await better
        .getByRole("button", { name: BUTTONS.showGame })
        .last()
        .click();
      await settle(tab);
      await openFold(tab, BUTTONS.figures);
      const own = await openFold(tab, OWN_FIGURES.title);
      await own.locator("summary").filter({ hasText: "People (" }).click();
      await own
        .getByRole("textbox", { name: /^Pay of a developer/ })
        .fill("87654");
      await expect(own.getByText(/^We read: €87,654/)).toBeVisible();
      await expect(own.getByText(/^Estimate from your own/)).toBeVisible();
      await main(tab).getByRole("button", { name: BUTTONS.copy }).click();
      await expect(tab.locator(".qp-copied")).toBeVisible();
    }
    // As long as the game lasts, and at least one round of everything the page does from time to time.
    for (let i = 0; i < 4; i++) await pass(tab, 30_000);
    // At its end Next loads the pages ahead that the footer links to.
    await tab.evaluate(() =>
      window.scrollTo({ top: document.body.scrollHeight, behavior: "instant" })
    );
    await expect(async () => {
      await pass(tab, 500);
      expect(sent.some(({ what }) => what.endsWith("/responsible-use"))).toBe(
        true
      );
    }).toPass();
    await tab.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    const after = await state();
    await tab.close();
    return { sent, before, after, analytics: [...hits] };
  };
  const idle = await visit(false);
  const game = await visit(true);

  // The same page is loaded and asked as without a game.
  const usual = new Set(idle.sent.map(({ what }) => what));
  expect(usual.size).toBeGreaterThan(0);
  expect(
    [...new Set(game.sent.map(({ what }) => what))].filter(
      (what) => !usual.has(what)
    )
  ).toEqual([]);
  // And what is sent there says nothing of it: no answer, no day, no amount.
  const ofTheGame = new RegExp(
    [
      KEY,
      "(take|agent|freelance|less|scrum):",
      '\\["four"\\]',
      "four people",
      "\\$253,65",
      "\\$18,81",
      "87[.,]?654",
      ...TYPICAL.first.flatMap(([, choices]) =>
        choices.map((choice) => titleOf(choice))
      ),
    ].join("|"),
    "i"
  );
  expect(ofTheGame.test(JSON.stringify(TYPICAL.first))).toBe(true);
  expect(game.sent.filter(({ all }) => ofTheGame.test(all))).toEqual([]);

  // Both analytics services are there. What the page hands them is the same as without a game, and all
  // that they can read beside it is the address and the title, which a game never changes.
  const { origin } = new URL(baseURL!);
  for (const to of ["google", "vercel"] as const) {
    const [idleHits, gameHits] = [idle, game].map(({ analytics }) =>
      analytics
        .filter((hit) => hit.to === to)
        .map(({ text }) => JSON.parse(text))
    ) as [LearntFromPage[], LearntFromPage[]];
    const given = (learnt: LearntFromPage[]) =>
      learnt
        .filter(({ what }) => what === "given")
        // Google's first message is the time.
        .map(({ more }) => (more[0] === "js" ? ["js"] : more));
    expect(given(idleHits).length, to).toBeGreaterThan(0);
    expect(given(gameHits), to).toEqual(given(idleHits));
    expect(
      gameHits.filter(({ what }) => what === "click").length
    ).toBeGreaterThan(TYPICAL.first.length);
    expect(
      new Set(gameHits.map(({ address, title }) => `${address} ${title}`)),
      to
    ).toEqual(new Set([`${origin}/play ${PAGE.title}`]));
  }
  expect(game.analytics.filter(({ text }) => ofTheGame.test(text))).toEqual([]);

  // The game adds the one entry of this tab. Without a game the site keeps what it keeps of every page.
  const { session: sessionBefore, ...restBefore } = game.before;
  const { session: sessionAfter, ...restAfter } = game.after;
  expect(restAfter).toEqual(restBefore);
  const before = new Map(sessionBefore);
  const usualKeys = new Set(idle.after.session.map(([key]) => key));
  expect(usualKeys.has(KEY)).toBe(false);
  const added = sessionAfter.filter(
    ([key, value]) => before.get(key) !== value
  );
  expect(added.filter(([key]) => !usualKeys.has(key))).toEqual([
    [
      KEY,
      JSON.stringify({ version: RECORD.version, decisions: TYPICAL.first }),
    ],
  ]);
  expect(
    added.filter(([key, value]) => key !== KEY && ofTheGame.test(value))
  ).toEqual([]);
});

test.describe("Accessibility", () => {
  for (const size of [PHONE, LAPTOP]) {
    test(`every screen keeps the rules of axe, ${nameOf(size)}`, async ({
      page,
    }) => {
      await open(page, { size });
      const faults: Record<string, string[]> = {};
      faults.first = await accessibilityFaults(page);
      await settle(page);
      await team(page, "two").click();
      await expect(skipButton(page)).toBeVisible();
      await pass(page, 4 * DAY);
      faults.clock = await accessibilityFaults(page);
      await expect(skipButton(page)).toBeVisible();
      await skip(page);
      faults.stop = await accessibilityFaults(page);
      await main(page)
        .getByRole("button", { name: /^Bill so far/ })
        .click();
      faults.bill = await accessibilityFaults(page);
      await settle(page);
      await deskButton(page, "build").click();
      faults.desk = await accessibilityFaults(page);
      await settle(page);
      await main(page).getByRole("button", { name: BUTTONS.toTheEnd }).click();
      await expect(
        main(page).getByRole("link", { name: BUTTONS.order })
      ).toBeVisible();
      faults.end = await accessibilityFaults(page);
      await settle(page);
      await openEveryFold(page);
      await main(page)
        .getByRole("button", { name: BUTTONS.showGame })
        .last()
        .click();
      await expect(main(page).locator(".qp-shown")).toBeVisible();
      await openEveryFold(page);
      faults.other = await accessibilityFaults(page);
      expect(faults).toEqual({
        first: [],
        clock: [],
        stop: [],
        bill: [],
        desk: [],
        end: [],
        other: [],
      });
    });
  }
});

/** One thing that the UI Bridge knows of the page: its text, and where it is. */
interface Known {
  id: string;
  text: string;
  top: number;
  bottom: number;
}
const readThroughUiBridge = async (page: Page): Promise<Known[]> => {
  // It looks at the page again a moment after every change.
  await pass(page, 2_000);
  return page.evaluate(async () => {
    const snapshot = (await window.__uiBridgeInjected!.execute(
      "getControlSnapshot",
      {}
    )) as {
      elements: Array<{
        id: string;
        label?: string;
        state: {
          visible?: boolean;
          textContent?: string;
          accessibleName?: string;
          rect: { top: number; bottom: number };
        };
      }>;
    };
    return snapshot.elements
      .filter(({ state }) => state.visible)
      .map(({ id, label, state }) => ({
        id,
        text: [state.textContent, state.accessibleName, label].join(" | "),
        top: state.rect.top,
        bottom: state.rect.bottom,
      }));
  });
};

test.describe("The first-screen table, read through the UI Bridge", () => {
  /** What stands on the screen without scrolling; `begins` for what only has to start there. */
  const expectOnScreen = (
    known: readonly Known[],
    { height }: Size,
    wanted: ReadonlyArray<string | RegExp>,
    begins: ReadonlyArray<string | RegExp> = []
  ) => {
    const fits = (what: string | RegExp, isWhole: boolean) =>
      known.some(
        ({ text, top, bottom }) =>
          (typeof what === "string" ? text.includes(what) : what.test(text)) &&
          top >= HEADER - 1 &&
          (isWhole ? bottom : top + 44) <= height
      );
    const missing = [
      ...wanted.filter((what) => !fits(what, true)),
      ...begins.filter((what) => !fits(what, false)),
    ];
    expect(missing.map(String)).toEqual([]);
  };

  for (const size of SIZES) {
    test(`before the first answer, and at a stop, ${nameOf(size)}`, async ({
      page,
    }) => {
      await addUiBridge(page);
      await open(page, { size });
      const introductions = (["you", "halvorn"] as const).map(
        (who) =>
          `${FIRST[who].name}${FIRST[who][isWide(size) ? "wide" : "narrow"]}`
      );
      const months = [
        /Two people.*\$22,000/,
        /Four people.*\$39,000/,
        /Six people.*\$59,000/,
      ];
      const isTiny = size === SMALLEST;
      expectOnScreen(
        await readThroughUiBridge(page),
        size,
        [
          FIRST.advertising,
          TITLE,
          isTiny ? FIRST.taskShort : FIRST.task,
          ...introductions,
          FIRST.goal,
          FIRST.question,
          ...(size === PHONE ? months : []),
          // The evaluator's row, at a desk.
          ...(isWide(size)
            ? [
                /Companies and days are invented, your costs estimated/,
                "About $42,000 plus VAT is the price we really ask, from businesses only",
                "We have not finished a project at this price yet",
                /^What makes Halvorn look better here: its AI agents do most of the work, while yours only helps\. We count your people as if other projects needed them\. And we chose the size of the program\./,
                new RegExp(`^${BUTTONS.figures}`),
              ]
            : []),
        ],
        isTiny ? months.slice(0, 1) : []
      );
      // At every width the figures are one press away.
      await expect(main(page).getByText(figuresCount())).toBeVisible();
      const figures = await openFold(page, BUTTONS.figures);
      await expect(figures.getByText(figuresIntro())).toBeVisible();
      await expect(figures.locator("dt:visible")).toHaveText([
        "What Halvorn pays",
        "Work in the program, for one person without an AI agent",
        "Your own people",
        "Your AI agent",
      ]);
      await expectTidy(page, "the figures on the first screen");
      await figures.locator("summary").first().click();

      await settle(page);
      await team(page, "four").click();
      await skip(page);
      const both = (day: 14 | 42) => {
        const at = RECORD.inFull[Object.keys(RECORD.inFull)[0]!]!.at.find(
          (stop) => stop.day === day
        )!;
        const paid = dollars(RECORD.halvorn[day]!);
        return [
          `Day ${day}`,
          new RegExp(
            `Halvorn.*% done.*\\${paid} to us.*0 days of its people.*\\$45,500`
          ),
          new RegExp(
            `You.*% done.*\\${dollars(at.out)} to others.*${at.days} days of your people.*\\${dollars(at.bill)}`
          ),
          ...["Plan", "Build", "Check", "Test"].map(
            (desk) => new RegExp(`^${desk}`)
          ),
        ];
      };
      const marked = /In two weeks, \d+ days of work wait here/;
      const track = /Halvorn \d+You \d+/;
      const reason = /Work piles up at Build/;
      const fourth = /^Leave it as it is/;
      const day14 = await readThroughUiBridge(page);
      const offered = await answers(page).locator(".qp-a").allInnerTexts();
      expect(offered).toHaveLength(4);
      expectOnScreen(
        day14,
        size,
        [
          ...both(14),
          track,
          marked,
          /^New for both/,
          /You now finish on day \d+/,
          reason,
          ...(isTiny ? [] : [...offered.slice(0, -1), fourth]),
        ],
        isTiny ? offered.slice(0, 1) : []
      );

      await decide(page, ["take:developer"]);
      await skip(page);
      const day42 = await readThroughUiBridge(page);
      const then = await answers(page).locator(".qp-a").allInnerTexts();
      expectOnScreen(day42, size, [
        ...both(42),
        track,
        /^Last decision: /,
        /As things stand you finish on day \d+/,
        ...(isTiny ? then.slice(0, 1) : then),
        ...(isWide(size)
          ? [
              /\+\$9,?\d+ in four weeks|\+\$8,?\d+ in four weeks/,
              /\+\d+ days in four weeks/,
            ]
          : []),
        ...(size === DESKTOP ? [/^What happened since day 14/] : []),
      ]);
      if (size === DESKTOP) {
        await expect(
          main(page)
            .locator("details")
            .filter({ hasText: /^What happened/ })
        ).toHaveAttribute("open", "");
      }
    });
  }
});

test("a game in real time arrives by itself, without an error", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.stack ?? error.message));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    /**
     * Not the game's: the site asks the backend on every page who is signed in. When that fails, the
     * browser says so, and so does the site's sign-in. The game asks for nothing.
     */
    const text = message.text();
    const { pathname } = new URL(message.location().url || "about:blank");
    const isBackend =
      (text.startsWith("Failed to load resource") &&
        pathname.startsWith("/api/")) ||
      text.startsWith("[AuthService] getCurrentUser failed:");
    if (!isBackend) errors.push(`${text} (${message.location().url})`);
  });
  await page.setViewportSize(PHONE);
  await page.goto("/play");
  await ready(page);
  await team(page, "six").click();
  await expect(skipButton(page)).toBeVisible();
  await expect(heading(page)).toHaveText("Day 14", { timeout: 15_000 });
  await expect(skipButton(page)).toHaveCount(0);
  for (let stops = 0; stops < 6; stops++) {
    // A press within 0.4 s of the new stop counts for nothing, so this presses until one counts.
    await expect(async () => {
      await answer(page, null).click({ timeout: 1_000 });
      await expect(skipButton(page)).toBeVisible({ timeout: 300 });
    }).toPass();
    await expect(async () => {
      await page.keyboard.press("Escape");
      await expect(skipButton(page)).toHaveCount(0, { timeout: 300 });
    }).toPass();
    if ((await screenOf(page)).screen === "end") break;
  }
  await expect(
    main(page).getByRole("link", { name: BUTTONS.order })
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test("who has the game open can finish it after the page was switched off, and describe a project", async ({
  page,
}) => {
  await open(page);
  // What the server answers once the switch is off.
  await page.route(
    (url) => url.pathname === "/play",
    (route) => route.fulfill({ status: 404, body: "" })
  );
  await playGame(page, TYPICAL.first);
  await expect(heading(page)).toContainText("You kept up with Halvorn.");
  await settle(page);
  await main(page).getByRole("link", { name: BUTTONS.order }).click();
  await expect(page).toHaveURL((url) => url.pathname + url.hash === "/#start");
  await pass(page, 2_000);
  await expect(
    page.getByRole("textbox", { name: "What do you want to build?" })
  ).toBeInViewport();
});

test.describe("With a sign-in", () => {
  // Back to the session of `auth.setup.ts`, which the project sets.
  test.use({ storageState: undefined });

  test("the page opens, too", async ({ page, context }) => {
    expect((await context.cookies()).length).toBeGreaterThan(0);
    await open(page);
    await settle(page);
    await team(page, "two").click();
    await expect(skipButton(page)).toBeVisible();
    expect(new URL(page.url()).pathname).toBe("/play");
  });
});
