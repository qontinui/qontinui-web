/**
 * ActionExpectationsEditor Integration Tests
 *
 * Tests the action-level expectations editor component
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { ActionExpectationsEditor } from "./ActionExpectationsEditor";
import type { ActionExpectations } from "@/lib/expectations/types";

/**
 * Stateful harness so onChange patches flow back into the editor's props.
 * Required for any test that types multi-character values or depends on
 * the accumulated state (e.g. toggling a switch that then conditionally
 * renders more UI).
 */
function Harness(props: {
  initial?: ActionExpectations;
  onChange?: (value: ActionExpectations) => void;
}) {
  const [value, setValue] = useState<ActionExpectations | undefined>(
    props.initial
  );
  return (
    <ActionExpectationsEditor
      expectations={value}
      onChange={(v) => {
        setValue(v);
        props.onChange?.(v);
      }}
      actionType="FIND"
      retryCount={undefined}
      onRetryCountChange={() => {}}
    />
  );
}

describe("ActionExpectationsEditor", () => {
  const mockOnChange = vi.fn();
  const props = {
    onChange: mockOnChange,
    actionType: "FIND",
    retryCount: undefined,
    onRetryCountChange: vi.fn(),
  };

  beforeEach(() => {
    mockOnChange.mockClear();
  });

  describe("Rendering", () => {
    it("should render all fields", () => {
      render(<ActionExpectationsEditor {...props} expectations={undefined} />);

      expect(screen.getByText("Action Expectations")).toBeInTheDocument();
      expect(screen.getByText("Terminal on Failure")).toBeInTheDocument();
      expect(screen.getByText("Capture on Failure")).toBeInTheDocument();
      expect(screen.getByText("Capture After Action")).toBeInTheDocument();
      expect(screen.getByLabelText("If this fails, try again")).toHaveValue(
        null
      );
      expect(screen.queryByText("Retry Delay (ms)")).toBeNull();
      expect(screen.getByText("Max Duration (ms)")).toBeInTheDocument();
      expect(screen.getByText("Expected State After")).toBeInTheDocument();
    });

    it("should render with undefined expectations", () => {
      render(<ActionExpectationsEditor {...props} expectations={undefined} />);

      const switches = screen.getAllByRole("switch");
      expect(switches).toHaveLength(3); // terminal, capture on failure, capture after
    });

    it("should render with existing expectations", () => {
      const expectations: ActionExpectations = {
        is_terminal_on_failure: false,
        capture_checkpoint_on_failure: true,
        capture_checkpoint_after: true,
        checkpoint_name: "test-checkpoint",
        max_duration_ms: 10000,
        expected_state_after: "logged-in",
      };

      render(
        <ActionExpectationsEditor {...props} expectations={expectations} />
      );

      expect(screen.getByDisplayValue("test-checkpoint")).toBeInTheDocument();
      expect(screen.getByDisplayValue("10000")).toBeInTheDocument();
      expect(screen.getByDisplayValue("logged-in")).toBeInTheDocument();
    });
  });

  describe("Terminal on Failure", () => {
    it("should toggle is_terminal_on_failure", async () => {
      const user = userEvent.setup();

      render(<ActionExpectationsEditor {...props} expectations={undefined} />);

      const switches = screen.getAllByRole("switch");
      const terminalSwitch = switches[0];

      await user.click(terminalSwitch);

      await waitFor(() => {
        expect(mockOnChange).toHaveBeenCalledWith(
          expect.objectContaining({
            is_terminal_on_failure: true, // Default is false, so clicking toggles to true
          })
        );
      });
    });

    it("should default to false", () => {
      render(<ActionExpectationsEditor {...props} expectations={undefined} />);

      const switches = screen.getAllByRole("switch");
      const terminalSwitch = switches[0] as HTMLInputElement;

      // Default should be unchecked (false)
      expect(terminalSwitch.getAttribute("data-state")).toBe("unchecked");
    });
  });

  describe("Capture on Failure", () => {
    it("should toggle capture_checkpoint_on_failure", async () => {
      const user = userEvent.setup();

      render(<ActionExpectationsEditor {...props} expectations={undefined} />);

      const switches = screen.getAllByRole("switch");
      const captureFailureSwitch = switches[1];

      await user.click(captureFailureSwitch);

      await waitFor(() => {
        expect(mockOnChange).toHaveBeenCalledWith(
          expect.objectContaining({
            capture_checkpoint_on_failure: true,
          })
        );
      });
    });

    it("should default to false", () => {
      render(<ActionExpectationsEditor {...props} expectations={undefined} />);

      const switches = screen.getAllByRole("switch");
      const captureFailureSwitch = switches[1] as HTMLInputElement;

      expect(captureFailureSwitch.getAttribute("data-state")).toBe("unchecked");
    });
  });

  describe("Capture After Action", () => {
    it("should toggle capture_checkpoint_after", async () => {
      const user = userEvent.setup();

      render(<ActionExpectationsEditor {...props} expectations={undefined} />);

      const switches = screen.getAllByRole("switch");
      const captureAfterSwitch = switches[2];

      await user.click(captureAfterSwitch);

      await waitFor(() => {
        expect(mockOnChange).toHaveBeenCalledWith(
          expect.objectContaining({
            capture_checkpoint_after: true,
          })
        );
      });
    });

    it("should show checkpoint name field when enabled", async () => {
      const user = userEvent.setup();

      render(<Harness onChange={mockOnChange} />);

      // Initially checkpoint name should not be visible
      expect(
        screen.queryByPlaceholderText("Enter checkpoint name")
      ).not.toBeInTheDocument();

      // Enable capture after action
      const switches = screen.getAllByRole("switch");
      await user.click(switches[2]);

      // Checkpoint name field should now be visible
      await waitFor(() => {
        expect(
          screen.getByPlaceholderText("Enter checkpoint name")
        ).toBeInTheDocument();
      });
    });

    it("should hide checkpoint name field when disabled", async () => {
      const user = userEvent.setup();
      const expectations: ActionExpectations = {
        capture_checkpoint_after: true,
        checkpoint_name: "test-checkpoint",
      };

      render(<Harness initial={expectations} onChange={mockOnChange} />);

      // Checkpoint name should be visible
      expect(screen.getByDisplayValue("test-checkpoint")).toBeInTheDocument();

      // Disable capture after action
      const switches = screen.getAllByRole("switch");
      await user.click(switches[2]);

      // Checkpoint name should be hidden
      await waitFor(() => {
        expect(
          screen.queryByDisplayValue("test-checkpoint")
        ).not.toBeInTheDocument();
      });
    });

    it("should update checkpoint_name", async () => {
      const user = userEvent.setup();
      const expectations: ActionExpectations = {
        capture_checkpoint_after: true,
        checkpoint_name: "",
      };

      render(<Harness initial={expectations} onChange={mockOnChange} />);

      const input = screen.getByPlaceholderText("Enter checkpoint name");
      await user.type(input, "my-checkpoint");

      await waitFor(() => {
        expect(mockOnChange).toHaveBeenCalledWith(
          expect.objectContaining({
            checkpoint_name: "my-checkpoint",
          })
        );
      });
    });
  });

  describe("Retry count", () => {
    const show = (actionType: string, initial?: number) => {
      const changes: Array<number | undefined> = [];
      function Retries() {
        const [count, setCount] = useState(initial);
        return (
          <ActionExpectationsEditor
            {...props}
            expectations={undefined}
            actionType={actionType}
            retryCount={count}
            onRetryCountChange={(next) => {
              changes.push(next);
              setCount(next);
            }}
          />
        );
      }
      render(<Retries />);
      return {
        changes,
        field: screen.getByRole("spinbutton", {
          name: "If this fails, try again",
        }),
      };
    };

    it("is empty and names the run's default when unset", () => {
      const { field } = show("FIND");
      expect(field).toHaveValue(null);
      expect(field).toHaveAccessibleDescription(
        "Uses the run's default, unless it waited for a timeout"
      );
    });

    // The set the library repeats by default: `_WITHOUT_EFFECT` in qontinui's
    // delegating_executor.py
    it.each([
      "FIND",
      "FIND_STATE",
      "FIND_STATE_IMAGE",
      "EXISTS",
      "VANISH",
      "WAIT",
      "SCREENSHOT",
    ])("says that %s, which only looks or waits, is repeated", (type) => {
      expect(show(type).field).toHaveAccessibleDescription(
        "Uses the run's default, unless it waited for a timeout"
      );
    });

    it.each(["CLICK", "SHELL", "RAG_FIND"])(
      "says that %s is not repeated after acting when unset",
      (type) => {
        expect(show(type).field).toHaveAccessibleDescription(
          "Not repeated after it has acted, unless you set a number"
        );
      }
    );

    it("says how many tries there are in all", async () => {
      const { field, changes } = show("FIND");
      await userEvent.type(field, "2");
      expect(changes).toEqual([2]);
      expect(field).toHaveAccessibleDescription("3 tries in all");
    });

    it("keeps 0 apart from unset", async () => {
      const { field, changes } = show("CLICK", 3);
      await userEvent.clear(field);
      await userEvent.type(field, "0");
      expect(changes).toEqual([undefined, 0]);
      expect(field).toHaveValue(0);
      expect(field).toHaveAccessibleDescription("1 try in all");
    });

    it.each(["CLICK", "DRAG", "KEY_DOWN", "SHELL", "RUN_WORKFLOW"])(
      "says that a further try does all of %s again",
      (type) => {
        expect(show(type, 2).field).toHaveAccessibleDescription(
          "3 tries in all. Each further try does the whole action again."
        );
      }
    );
  });

  describe("Max Duration", () => {
    it("should update max_duration_ms", async () => {
      const user = userEvent.setup();

      render(<Harness onChange={mockOnChange} />);

      const input = screen.getByPlaceholderText("Inherit from global");
      await user.type(input, "15000");

      await waitFor(() => {
        expect(mockOnChange).toHaveBeenCalledWith(
          expect.objectContaining({
            max_duration_ms: 15000,
          })
        );
      });
    });

    it("should clear max_duration_ms when input is cleared", async () => {
      const user = userEvent.setup();
      const expectations: ActionExpectations = {
        max_duration_ms: 10000,
      };

      render(
        <ActionExpectationsEditor {...props} expectations={expectations} />
      );

      const input = screen.getByDisplayValue("10000");
      await user.clear(input);

      await waitFor(() => {
        expect(mockOnChange).toHaveBeenCalledWith(
          expect.objectContaining({
            max_duration_ms: undefined,
          })
        );
      });
    });
  });

  describe("Expected State After", () => {
    it("should update expected_state_after", async () => {
      const user = userEvent.setup();

      render(<Harness onChange={mockOnChange} />);

      const input = screen.getByPlaceholderText("State name");
      await user.type(input, "dashboard");

      await waitFor(() => {
        expect(mockOnChange).toHaveBeenCalledWith(
          expect.objectContaining({
            expected_state_after: "dashboard",
          })
        );
      });
    });

    it("should clear expected_state_after", async () => {
      const user = userEvent.setup();
      const expectations: ActionExpectations = {
        expected_state_after: "logged-in",
      };

      render(
        <ActionExpectationsEditor {...props} expectations={expectations} />
      );

      const input = screen.getByDisplayValue("logged-in");
      await user.clear(input);

      await waitFor(() => {
        expect(mockOnChange).toHaveBeenCalledWith(
          expect.objectContaining({
            expected_state_after: "",
          })
        );
      });
    });
  });

  describe("Integration Tests", () => {
    it("should handle multiple field updates", async () => {
      const user = userEvent.setup();

      render(<ActionExpectationsEditor {...props} expectations={undefined} />);

      // Toggle terminal on failure
      const switches = screen.getAllByRole("switch");
      await user.click(switches[0]);

      // Set max duration
      const durationInput = screen.getByPlaceholderText("Inherit from global");
      await user.type(durationInput, "3");

      // Set expected state
      const stateInput = screen.getByPlaceholderText("State name");
      await user.type(stateInput, "logged-in");

      // All changes should have been called
      expect(mockOnChange.mock.calls.length).toBeGreaterThan(2);
    });

    it("should preserve all fields across updates", async () => {
      const user = userEvent.setup();
      const expectations: ActionExpectations = {
        is_terminal_on_failure: false,
        max_duration_ms: 2000,
        checkpoint_name: "saved",
      };

      render(
        <ActionExpectationsEditor {...props} expectations={expectations} />
      );

      // Update capture on failure
      const switches = screen.getAllByRole("switch");
      await user.click(switches[1]);

      await waitFor(() => {
        expect(mockOnChange).toHaveBeenCalledWith(
          expect.objectContaining({
            is_terminal_on_failure: false,
            max_duration_ms: 2000,
            checkpoint_name: "saved",
            capture_checkpoint_on_failure: true,
          })
        );
      });
    });
  });

  describe("Edge Cases", () => {
    it("should handle very large numeric values", async () => {
      const user = userEvent.setup();

      render(<Harness onChange={mockOnChange} />);

      const durationInput = screen.getByPlaceholderText("Inherit from global");
      await user.type(durationInput, "9999999");

      await waitFor(() => {
        expect(mockOnChange).toHaveBeenCalledWith(
          expect.objectContaining({
            max_duration_ms: 9999999,
          })
        );
      });
    });

    it("should handle all switches being enabled", async () => {
      const user = userEvent.setup();

      render(<Harness onChange={mockOnChange} />);

      // Re-query inside the loop since the harness re-renders and replaces
      // switch elements after each click.
      let switches = screen.getAllByRole("switch");
      for (let i = 0; i < switches.length; i++) {
        switches = screen.getAllByRole("switch");
        const switchEl = switches[i];
        if (switchEl.getAttribute("data-state") === "unchecked") {
          await user.click(switchEl);
        }
      }

      await waitFor(() => {
        const lastCall =
          mockOnChange.mock.calls[mockOnChange.mock.calls.length - 1];
        expect(lastCall[0]).toMatchObject({
          capture_checkpoint_on_failure: true,
          capture_checkpoint_after: true,
        });
      });
    });

    it("should handle empty string for expected state", async () => {
      const user = userEvent.setup();
      const expectations: ActionExpectations = {
        expected_state_after: "some-state",
      };

      render(
        <ActionExpectationsEditor {...props} expectations={expectations} />
      );

      const input = screen.getByDisplayValue("some-state");
      await user.clear(input);

      await waitFor(() => {
        expect(mockOnChange).toHaveBeenCalledWith(
          expect.objectContaining({
            expected_state_after: "",
          })
        );
      });
    });

    it("should handle checkpoint name when capture is toggled on and off", async () => {
      const user = userEvent.setup();

      render(<Harness onChange={mockOnChange} />);

      // Enable capture (re-query switches because the harness re-renders).
      await user.click(screen.getAllByRole("switch")[2]);

      await waitFor(() => {
        expect(
          screen.getByPlaceholderText("Enter checkpoint name")
        ).toBeInTheDocument();
      });

      // Type checkpoint name
      const input = screen.getByPlaceholderText("Enter checkpoint name");
      await user.type(input, "test");

      // Disable capture
      await user.click(screen.getAllByRole("switch")[2]);

      // Field should be hidden
      await waitFor(() => {
        expect(screen.queryByDisplayValue("test")).not.toBeInTheDocument();
      });
    });
  });
});
