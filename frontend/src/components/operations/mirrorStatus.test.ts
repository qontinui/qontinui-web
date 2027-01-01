import { describe, expect, it } from "vitest";
import { mirrorStatusView, mirrorTitle, mirrorToneClass } from "./mirrorStatus";

describe("mirrorStatusView", () => {
  it.each([
    ["synced", "synced", "success"],
    ["drifting", "drifting", "warning"],
    ["stale", "stale", "warning"],
    ["error", "error", "destructive"],
    ["deleted", "deleted", "destructive"],
    ["unknown", "unknown", "secondary"],
    ["from-a-newer-backend", "from-a-newer-backend", "secondary"],
    ["toString", "toString", "secondary"],
    ["", "unknown", "secondary"],
  ])("%j reads %s in %s", (status, label, tone) => {
    expect(mirrorStatusView(status)).toEqual({ label, tone });
  });
});

describe("mirrorToneClass", () => {
  it.each([
    ["success", "text-green-400"],
    ["warning", "text-yellow-300"],
    ["destructive", "text-red-300"],
    ["secondary", "text-muted-foreground"],
  ] as const)("%s carries %s", (tone, cls) => {
    expect(mirrorToneClass(tone).split(" ")).toContain(cls);
  });
});

describe("mirrorTitle", () => {
  it.each([
    [null, undefined],
    [{}, undefined],
    [{ error: "" }, undefined],
    [{ error: "x" }, "x"],
    [{ fetch_error: "y" }, "y"],
    [{ error: "x", fetch_error: "y" }, "x"],
  ])("%j gives %j", (mirror, title) => {
    expect(mirrorTitle(mirror)).toBe(title);
  });
});
