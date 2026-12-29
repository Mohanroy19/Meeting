import { wsUrl } from "../lib/config";
import { parseServerMessage, type ClientMessage, type ServerMessage } from "./protocol";

// WebSocket readyState values (mirrored as constants so tests never depend on
// a global WebSocket implementation being present).
const WS_CONNECTING = 0;
const WS_OPEN = 1;

export interface SignalingCloseInfo {
  code: number;
  reason: string;
  /** True when the close followed this client's own `leave()` call. */
  expected: boolean;
}

export interface SignalingHandlers {
  /** Called for every valid server message, in arrival order. */
  onMessage: (message: ServerMessage) => void;
  /** Called exactly once when the socket closes, whether expected or not. */
  onClose: (info: SignalingCloseInfo) => void;
  /** Called when a frame arrives that is not a valid server message. Never throws. */
  onMalformedMessage?: (raw: unknown) => void;
}

export interface SignalingClientOptions {
  /** Overrides the derived `ws(s)://<server>/ws` URL (used by tests). */
  url?: string;
  /** WebSocket constructor override (used by tests). */
  WebSocketImpl?: typeof WebSocket;
}

/**
 * Thin typed wrapper around a browser WebSocket for the signaling protocol.
 *
 * - Messages sent while the socket is still CONNECTING are queued and flushed
 *   on open, so callers can `send(join)` immediately after construction.
 * - Server frames are JSON-parsed and validated; malformed frames are surfaced
 *   through `onMalformedMessage` and never thrown.
 * - `leave()` marks the close as intentional so `onClose` can distinguish an
 *   explicit departure from an unexpected connection loss.
 */
export class SignalingClient {
  readonly url: string;

  private readonly ws: WebSocket;
  private readonly handlers: SignalingHandlers;
  private readonly outbox: string[] = [];
  private intentionalClose = false;
  private closeReported = false;
  private leaveSent = false;

  constructor(handlers: SignalingHandlers, options: SignalingClientOptions = {}) {
    this.handlers = handlers;
    this.url = options.url ?? wsUrl();
    const WebSocketImpl = options.WebSocketImpl ?? WebSocket;
    this.ws = new WebSocketImpl(this.url);

    this.ws.onopen = () => {
      if (this.intentionalClose || this.closeReported) return;
      for (const payload of this.outbox.splice(0)) {
        try {
          this.ws.send(payload);
        } catch {
          // The close handler reports the failure; pending frames are dropped.
          break;
        }
      }
    };

    this.ws.onmessage = (event: MessageEvent) => {
      if (typeof event.data !== "string") {
        this.handlers.onMalformedMessage?.(event.data);
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(event.data);
      } catch {
        this.handlers.onMalformedMessage?.(event.data);
        return;
      }
      const message = parseServerMessage(parsed);
      if (message === null) {
        this.handlers.onMalformedMessage?.(parsed);
        return;
      }
      this.handlers.onMessage(message);
    };

    this.ws.onerror = () => {
      // Browsers follow an error event with close; all cleanup happens there.
    };

    this.ws.onclose = (event: CloseEvent) => {
      if (this.closeReported) return;
      this.closeReported = true;
      this.outbox.length = 0;
      this.handlers.onClose({
        code: event.code,
        reason: event.reason,
        expected: this.intentionalClose,
      });
    };
  }

  /**
   * Serialize and send a signaling message.
   * Returns false when the socket is closing/closed or after `leave()`.
   * Returns true when the frame was sent now or queued until the socket opens.
   */
  send(message: ClientMessage): boolean {
    if (this.intentionalClose || this.closeReported) return false;
    const payload = JSON.stringify(message);
    if (this.ws.readyState === WS_OPEN) {
      try {
        this.ws.send(payload);
        return true;
      } catch {
        return false;
      }
    }
    if (this.ws.readyState === WS_CONNECTING) {
      this.outbox.push(payload);
      return true;
    }
    return false;
  }

  /** Explicitly leave: send `leave`, close the socket, and mark the close as expected. */
  leave(): void {
    if (this.closeReported) return;
    this.intentionalClose = true;
    if (!this.leaveSent) {
      this.leaveSent = true;
      if (this.ws.readyState === WS_OPEN) {
        try {
          this.ws.send(JSON.stringify({ type: "leave" } satisfies ClientMessage));
        } catch {
          // Closing anyway.
        }
      }
    }
    if (this.ws.readyState === WS_OPEN || this.ws.readyState === WS_CONNECTING) {
      try {
        this.ws.close(1000, "Left");
      } catch {
        // Already closing.
      }
    }
  }
}
