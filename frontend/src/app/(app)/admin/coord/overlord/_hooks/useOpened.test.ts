import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { activityLine, decisionId, sessionId } from "../__fixtures__/activity";
import { asksBeforeYouLeave } from "../_shared/__fixtures__/navigation";
import { ACTIVITY_PAGE } from "../_shared/links";
import { useOpened } from "./useOpened";

const [ONE, TWO] = [activityLine(1), activityLine(2)];
const EMPTY = { answer: null, comment: "" };
const CHOSEN = { answer: "work_left" as const, comment: "" };
const WORDS = { answer: null, comment: "not done yet" };

const mount = () =>
  renderHook(({ answered }) => useOpened(({ id }) => id === answered), {
    initialProps: { answered: "" },
  });
type Opened = ReturnType<typeof mount>["result"];
/** Opens the form of line 1, and writes in it. */
const write = ({ current: { write: to } }: Opened) =>
  act(() => {
    to(ONE, EMPTY);
    to(ONE, WORDS);
  });
const ids = (lines: readonly { id: string }[]) => lines.map(({ id }) => id);

beforeEach(() => window.history.replaceState(null, "", ACTIVITY_PAGE));

describe("useOpened", () => {
  it("puts the line that you open into the address, and takes it out again", () => {
    const { result } = mount();
    act(() => result.current.choose(ONE));
    expect(result.current.chosen).toBe(ONE);
    expect(window.location.search).toBe(
      `?decision=${decisionId(1)}&session=${sessionId(1)}`
    );
    act(() => result.current.choose(null));
    expect(result.current.chosen).toBeNull();
    expect(window.location.href).toMatch(/\/overlord$/);
  });

  it("leaves the address alone that led you to a line", () => {
    const { result } = mount();
    act(() => result.current.arrive(ONE));
    expect(result.current.chosen).toBe(ONE);
    expect(window.location.search).toBe("");
  });

  it("keeps what was written while its line is closed, and holds that line", () => {
    const { result } = mount();
    write(result);
    expect(result.current.chosen).toBe(ONE);
    act(() => result.current.choose(TWO));
    expect(result.current.formOf(TWO)).toBeNull();
    expect(result.current.formOf(ONE)).toEqual(WORDS);
    expect(ids(result.current.held)).toEqual([decisionId(1)]);
  });

  it("lets the browser ask before you leave, as long as your words are not sent", () => {
    const { result } = mount();
    act(() => result.current.write(ONE, { ...EMPTY, comment: "said before" }));
    expect(asksBeforeYouLeave()).toBe(false);
    act(() => result.current.write(ONE, WORDS));
    act(() => result.current.choose(TWO));
    expect(asksBeforeYouLeave()).toBe(true);
    act(() => result.current.write(ONE, null));
    expect(asksBeforeYouLeave()).toBe(false);
  });

  it("holds a line without words of yours only while it is open", () => {
    const { result } = mount();
    act(() => result.current.write(ONE, CHOSEN));
    expect(ids(result.current.held)).toEqual([decisionId(1)]);
    act(() => result.current.choose(TWO));
    expect(result.current.held).toEqual([]);
    expect(result.current.formOf(ONE)).toEqual(CHOSEN);
  });

  it("closes a form without opening its line", () => {
    const { result } = mount();
    write(result);
    act(() => result.current.choose(TWO));
    act(() => result.current.write(ONE, null));
    expect(result.current.chosen).toBe(TWO);
    expect(result.current.formOf(ONE)).toBeNull();
    expect(result.current.held).toEqual([]);
  });

  it("holds the line that you have answered until you leave it", () => {
    const { result, rerender } = mount();
    act(() => result.current.choose(ONE));
    expect(result.current.held).toEqual([]);
    rerender({ answered: decisionId(1) });
    expect(ids(result.current.held)).toEqual([decisionId(1)]);
    act(() => result.current.choose(TWO));
    expect(result.current.held).toEqual([]);
  });
});
