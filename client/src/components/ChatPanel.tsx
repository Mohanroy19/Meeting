import { useId, useState, type FormEvent } from "react";
import type { ChatMessage } from "../call/protocol";

export interface ChatPanelProps {
  messages: ChatMessage[];
  /** Local participant id, used to distinguish own messages. */
  selfId: string;
  /** Global chat setting. */
  chatEnabled: boolean;
  /** True when a moderator blocked the local participant's chat. */
  chatBlocked: boolean;
  /** Send a trimmed message; returns true when it was sent (composer clears). */
  onSend(text: string): boolean;
}

/**
 * In-call chat panel. Messages are rendered as plain text in arrival order
 * (no HTML). The composer is disabled with an explanation when chat is off
 * globally, and read-only when the local participant is blocked.
 */
export function ChatPanel({
  messages,
  selfId,
  chatEnabled,
  chatBlocked,
  onSend,
}: ChatPanelProps) {
  const [text, setText] = useState("");
  const inputId = useId();
  const hintId = useId();
  const blocked = chatBlocked;
  const disabled = !chatEnabled || blocked;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;
    const trimmed = text.trim();
    if (trimmed.length === 0) return;
    if (onSend(trimmed)) setText("");
  }

  let explanation: string | null = null;
  if (blocked) {
    explanation =
      "Your chat is blocked by a moderator. You can still read messages (read-only).";
  } else if (!chatEnabled) {
    explanation = "Chat is disabled by a host or co-host.";
  }

  return (
    <section className="panel chat-panel" aria-label="Chat">
      <header className="panel__header">
        <h2 className="panel__title">Chat</h2>
        <span className="panel__count" aria-label={`${messages.length} messages`}>
          {messages.length}
        </span>
      </header>

      {messages.length === 0 ? (
        <p className="muted chat-panel__empty">No messages yet. Say hello!</p>
      ) : (
        <ol className="chat-panel__messages" aria-label="Messages" aria-live="polite">
          {messages.map((message) => {
            const own = message.from === selfId;
            return (
              <li
                key={message.id}
                className={`chat-message${own ? " chat-message--own" : ""}`}
                data-testid="chat-message"
              >
                <span className="chat-message__meta">
                  <span className="chat-message__name">{message.name}</span>
                  {own && <span className="chat-message__you">You</span>}
                </span>
                <span className="chat-message__text">{message.text}</span>
              </li>
            );
          })}
        </ol>
      )}

      <form className="chat-panel__composer" onSubmit={handleSubmit}>
        <label className="field-label" htmlFor={inputId}>
          Message
        </label>
        <textarea
          id={inputId}
          className="input chat-panel__input"
          rows={2}
          value={text}
          onChange={(event) => setText(event.target.value)}
          disabled={disabled}
          aria-describedby={explanation !== null ? hintId : undefined}
          placeholder={disabled ? "Chat unavailable" : "Write a message…"}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              if (!disabled) {
                const trimmed = text.trim();
                if (trimmed.length > 0 && onSend(trimmed)) setText("");
              }
            }
          }}
        />
        <button
          type="submit"
          className="btn btn--primary btn--small chat-panel__send"
          disabled={disabled || text.trim().length === 0}
        >
          Send
        </button>
        {explanation !== null && (
          <p id={hintId} className="chat-panel__explanation" data-testid="chat-explanation">
            {explanation}
          </p>
        )}
      </form>
    </section>
  );
}
