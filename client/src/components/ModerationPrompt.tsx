import type { ModerationPrompt as ModerationPromptData } from "../call/callSession";

export interface ModerationPromptProps {
  prompt: ModerationPromptData;
  onAccept(): void;
  onDismiss(): void;
}

/**
 * Targeted "ask to unmute / turn on camera" prompt. Accepting enables the
 * acquired track and reports media state; dismissing keeps the device off.
 */
export function ModerationPrompt({ prompt, onAccept, onDismiss }: ModerationPromptProps) {
  const acceptLabel = prompt.action === "ask-unmute" ? "Unmute" : "Turn on camera";
  const detail =
    prompt.action === "ask-unmute"
      ? "Your microphone is muted. You can unmute now, or dismiss to stay muted."
      : "Your camera is off. You can turn it on now, or dismiss to keep it off.";

  return (
    <div
      className="moderation-prompt"
      role="alertdialog"
      aria-labelledby="moderation-prompt-title"
      aria-describedby="moderation-prompt-detail"
    >
      <div className="moderation-prompt__body">
        <p id="moderation-prompt-title" className="moderation-prompt__title">
          {prompt.message}
        </p>
        <p id="moderation-prompt-detail" className="moderation-prompt__detail">
          {detail}
        </p>
      </div>
      <div className="moderation-prompt__actions">
        <button type="button" className="btn btn--primary btn--small" onClick={onAccept}>
          {acceptLabel}
        </button>
        <button type="button" className="btn btn--secondary btn--small" onClick={onDismiss}>
          Dismiss
        </button>
      </div>
    </div>
  );
}
