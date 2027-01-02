import { describe, expect, it } from "vitest";
import { followUpResult, itemsOf, stateWords } from "./recordedItems";

describe("stateWords", () => {
  it("says in plain words how an item stands, and keeps one it does not know", () => {
    expect(stateWords("landed")).toBe("done");
    expect(stateWords("watched")).toBe("handed on");
    expect(stateWords("recorded")).toBe("only written down");
    expect(stateWords("owed")).toBe("still to do");
    expect(stateWords("reserved")).toBe("waits for you");
    expect(stateWords("unproven")).toBe("could not be proved");
    expect(stateWords("sent_back")).toBe("sent back");
  });
});

describe("itemsOf", () => {
  it("reads one item without a list around it, and what a run only did", () => {
    const newsletter = { text: "the newsletter", state: "owed", proof: null };
    const item = { item: "the newsletter", state: "owed" };
    expect(itemsOf(item)).toMatchObject([newsletter]);
    const sent = { did: "sent the newsletter", state_after: "landed" };
    expect(itemsOf([sent])).toMatchObject([
      { text: "sent the newsletter", state: "landed", proof: null },
    ]);
    expect(itemsOf(undefined)).toEqual([]);
  });

  it("drops a proof that only says the state again", () => {
    const proof = { verdict: "landed", read_at: "2027-01-02T12:00:00Z" };
    const item = { item: "the newsletter", state: "landed", proof };
    expect(itemsOf([item])).toMatchObject([
      { state: "landed", proof: null, proofReadAt: proof.read_at },
    ]);
    expect(
      itemsOf([{ ...item, proof: { ...proof, verdict: "it is on main" } }])
    ).toMatchObject([{ proof: "it is on main" }]);
  });
});

describe("followUpResult", () => {
  const items = (...states: (string | null)[]) =>
    itemsOf(states.map((state) => ({ item: "the newsletter", state })));
  const became = (...states: (string | null)[]) =>
    followUpResult("A", items(...states), false);

  it("is open while anything of it is", () => {
    expect(became("landed", "owed")).toBe("open");
    expect(became("watched", "unproven")).toBe("open");
    expect(became("recorded")).toBe("open");
    expect(became("reserved", "landed")).toBe("open");
  });

  it("is done before it is handed on", () => {
    expect(became("landed", "watched")).toBe("done");
    expect(became("watched")).toBe("handed_on");
  });

  it("is not guessed from a record without a state", () => {
    expect(became(null)).toBe("not_recorded");
    expect(became()).toBe("not_recorded");
    expect(became("a word of its own")).toBe("not_recorded");
  });

  it("is handed on when the record says so and lists no item", () => {
    expect(followUpResult("A", [], true)).toBe("handed_on");
    expect(followUpResult("A", items("owed"), true)).toBe("open");
  });

  it("was already done when nothing was left, whatever is written down", () => {
    expect(followUpResult("E", [], false)).toBe("already_done");
    expect(followUpResult("E", items("recorded"), false)).toBe("already_done");
    expect(followUpResult("E", items("landed", "owed"), false)).toBe("open");
    expect(followUpResult("U", items("landed"), false)).toBe("unreadable");
  });
});
