import { describe, expect, it } from "vitest";
import type { RegisteredRepo } from "@/components/sessions/types";
import { matchRegisteredRepo, parseRegisteredRepos } from "./registeredRepos";

function row(repo: string): RegisteredRepo {
  return {
    repo,
    mirror_state: "synced",
    mirror: null,
    last_reconciled_at: null,
    created_at: null,
    owner_source: "registration",
  };
}

describe("parseRegisteredRepos", () => {
  it.each([[[]], [[row("a/b")]], [[row("a/b"), row("a/c")]]])(
    "reads %j",
    (repos) => {
      expect(parseRegisteredRepos({ repos }, "GET /repos")).toEqual({ repos });
    }
  );

  it.each([
    ["coord's own key", { canonical_repos: [row("a/b")] }, "no repos array"],
    ["a null list", { repos: null }, "no repos array"],
    ["an object for a list", { repos: {} }, "no repos array"],
    ["a null body", null, "not an object"],
    ["a string body", "repos", "not an object"],
    ["an array body", [], "not an object"],
    ["a row that is not an object", { repos: ["a/b"] }, "not an object"],
    ["a row without a repo", { repos: [{ mirror_state: "x" }] }, "no repo"],
    ["an empty repo", { repos: [{ ...row("a/b"), repo: "" }] }, "no repo"],
    ["a numeric repo", { repos: [{ ...row("a/b"), repo: 7 }] }, "no repo"],
    [
      "coord's raw mirror bag",
      { repos: [{ ...row("a/b"), mirror_state: { drift: false } }] },
      "a/b has no mirror_state",
    ],
    [
      "no mirror_state",
      { repos: [{ repo: "a/b" }] },
      "a/b has no mirror_state",
    ],
  ])("refuses %s", (_, body, why) => {
    expect(() => parseRegisteredRepos(body, "GET /repos")).toThrow(
      /^GET \/repos answered with an unreadable repo list: /
    );
    expect(() => parseRegisteredRepos(body, "GET /repos")).toThrow(why);
  });
});

describe("matchRegisteredRepo", () => {
  const repos = [row("Acme/Web"), row("acme/coord"), row("other/coord")];

  it("finds a full name, ignoring case", () => {
    expect(matchRegisteredRepo(repos, "acme/web")).toEqual({
      kind: "registered",
      repo: repos[0],
    });
  });

  it("tells two owners of one name apart by the full name", () => {
    expect(matchRegisteredRepo(repos, "other/coord")).toEqual({
      kind: "registered",
      repo: repos[2],
    });
  });

  it("finds a bare name that only one repo has", () => {
    expect(matchRegisteredRepo(repos, "WEB")).toEqual({
      kind: "registered",
      repo: repos[0],
    });
  });

  it("names every candidate of a bare name that several repos share", () => {
    expect(matchRegisteredRepo(repos, "coord")).toEqual({
      kind: "ambiguous",
      repos: ["acme/coord", "other/coord"],
    });
  });

  it.each(["acme/runner", "runner", "we", "third/web"])(
    "does not find %s",
    (repo) => {
      expect(matchRegisteredRepo(repos, repo)).toEqual({
        kind: "unregistered",
      });
    }
  );
});
