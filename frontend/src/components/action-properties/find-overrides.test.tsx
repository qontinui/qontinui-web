import { useState } from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { DurationOverride } from "./DurationOverride";
import { SimilarityThresholdOverride } from "./SimilarityThresholdOverride";
import { FindActionProperties } from "./actions/FindActionProperties";
import type { Action } from "./types";

vi.mock("@/contexts/automation-context", () => ({
  useAutomation: () => ({ images: [], states: [], workflows: [] }),
}));

type Config = Record<string, unknown>;

/** Applies an edit the way ActionProperties does, and shows the config. */
function Editor({
  control: Control,
  initial,
}: {
  control: typeof DurationOverride | typeof SimilarityThresholdOverride;
  initial: Config;
}) {
  const [config, setConfig] = useState<Config>(initial);
  return (
    <>
      <Control
        action={{ id: "a", type: "FIND", config } as unknown as Action}
        updateConfig={(key, value, more) =>
          setConfig((old) => ({ ...old, [key]: value, ...more }))
        }
      />
      <output>{JSON.stringify(config)}</output>
    </>
  );
}

const shown = () => JSON.parse(screen.getByRole("status").textContent!);

describe("DurationOverride", () => {
  it("writes the duration to searchOptions and keeps the other options", () => {
    render(
      <Editor
        control={DurationOverride}
        initial={{ searchOptions: { similarity: 0.9 } }}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /set override/i }));
    fireEvent.change(screen.getByRole("spinbutton"), {
      target: { value: "4500" },
    });

    expect(shown()).toEqual({
      searchOptions: { similarity: 0.9, timeout: 4500 },
    });
  });

  it("shows a duration saved in the old place and moves it when edited", () => {
    render(<Editor control={DurationOverride} initial={{ timeout: 2000 }} />);

    const input = screen.getByRole("spinbutton");
    expect(input).toHaveValue(2000);
    fireEvent.change(input, { target: { value: "2500" } });

    expect(shown()).toEqual({ searchOptions: { timeout: 2500 } });
  });

  it("does not store a negative duration, which the library refuses", () => {
    render(<Editor control={DurationOverride} initial={{ timeout: 2000 }} />);

    fireEvent.change(screen.getByRole("spinbutton"), {
      target: { value: "-5" },
    });

    expect(shown()).toEqual({ searchOptions: { timeout: 0 } });
  });

  it("is offered for a FIND on a state image, whose target cannot carry one", () => {
    const action = {
      id: "a",
      type: "FIND",
      config: { target: { type: "stateImage", stateId: "s", imageIds: ["i"] } },
    } as unknown as Action;
    render(
      <FindActionProperties
        action={action}
        updateConfig={() => {}}
        images={[]}
        states={[]}
        processes={[]}
      />
    );

    expect(screen.getByText("(looks once)")).toBeInTheDocument();
  });

  it("removes the duration from both places", () => {
    render(
      <Editor
        control={DurationOverride}
        initial={{ timeout: 2000, searchOptions: { timeout: 3000 } }}
      />
    );

    fireEvent.click(screen.getByTitle(/remove override/i));

    expect(shown()).toEqual({});
    expect(screen.getByText("(looks once)")).toBeInTheDocument();
  });
});

describe("SimilarityThresholdOverride", () => {
  it("writes the similarity to searchOptions and keeps the other options", () => {
    render(
      <Editor
        control={SimilarityThresholdOverride}
        initial={{ searchOptions: { timeout: 500 } }}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /set override/i }));

    expect(shown()).toEqual({
      searchOptions: { timeout: 500, similarity: 0.85 },
    });
  });

  it("shows a similarity saved in the old place, and removes it", () => {
    render(
      <Editor
        control={SimilarityThresholdOverride}
        initial={{ similarity: 0.72 }}
      />
    );
    expect(screen.getByText("72%")).toBeInTheDocument();

    fireEvent.click(screen.getByTitle(/remove override/i));

    expect(shown()).toEqual({});
  });
});
