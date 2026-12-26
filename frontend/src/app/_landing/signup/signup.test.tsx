import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));
const sendProposal = vi.hoisted(() => vi.fn());
vi.mock("./send-proposal", async (original) => ({
  ...(await original<object>()),
  sendProposal,
}));

import { PROPOSAL_FIELDS, readDraft, saveDraft } from "../start/draft";
import type { SendResult } from "./send-proposal";
import { Signup } from "./signup";

const PROPOSAL =
  "A booking system for our 12 physiotherapy clinics. Patients book online.";
const byLabel = (label: string | RegExp) =>
  screen.getByLabelText<HTMLInputElement | HTMLTextAreaElement>(label);
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(byLabel(label), { target: { value } });
const sendButton = () => screen.getByRole("button", { name: /Send/ });
const complainsAt = () =>
  [...document.querySelectorAll("[aria-invalid=true]")].map((el) => el.id);
function fill() {
  type("What do you want to build?", PROPOSAL);
  type("Your name", "Ana Ruiz");
  type("Email", "ana@clinic.example");
}
const answering = (result: SendResult) =>
  sendProposal.mockResolvedValueOnce(result);

beforeEach(() => {
  window.sessionStorage.clear();
  sendProposal.mockReset();
});

describe("before the page's script has loaded", () => {
  it("the browser cannot submit the form by itself, which would put the proposal into the address", () => {
    const page = document.createElement("div");
    page.innerHTML = renderToString(<Signup />);
    const submitters = page.querySelectorAll<HTMLButtonElement>(
      "button:not([type=button]), input[type=submit]"
    );
    expect(submitters).toHaveLength(1);
    expect(submitters[0]?.disabled).toBe(true);
  });

  it("what someone types is kept, on the page and as the draft", async () => {
    const page = document.createElement("div");
    document.body.append(page);
    page.innerHTML = renderToString(<Signup />);
    const field = page.querySelector("#signup-proposal") as HTMLTextAreaElement;
    const name = page.querySelector("#signup-name") as HTMLInputElement;
    field.value = "Typed early. Then some more.";
    name.value = "Early Bird";
    const root = await act(async () => hydrateRoot(page, <Signup />));
    expect(field.value).toBe("Typed early. Then some more.");
    expect(name.value).toBe("Early Bird");
    expect(readDraft("proposal")).toBe("Typed early. Then some more.");
    expect(readDraft("name")).toBe("Early Bird");
    expect(
      page.querySelector<HTMLButtonElement>("[type=submit]")?.disabled
    ).toBe(false);
    await act(async () => root.unmount());
    page.remove();
  });
});

