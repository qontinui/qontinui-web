import { describe, expect, it } from "vitest";
import { branchTitle, repoShortName } from "./prNames";

describe("repoShortName", () => {
  it.each([
    ["qontinui/qontinui-coord", "coord"],
    ["qontinui/qontinui", "qontinui"],
    ["qontinui/ui-bridge", "ui-bridge"],
    ["acme/qontinui-coord", "qontinui-coord"],
    ["acme/acme-", "acme-"],
    ["coord", "coord"],
  ])("%s is %s", (repo, short) => expect(repoShortName(repo)).toBe(short));
});

describe("branchTitle", () => {
  it.each([
    ["agent/bcf4751acd29-01a2d0684f46/fix-x", "fix-x"],
    ["agent/aa-bb/do/this", "do/this"],
    ["lane/auto-9/1", "lane/auto-9/1"],
    ["agent/my-notes/x", "agent/my-notes/x"],
    ["agent/aa-bb/", "agent/aa-bb/"],
  ])("%s is %s", (branch, title) => expect(branchTitle(branch)).toBe(title));
});
