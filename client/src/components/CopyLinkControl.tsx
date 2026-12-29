import { useCallback, useEffect, useId, useRef, useState } from "react";
import { CheckIcon, CopyIcon, LinkIcon } from "./icons";

export interface CopyLinkControlProps {
  url: string;
  /** Visible label and input accessible name. */
  label?: string;
}

type CopyState = "idle" | "copied" | "failed";

const COPIED_RESET_MS = 2500;

export const COPIED_MESSAGE = "Link copied to clipboard";
export const COPY_FAILED_MESSAGE = "Copy failed — select and copy the link";

/**
 * Read-only meeting link with a copy button.
 *
 * Uses `navigator.clipboard.writeText` and confirms success through a status
 * line. When the Clipboard API is unavailable or rejects, the link stays
 * visible and selectable, gets focused/selected, and a clear fallback message
 * is shown instead.
 */
export function CopyLinkControl({ url, label = "Meeting link" }: CopyLinkControlProps) {
  const [state, setState] = useState<CopyState>("idle");
  const inputRef = useRef<HTMLInputElement | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inputId = useId();

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => clearTimer, [clearTimer]);

  // A new link invalidates any previous feedback.
  useEffect(() => {
    clearTimer();
    setState("idle");
  }, [url, clearTimer]);

  const handleCopy = useCallback(async () => {
    clearTimer();
    try {
      const clipboard = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
      if (clipboard === undefined || typeof clipboard.writeText !== "function") {
        throw new Error("Clipboard API unavailable");
      }
      await clipboard.writeText(url);
      setState("copied");
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        setState("idle");
      }, COPIED_RESET_MS);
    } catch {
      setState("failed");
      const input = inputRef.current;
      if (input !== null) {
        input.focus();
        input.select();
      }
    }
  }, [url, clearTimer]);

  const feedback =
    state === "copied" ? COPIED_MESSAGE : state === "failed" ? COPY_FAILED_MESSAGE : null;

  return (
    <div className="copy-link">
      <label className="field-label copy-link__label" htmlFor={inputId}>
        <LinkIcon width={16} height={16} />
        {label}
      </label>
      <div className="copy-link__row">
        <input
          ref={inputRef}
          id={inputId}
          className="input copy-link__input"
          type="text"
          value={url}
          readOnly
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          onFocus={(event) => event.currentTarget.select()}
        />
        <button
          type="button"
          className="btn btn--secondary copy-link__button"
          onClick={() => void handleCopy()}
          aria-label="Copy link"
        >
          {state === "copied" ? (
            <CheckIcon width={18} height={18} />
          ) : (
            <CopyIcon width={18} height={18} />
          )}
          <span>{state === "copied" ? "Copied" : "Copy link"}</span>
        </button>
      </div>
      {feedback !== null && (
        <p
          className={`copy-link__feedback${state === "failed" ? " copy-link__feedback--failed" : ""}`}
          role={state === "failed" ? "alert" : "status"}
        >
          {feedback}
        </p>
      )}
    </div>
  );
}
