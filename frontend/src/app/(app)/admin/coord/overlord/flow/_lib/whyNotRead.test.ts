import { describe, expect, it } from "vitest";
import { whyNotRead } from "./whyNotRead";

const answered = (status: number, body: unknown) =>
  whyNotRead(
    new Error(
      `GET /api/v1/operations/coord/overlord/flow failed: ${status} - ${JSON.stringify(body)}`
    )
  );

describe("whyNotRead", () => {
  it("says what coord's answer means, however it is wrapped", () => {
    expect(
      answered(503, { error: "schema_migration_pending", detail: "42P01" })
    ).toBe("Coord's database is not ready for these records yet.");
    expect(answered(502, { detail: { error: "coord_unreachable" } })).toBe(
      "Coord could not be reached."
    );
    expect(answered(504, { refusal: { discriminator: "coord_timeout" } })).toBe(
      "Coord did not answer in time."
    );
  });

  it("names no code that it has no words for", () => {
    expect(answered(422, { error: "invalid_shape" })).toBe(
      "The server answered with error 422."
    );
    expect(
      whyNotRead(new Error("GET /x failed: 500 - <html>busy</html>"))
    ).toBe("The server answered with error 500.");
  });

  it("says that no answer came", () => {
    expect(whyNotRead(new TypeError("Failed to fetch"))).toBe(
      "No connection to the server."
    );
  });
});
