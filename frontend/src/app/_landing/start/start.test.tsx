import {
  act,
  createEvent,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  PROPOSAL_FIELDS,
  clearDraft,
  readDraft,
  restoreDraft,
  saveDraft,
} from "./draft";
import { StartPrompt } from "./start-prompt";
import { WhatHappens } from "./what-happens";

beforeEach(() => window.sessionStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe("the draft on its way to the sign-up page", () => {
  it("comes back as it was written, line breaks and all, each field by itself", () => {
    saveDraft("proposal", "First line.\n\n  Second line.");
    saveDraft("name", "Ana Ruiz");
    expect(readDraft("proposal")).toBe("First line.\n\n  Second line.");
    expect(readDraft("name")).toBe("Ana Ruiz");
    expect(readDraft("email")).toBe("");
  });

  it("leaves nothing behind when it is blank or cleared", () => {
    for (const forget of [
      () => PROPOSAL_FIELDS.forEach((field) => saveDraft(field, "  \n ")),
      clearDraft,
    ]) {
      for (const field of PROPOSAL_FIELDS) saveDraft(field, "Something.");
      expect(window.sessionStorage).toHaveLength(PROPOSAL_FIELDS.length);
      forget();
      expect(window.sessionStorage).toHaveLength(0);
    }
  });

  it("wins over an older text the browser put back into the field", () => {
    const input = document.createElement("input");
    input.value = "Older.";
    saveDraft("name", "Written since.");
    restoreDraft("name", input);
    expect(input.value).toBe("Written since.");
  });

  it("does without storage where the browser has none", () => {
    for (const method of ["getItem", "setItem", "removeItem"] as const) {
      vi.spyOn(Storage.prototype, method).mockImplementation(() => {
        throw new DOMException("denied", "SecurityError");
      });
    }
    expect(() => saveDraft("proposal", "Something.")).not.toThrow();
    expect(() => clearDraft()).not.toThrow();
    expect(readDraft("proposal")).toBe("");
  });
});

describe("the prompt at the end of the landing page", () => {
  const field = () =>
    screen.getByLabelText<HTMLTextAreaElement>("What do you want to build?");

  it("keeps the words in this browser and out of the address", () => {
    render(<StartPrompt />);
    fireEvent.change(field(), {
      target: { value: "A booking system for 12 clinics." },
    });
    const form = field().form as HTMLFormElement;
    expect(new URL(form.action).pathname).toBe("/signup");
    // What the browser itself would put into the address: nothing.
    expect([...new FormData(form).keys()]).toEqual([]);
    const submit = createEvent.submit(form);
    fireEvent(form, submit);
    expect(submit.defaultPrevented).toBe(false);
    expect(readDraft("proposal")).toBe("A booking system for 12 clinics.");
  });

  it("shows what was written before", () => {
    saveDraft("proposal", "Written before.");
    render(<StartPrompt />);
    expect(field().value).toBe("Written before.");
  });

  it("reads the draft again when the browser brings the page back just as it was left", () => {
    const comeBack = (persisted: boolean) =>
      fireEvent(window, Object.assign(new Event("pageshow"), { persisted }));
    render(<StartPrompt />);
    fireEvent.change(field(), { target: { value: "Before." } });
    saveDraft("proposal", "Before, and more on the next page.");
    comeBack(false);
    expect(field().value).toBe("Before.");
    comeBack(true);
    expect(field().value).toBe("Before, and more on the next page.");
    // Sent in the meantime.
    clearDraft();
    comeBack(true);
    expect(field().value).toBe("");
  });

  it("waits for the page's script, and keeps what someone typed before it was there", async () => {
    const page = document.createElement("div");
    document.body.append(page);
    page.innerHTML = renderToString(<StartPrompt />);
    field().value = "Typed early.";
    const go = page.querySelector("button");
    expect(go).toBeDisabled();
    const root = await act(async () => hydrateRoot(page, <StartPrompt />));
    expect(go).toBeEnabled();
    expect(field().value).toBe("Typed early.");
    expect(readDraft("proposal")).toBe("Typed early.");
    await act(async () => root.unmount());
    page.remove();
  });

  it("cuts nothing off a long text: the sign-up page says so when it is too long", () => {
    render(<StartPrompt />);
    expect(field()).not.toHaveAttribute("maxlength");
  });
});

describe("what happens next", () => {
  it("names the three steps, and ticks the first once the proposal was sent", () => {
    const { rerender } = render(<WhatHappens />);
    const steps = () =>
      screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
    expect(steps()).toEqual([
      "You send your proposal",
      "You get a timeline and a cost estimate",
      "You add a card, and the work begins",
    ]);
    expect(document.querySelectorAll("[data-done]")).toHaveLength(0);
    rerender(<WhatHappens sent />);
    expect(steps()[0]).toBe("You sent your proposal");
    expect(document.querySelectorAll("[data-done]")).toHaveLength(1);
  });
});
