import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "../src/call/protocol";
import { ChatPanel, type ChatPanelProps } from "../src/components/ChatPanel";

function message(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: "m1",
    from: "p2",
    name: "Grace",
    text: "Hello everyone",
    sentAt: 1700000000000,
    ...overrides,
  };
}

function setup(overrides: Partial<ChatPanelProps> = {}) {
  const props: ChatPanelProps = {
    messages: [],
    selfId: "p1",
    chatEnabled: true,
    chatBlocked: false,
    onSend: vi.fn(() => true),
    ...overrides,
  };
  const result = render(<ChatPanel {...props} />);
  return { ...result, props };
}

describe("ChatPanel", () => {
  it("renders a region named Chat with an empty state and composer", () => {
    setup();
    const chat = screen.getByRole("region", { name: "Chat" });
    expect(within(chat).getByRole("heading", { name: "Chat" })).toBeInTheDocument();
    expect(within(chat).getByLabelText("0 messages")).toHaveTextContent("0");
    expect(within(chat).getByText("No messages yet. Say hello!")).toBeInTheDocument();
    expect(within(chat).getByLabelText("Message")).toBeEnabled();
    expect(within(chat).getByRole("button", { name: "Send" })).toBeDisabled();
    expect(within(chat).queryByTestId("chat-explanation")).not.toBeInTheDocument();
  });

  it("renders messages in order with sender names, marking own messages with You", () => {
    const messages: ChatMessage[] = [
      message({ id: "m1", from: "p2", name: "Grace", text: "First" }),
      message({ id: "m2", from: "p1", name: "Ada", text: "Second" }),
      message({ id: "m3", from: "p3", name: "Linus", text: "Third" }),
    ];
    setup({ messages });
    const chat = screen.getByRole("region", { name: "Chat" });
    expect(within(chat).getByLabelText("3 messages")).toHaveTextContent("3");
    const list = within(chat).getByRole("list", { name: "Messages" });
    expect(list).toHaveAttribute("aria-live", "polite");

    const items = within(list).getAllByTestId("chat-message");
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent("Grace");
    expect(items[0]).toHaveTextContent("First");
    expect(within(items[0]).queryByText("You")).not.toBeInTheDocument();
    expect(items[1]).toHaveTextContent("Ada");
    expect(items[1]).toHaveTextContent("Second");
    expect(within(items[1]).getByText("You")).toBeInTheDocument();
    expect(items[1]).toHaveClass("chat-message--own");
    expect(items[2]).toHaveTextContent("Linus");
    expect(items[2]).toHaveTextContent("Third");
  });

  it("renders message text as plain text, never HTML", () => {
    setup({
      messages: [
        message({ text: "<img src=x onerror=alert(1)> <b>bold</b>" }),
      ],
    });
    const chat = screen.getByRole("region", { name: "Chat" });
    expect(chat.querySelector("img")).toBeNull();
    expect(chat.querySelector("b")).toBeNull();
    expect(within(chat).getByText("<img src=x onerror=alert(1)> <b>bold</b>")).toBeInTheDocument();
  });

  it("sends trimmed text on submit and clears the composer when the send succeeds", async () => {
    const user = userEvent.setup();
    const { props } = setup();
    const input = screen.getByLabelText("Message") as HTMLTextAreaElement;
    const send = screen.getByRole("button", { name: "Send" });

    await user.type(input, "   hello all   ");
    expect(send).toBeEnabled();
    await user.click(send);

    expect(props.onSend).toHaveBeenCalledWith("hello all");
    expect(input).toHaveValue("");
  });

  it("sends on Enter (without Shift) and ignores whitespace-only input", async () => {
    const user = userEvent.setup();
    const { props } = setup();
    const input = screen.getByLabelText("Message");

    await user.type(input, "   ");
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    await user.type(input, "{Enter}");
    expect(props.onSend).not.toHaveBeenCalled();

    await user.clear(input);
    await user.type(input, "line one{Shift>}{Enter}{/Shift}line two");
    expect(props.onSend).not.toHaveBeenCalled();
    await user.type(input, "{Enter}");
    expect(props.onSend).toHaveBeenCalledWith("line one\nline two");
    expect(input).toHaveValue("");
  });

  it("keeps the text when onSend reports the message was not sent", async () => {
    const user = userEvent.setup();
    const onSend = vi.fn(() => false);
    setup({ onSend });
    const input = screen.getByLabelText("Message");

    await user.type(input, "still here{Enter}");
    expect(onSend).toHaveBeenCalledWith("still here");
    expect(input).toHaveValue("still here");
  });

  it("disables the composer and explains when chat is disabled globally", () => {
    setup({ chatEnabled: false, messages: [message()] });
    const chat = screen.getByRole("region", { name: "Chat" });
    const input = within(chat).getByLabelText("Message");
    expect(input).toBeDisabled();
    expect(within(chat).getByRole("button", { name: "Send" })).toBeDisabled();
    const explanation = within(chat).getByTestId("chat-explanation");
    expect(explanation).toHaveTextContent("Chat is disabled by a host or co-host.");
    expect(input).toHaveAttribute("aria-describedby", explanation.id);
    // Existing messages remain readable.
    expect(within(chat).getByText("Hello everyone")).toBeInTheDocument();
  });

  it("is read-only with a blocked explanation when the local user is blocked", () => {
    setup({ chatBlocked: true, messages: [message()] });
    const chat = screen.getByRole("region", { name: "Chat" });
    expect(within(chat).getByLabelText("Message")).toBeDisabled();
    expect(within(chat).getByTestId("chat-explanation")).toHaveTextContent(
      "Your chat is blocked by a moderator. You can still read messages (read-only).",
    );
    expect(within(chat).getByText("Hello everyone")).toBeInTheDocument();
  });

  it("prioritizes the blocked explanation when chat is also globally disabled", () => {
    setup({ chatBlocked: true, chatEnabled: false });
    expect(screen.getByTestId("chat-explanation")).toHaveTextContent(/blocked by a moderator/i);
  });

  it("re-enables the composer when the block is lifted", () => {
    const { rerender, props } = setup({ chatBlocked: true });
    expect(screen.getByLabelText("Message")).toBeDisabled();
    rerender(<ChatPanel {...props} chatBlocked={false} />);
    expect(screen.getByLabelText("Message")).toBeEnabled();
    expect(screen.queryByTestId("chat-explanation")).not.toBeInTheDocument();
  });
});
