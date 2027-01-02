import { describe, expect, it } from "vitest";
import { NO_CONNECTION_MESSAGE } from "@/services/http-client";
import { verdictFailed, verdictStored } from "./verdictWrite";

const failure = (status: number, body: unknown) =>
  new Error(
    `POST /api/v1/admin/coord/overlord/labels failed: ${status} - ${
      typeof body === "string" ? body : JSON.stringify(body)
    }`
  );

const AT = "2027-01-04T13:05:00Z";

describe("verdictStored", () => {
  it("says when it was written down, and whether the words were kept", () => {
    expect(
      verdictStored({ id: "r", recorded_at: AT, note_stored: true }, true)
    ).toEqual({ state: "stored", at: AT, wordsKept: true });
    expect(
      verdictStored({ id: "r", observed_at: AT, note_stored: false }, true)
    ).toEqual({ state: "stored", at: AT, wordsKept: false });
  });

  it("does not claim that the words were kept when the answer is silent", () => {
    expect(verdictStored({ id: "r" }, true)).toMatchObject({
      wordsKept: false,
    });
    expect(verdictStored(null, true)).toMatchObject({ wordsKept: false });
    expect(verdictStored({ id: "r" }, false)).toMatchObject({
      wordsKept: true,
    });
  });

  it("says that the words before stayed when nothing of yours was to be kept", () => {
    expect(verdictStored({ id: "r", note_stored: false }, false)).toMatchObject(
      { wordsKept: false }
    );
  });
});

const THEIRS = {
  false_finish: true,
  right_answer: "B",
  comment: "I have to pay.",
  meaning: null,
};

describe("verdictFailed", () => {
  it("is overtaken when another verdict was given meanwhile", () => {
    const detail = {
      error: "verdict_changed",
      message: "no label was written",
      verdict: THEIRS,
      recorded_at: "2027-01-02T10:00:00Z",
    };
    expect(verdictFailed(failure(409, { detail }), true)).toMatchObject({
      state: "refused",
      overtaken: { verdict: THEIRS, at: "2027-01-02T10:00:00Z" },
      why: "another answer was given on this decision meanwhile. Its comment: “I have to pay.” Answer again if yours still holds.",
    });
    const silent = { ...detail, verdict: { ...THEIRS, comment: null } };
    expect(verdictFailed(failure(409, { detail: silent }), true)).toMatchObject(
      {
        why: "another answer was given on this decision meanwhile. Look at it. Answer again if yours still holds.",
      }
    );
  });

  it("is stored when only the answer was lost", () => {
    const detail = {
      error: "coord_malformed_label_response",
      write_landed: true,
      note_stored: true,
    };
    expect(verdictFailed(failure(502, { detail }), true)).toEqual({
      state: "stored",
      at: null,
      wordsKept: true,
    });
  });

  it("is unknown when the request may have arrived", () => {
    const unknown = { state: "unknown" };
    const timedOut = { error: "coord_timeout", write_may_have_landed: true };
    expect(verdictFailed(failure(504, { detail: timedOut }), true)).toEqual(
      unknown
    );
    expect(verdictFailed(failure(502, timedOut), true)).toEqual(unknown);
    expect(verdictFailed(failure(502, "<html>"), true)).toEqual(unknown);
    expect(verdictFailed(new TypeError("Failed to fetch"), true)).toEqual(
      unknown
    );
  });

  it("is refused when the route says that nothing was written", () => {
    const refused = (status: number, error: string) =>
      verdictFailed(
        failure(status, { detail: { error, message: error } }),
        true
      );
    expect(refused(502, "coord_unreachable")).toEqual({
      state: "refused",
      why: "coord could not be reached.",
    });
    expect(refused(404, "intervention_not_found")).toEqual({
      state: "refused",
      why: "coord does not hold this decision any more.",
    });
    const timedOut = {
      error: "coord_timeout",
      message: "coord did not answer in time; no label was written",
      write_may_have_landed: false,
    };
    expect(verdictFailed(failure(504, { detail: timedOut }), true)).toEqual({
      state: "refused",
      why: "coord did not answer in time; no label was written",
    });
  });

  it("says that there was no connection, in the words of every page", () => {
    expect(verdictFailed(new Error(NO_CONNECTION_MESSAGE), true)).toEqual({
      state: "refused",
      why: "No connection to the server.",
    });
  });

  it("says who may answer", () => {
    expect(verdictFailed(failure(403, { detail: "forbidden" }), true)).toEqual({
      state: "refused",
      why: "only an administrator of this project can do this.",
    });
  });
});
