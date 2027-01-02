import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { listOverlordInterventions } from "@/lib/api/operations/overlordInterventions";
import {
  PINNED_PAGE,
  withPageGuard,
} from "../../prompt-documents/__fixtures__/pageWriteGuard";
import { activityLine, decisionId, sessionId } from "../__fixtures__/activity";
import { wireDecision, wirePage } from "../__fixtures__/record";
import { useRecord } from "./useRecord";

vi.mock("@/lib/api/operations/overlordInterventions", () => ({
  listOverlordInterventions: vi.fn(),
}));
const listed = vi.mocked(listOverlordInterventions);

const wrapper = withPageGuard(PINNED_PAGE);

beforeEach(() => {
  listed
    .mockReset()
    .mockResolvedValue(
      wirePage([wireDecision(9), wireDecision(1), wireDecision(5)])
    );
});

describe("useRecord", () => {
  it("reads every look at the session in the page's project, and tells this one from the earlier ones", async () => {
    const { result } = renderHook(() => useRecord(activityLine(5)), {
      wrapper,
    });
    expect(result.current.state).toBe("loading");
    await waitFor(() => expect(result.current.state).toBe("ready"));
    expect(result.current.look?.id).toBe(decisionId(5));
    expect(result.current.earlier.map((look) => look.id)).toEqual([
      decisionId(9),
    ]);
    expect(listed).toHaveBeenCalledWith(
      { claude_code_session_id: sessionId(5), limit: 50 },
      { tenant: "t-page" }
    );
  });

  it("knows no earlier looks when the record does not hold this one", async () => {
    const { result } = renderHook(() => useRecord(activityLine(7)), {
      wrapper,
    });
    await waitFor(() => expect(result.current.state).toBe("ready"));
    expect(result.current).toMatchObject({ look: null, earlier: [] });
  });

  it("says that it failed, also for an answer of another form, and reads again", async () => {
    listed.mockResolvedValueOnce({ ok: true });
    const { result } = renderHook(() => useRecord(activityLine(1)), {
      wrapper,
    });
    await waitFor(() => expect(result.current.state).toBe("failed"));
    expect(result.current.error).toBe("The answer has an unknown form.");

    await act(() => result.current.again());
    await waitFor(() => expect(result.current.state).toBe("ready"));
    expect(result.current.look?.id).toBe(decisionId(1));
  });

  it("reads anew when another line is opened in its place", async () => {
    const { result, rerender } = renderHook(
      (n: number) => useRecord(activityLine(n)),
      { wrapper, initialProps: 1 }
    );
    await waitFor(() => expect(result.current.look?.id).toBe(decisionId(1)));
    rerender(5);
    expect(result.current.look).toBeNull();
    await waitFor(() => expect(result.current.look?.id).toBe(decisionId(5)));
  });

  it("asks nothing when the decision names no session", () => {
    const line = activityLine(1, {
      session: { id: null, coord_id: null, title: null },
    });
    const { result } = renderHook(() => useRecord(line), { wrapper });
    expect(result.current.state).toBe("none");
    expect(listed).not.toHaveBeenCalled();
  });
});
