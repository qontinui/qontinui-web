import { describe, expect, it } from "vitest";
import { PROOF, RESTART_LEFT } from "../__fixtures__/documents";
import { differing, onTopOf } from "./conflict";
import { draftOf, entryOf } from "./ruleModel";

const opened = draftOf(entryOf(PROOF));

describe("differing", () => {
  it("names every field that will be stored otherwise", () => {
    expect(
      differing(opened, {
        title: "a",
        when: "b",
        then: "c",
        except: [],
        why: "d",
        question: null,
        kind: "general",
        rules: ["e"],
      })
    ).toEqual([
      "title",
      "when",
      "then",
      "except",
      "why",
      "question",
      "kind",
      "rules",
    ]);
  });

  it("names none for other spaces, or for what a form leaves out", () => {
    const { title, when, then, except, why, question } = draftOf(
      entryOf(RESTART_LEFT)
    );
    expect(
      differing(draftOf(entryOf(RESTART_LEFT)), {
        title: ` ${title} `,
        when: `${when}\n\n`,
        then,
        except: [...except, " "],
        why,
        question,
      })
    ).toEqual([]);
  });
});

describe("onTopOf", () => {
  const theirs = {
    ...opened,
    title: "Their title",
    why: "Their reason.",
    question: "close",
    except: ["Their exception."],
  };

  it("reads as you wrote it where you changed something, and as it reads now elsewhere", () => {
    const yours = {
      ...opened,
      title: "Your title",
      except: [...opened.except, "Your exception."],
    };
    expect(onTopOf(opened, yours, theirs)).toEqual({
      ...theirs,
      title: "Your title",
      except: [...opened.except, "Your exception."],
    });
  });

  it("undoes nothing of theirs when you changed nothing", () => {
    expect(onTopOf(opened, { ...opened }, theirs)).toEqual(theirs);
  });
});