describe("the sign-up form", () => {
  it("starts with the words written on the landing page", () => {
    saveDraft("proposal", PROPOSAL);
    render(<Signup />);
    expect(byLabel("What do you want to build?").value).toBe(PROPOSAL);
  });

  it("has every field again after a reload, or after a look at the privacy page", () => {
    const { unmount } = render(<Signup />);
    fill();
    type(/^Company/, "Clinic Group");
    unmount();
    render(<Signup />);
    expect(byLabel("What do you want to build?").value).toBe(PROPOSAL);
    expect(byLabel("Your name").value).toBe("Ana Ruiz");
    expect(byLabel("Email").value).toBe("ana@clinic.example");
    expect(byLabel(/^Company/).value).toBe("Clinic Group");
  });

  it("starts empty without a draft, and says what an account and a card have to do with it", () => {
    render(<Signup />);
    expect(byLabel("What do you want to build?").value).toBe("");
    expect(document.body).toHaveTextContent(/No payment now\./);
    expect(document.body).toHaveTextContent(
      /We open accounts by invitation, and yours comes with our answer/
    );
    expect(document.body).toHaveTextContent(
      /You add a card, and the work begins/
    );
    expect(screen.queryByLabelText(/password|card/i)).toBeNull();
  });

  it("shows what is missing at its field, goes to the first, and sends nothing", () => {
    render(<Signup />);
    fireEvent.click(sendButton());
    expect(sendProposal).not.toHaveBeenCalled();
    const field = byLabel("What do you want to build?");
    expect(field).toHaveFocus();
    expect(field).toHaveAccessibleDescription(/describe it in a sentence/);
    expect(complainsAt()).toEqual([
      "signup-proposal",
      "signup-name",
      "signup-email",
    ]);
    // The complaint goes as soon as the visitor starts to mend it.
    type("Email", "a");
    expect(complainsAt()).toEqual(["signup-proposal", "signup-name"]);
  });

  it("says how much too long a proposal is, and does not cut it", () => {
    render(<Signup />);
    fill();
    type("What do you want to build?", "x".repeat(8_001));
    fireEvent.click(sendButton());
    expect(sendProposal).not.toHaveBeenCalled();
    expect(byLabel("What do you want to build?")).toHaveAccessibleDescription(
      /shorten this to 8,000 characters\. It has 8,001 now/
    );
    expect(byLabel("What do you want to build?").value).toHaveLength(8_001);
  });

  it("confirms with the reference, takes the focus there, and forgets the draft", async () => {
    answering({ kind: "sent", reference: "QP-7F3K9M" });
    render(<Signup />);
    fill();
    expect(readDraft("proposal")).toBe(PROPOSAL);
    fireEvent.click(sendButton());
    const heading = await screen.findByRole("heading", {
      level: 1,
      name: "Your proposal is with us.",
    });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(document.querySelector(".ql-sent")).toHaveTextContent(
      /ana@clinic\.example.*QP-7F3K9M.*A booking system/s
    );
    expect(screen.queryByRole("button", { name: /Send/ })).toBeNull();
    expect(screen.getByText("You sent your proposal")).toBeInTheDocument();
    // A long text scrolls in its box, so the keyboard has to reach it.
    expect(
      screen.getByRole("region", { name: "What you sent" })
    ).toHaveAttribute("tabindex", "0");
    for (const field of PROPOSAL_FIELDS)
      expect(readDraft(field), field).toBe("");
  });

  it("sends the same words again as the same submission, and changed words as a new one", async () => {
    render(<Signup />);
    fill();
    const send = async (times: number) => {
      answering({ kind: "failed" });
      fireEvent.click(
        await screen.findByRole("button", { name: "Send proposal" })
      );
      await waitFor(() => expect(sendProposal).toHaveBeenCalledTimes(times));
      await screen.findByRole("button", { name: "Send proposal" });
      return sendProposal.mock.calls[times - 1]?.[1];
    };
    const first = await send(1);
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect(await send(2)).toBe(first);
    fireEvent.change(byLabel("Your name"), { target: { value: "Ana R." } });
    expect(await send(3)).not.toBe(first);
  });

  it("sends once, however often the button is pressed", async () => {
    let finish: (result: SendResult) => void = () => {};
    sendProposal.mockReturnValue(
      new Promise<SendResult>((resolve) => (finish = resolve))
    );
    render(<Signup />);
    fill();
    fireEvent.click(sendButton());
    await screen.findByRole("button", { name: "Sending" });
    fireEvent.click(sendButton());
    fireEvent.submit(byLabel("Your name").form as HTMLFormElement);
    await act(async () => finish({ kind: "sent", reference: "QP-7F3K9M" }));
    expect(sendProposal).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ kind: "too-many" } as const, /not sent.*again in an hour/s],
    // Without an answer nobody knows whether it arrived, and the page must not claim to.
    [{ kind: "failed" } as const, /could not confirm.*still here.*again/s],
  ])(
    "after %o keeps every word and offers another way",
    async (result, message) => {
      answering(result);
      render(<Signup />);
      fill();
      fireEvent.click(sendButton());
      await waitFor(() =>
        expect(screen.getByRole("alert")).toHaveTextContent(message)
      );
      expect(screen.getByRole("alert").querySelector("a")).toHaveAttribute(
        "href",
        expect.stringMatching(/^mailto:info@qontinui\.com/)
      );
      expect(byLabel("What do you want to build?").value).toBe(PROPOSAL);
      expect(byLabel("Email").value).toBe("ana@clinic.example");
      // And it can be sent again.
      answering({ kind: "sent", reference: "QP-7F3K9M" });
      fireEvent.click(sendButton());
      expect(await screen.findByText("QP-7F3K9M")).toBeInTheDocument();
    }
  );

  it("shows the server's refusal at the field it names", async () => {
    answering({
      kind: "refused",
      errors: { email: "Please check this email address." },
    });
    render(<Signup />);
    fill();
    fireEvent.click(sendButton());
    await waitFor(() => expect(byLabel("Email")).toHaveFocus());
    expect(complainsAt()).toEqual(["signup-email"]);
    expect(byLabel("What do you want to build?").value).toBe(PROPOSAL);
  });

  it("hands over the field people cannot see, so the server can tell a program from a person", async () => {
    answering({ kind: "sent", reference: "QP-7F3K9M" });
    render(<Signup />);
    fill();
    const trap = document.querySelector("#signup-more") as HTMLInputElement;
    // A password manager knows what to put into a field called "website", for a person as well.
    expect(trap.name).not.toMatch(/web|url|site|mail|name|company/i);
    expect(trap.closest("[aria-hidden=true]")).not.toBeNull();
    expect(trap.tabIndex).toBe(-1);
    fireEvent.change(trap, { target: { value: "https://spam.example" } });
    fireEvent.click(sendButton());
    await waitFor(() =>
      expect(sendProposal).toHaveBeenCalledWith(
        expect.objectContaining({ website: "https://spam.example" }),
        expect.any(String)
      )
    );
  });
});
