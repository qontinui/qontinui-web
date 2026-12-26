import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiConfig } from "@/services/api-config";
import {
  PROPOSAL_MAX,
  PROPOSAL_MIN,
  check,
  sendProposal,
  type ProposalForm,
} from "./send-proposal";

const FORM: ProposalForm = {
  proposal: "A booking system for our 12 physiotherapy clinics.",
  name: "Ana Ruiz",
  email: "ana@clinic.example",
  company: "",
  website: "",
};
const fetchMock = vi.fn<typeof fetch>();
const answer = (status: number, body?: unknown) =>
  fetchMock.mockResolvedValueOnce(
    new Response(body === undefined ? null : JSON.stringify(body), { status })
  );

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("what the form can tell before anything is sent", () => {
  it("nothing is wrong with a complete proposal, with or without a company", () => {
    expect(check(FORM)).toEqual({});
    expect(check({ ...FORM, company: "Clinic Group" })).toEqual({});
  });

  it("names every field that is missing", () => {
    expect(
      Object.keys(
        check({ proposal: "", name: " ", email: "", company: "", website: "" })
      ).sort()
    ).toEqual(["email", "name", "proposal"]);
  });

  it("wants a proposal of the length the server wants, not counting spaces around it", () => {
    const words = (length: number) => "x".repeat(length);
    expect(
      check({ ...FORM, proposal: `  ${words(PROPOSAL_MIN - 1)}  ` }).proposal
    ).toBeTruthy();
    expect(
      check({ ...FORM, proposal: words(PROPOSAL_MIN) }).proposal
    ).toBeUndefined();
    // Counted as the server counts: a character outside the basic plane is one, not two.
    expect(
      check({ ...FORM, proposal: "😀".repeat(PROPOSAL_MAX) }).proposal
    ).toBeUndefined();
    expect(
      check({ ...FORM, proposal: words(PROPOSAL_MAX + 1234) }).proposal
    ).toMatch(/shorten.* 8,000 .* 9,234 /);
  });

  it("tells a missing email address from a mistyped one", () => {
    expect(check({ ...FORM, email: " " }).email).toMatch(/enter your email/);
    expect(check({ ...FORM, email: "ana@clinic" }).email).toMatch(
      /check this email/
    );
  });

  it.each([
    "ana",
    "ana@",
    "@clinic.example",
    "ana@clinic",
    "ana ruiz@clinic.example",
    "a@b@c.example",
  ])("does not take %s for an email address", (email) =>
    expect(check({ ...FORM, email }).email).toBeTruthy()
  );
  it("takes an address with spaces around it", () => {
    expect(
      check({ ...FORM, email: "  ana.ruiz+qontinui@clinic.example " }).email
    ).toBeUndefined();
  });
});

describe("sending the proposal", () => {
  it("sends the fields the server knows, without the visitor's cookies", async () => {
    answer(201, {
      reference: "QP-7F3K9M",
      received_at: "2026-12-25T21:00:00Z",
    });
    const result = await sendProposal({
      ...FORM,
      email: " ana@clinic.example ",
      company: "  ",
    });
    expect(result).toEqual({ kind: "sent", reference: "QP-7F3K9M" });
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe(`${ApiConfig.API_BASE_URL}/api/v1/project-proposals`);
    expect(init).toMatchObject({ method: "POST", credentials: "omit" });
    expect(JSON.parse(String(init?.body))).toEqual({
      proposal: FORM.proposal,
      name: "Ana Ruiz",
      email: "ana@clinic.example",
      company: null,
      website: "",
    });
  });

  it("names the submission, so that the server can tell a repeat", async () => {
    answer(201, { reference: "QP-7F3K9M" });
    await sendProposal(FORM, "0b7c6f0e-3f0d-4a53-9a51-6f3c1d2e4b5a");
    const [, init] = fetchMock.mock.calls[0] ?? [];
    expect(JSON.parse(String(init?.body)).submission_id).toBe(
      "0b7c6f0e-3f0d-4a53-9a51-6f3c1d2e4b5a"
    );
  });

  it("says a proposal was sent only when it has the server's reference", async () => {
    answer(201, {});
    expect(await sendProposal(FORM)).toEqual({ kind: "failed" });
    answer(200, { reference: "QP-7F3K9M" });
    expect(await sendProposal(FORM)).toEqual({ kind: "failed" });
  });

  it("puts a refusal at the fields the server names", async () => {
    answer(422, {
      error: "VALIDATION_ERROR",
      details: [{ field: "body.email" }, { field: "body.name" }],
    });
    const result = await sendProposal(FORM);
    expect(result).toEqual({
      kind: "refused",
      errors: { email: expect.any(String), name: expect.any(String) },
    });
  });

  it("does not claim to know what is wrong when the server names no field of the form", async () => {
    for (const body of [
      { details: [{ field: "body" }] },
      { details: "no" },
      {},
      undefined,
    ]) {
      answer(422, body);
      expect(await sendProposal(FORM)).toEqual({ kind: "failed" });
    }
  });

  it("tells too many from failed", async () => {
    answer(429, { error: "RATE_LIMITED" });
    expect(await sendProposal(FORM)).toEqual({ kind: "too-many" });
    for (const status of [413, 500, 503]) {
      answer(status, { error: "x" });
      expect(await sendProposal(FORM), String(status)).toEqual({
        kind: "failed",
      });
    }
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    expect(await sendProposal(FORM)).toEqual({ kind: "failed" });
  });

  it("does not wait for ever: after half a minute the visitor is told", async () => {
    const giveUp = new AbortController();
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(giveUp.signal);
    fetchMock.mockImplementationOnce(
      (_url, init) =>
        new Promise((_, reject) =>
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason)
          )
        )
    );
    const result = sendProposal(FORM);
    expect(timeout).toHaveBeenCalledWith(30_000);
    giveUp.abort(new DOMException("signal timed out", "TimeoutError"));
    expect(await result).toEqual({ kind: "failed" });
    timeout.mockRestore();
  });
});
