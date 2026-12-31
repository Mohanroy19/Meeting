import { wsUrl } from "../lib/config";
import { parseServerMessage, type ClientMessage, type ServerMessage } from "./protocol";

// WebSocket readyState values (mirrored as constants so tests never depend on
// a global WebSocket implementation being present).
const WS_CONNECTING = 0;
const WS_OPEN = 1;

/**
 * Bounded reconnect policy for failures that happen *before* the first
 * successful open (e.g. signaling server cold-starting or briefly
 * unreachable): retry with growing delays totalling ~55s, then give up and
 * report the close exactly once. The window must outlast a free-tier
 * cold start, which can take ~50s before the server accepts connections.
 * Once a socket has opened, closes are reported immediately — the session
 * layer owns recovery from there, and a silent reconnect would lose the
 * server-side join.
 */
export const SIGNALING_RECONNECT_DELAYS_MS = [1000, 2000, 4000, 8000, 10000, 15000, 15000] as const;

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
 * - If the socket closes before ever opening, it retries with bounded
 *   exponential backoff (`SIGNALING_RECONNECT_DELAYS_MS`) before reporting
 *   the close; queued frames survive across those retries.
 * - Server frames are JSON-parsed and validated; malformed frames are surfaced
 *   through `onMalformedMessage` and never thrown.
 * - `leave()` marks the close as intentional (and cancels any pending
 *   reconnect) so `onClose` can distinguish an explicit departure from an
 *   unexpected connection loss. A client reports its close exactly once.
 */
export class SignalingClient {
  readonly url: string;

  private ws: WebSocket;
  private readonly handlers: SignalingHandlers;
  private readonly WebSocketImpl: typeof WebSocket;
  private readonly outbox: string[] = [];
  private intentionalClose = false;
  private closeReported = false;
  private leaveSent = false;
  private opened = false;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(handlers: SignalingHandlers, options: SignalingClientOptions = {}) {
    this.handlers = handlers;
    this.url = options.url ?? wsUrl();
    this.WebSocketImpl = options.WebSocketImpl ?? WebSocket;
    this.ws = this.connect();
  }

  private connect(): WebSocket {
    const socket = new this.WebSocketImpl(this.url);
    this.ws = socket;

    socket.onopen = () => {
      if (socket !== this.ws || this.intentionalClose || this.closeReported) return;
      this.opened = true;
      for (const payload of this.outbox.splice(0)) {
        try {
          socket.send(payload);
        } catch {
          // The close handler reports the failure; pending frames are dropped.
          break;
        }
      }
    };

    socket.onmessage = (event: MessageEvent) => {
      if (socket !== this.ws) return;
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

    socket.onerror = () => {
      // Browsers follow an error event with close; all cleanup happens there.
    };

    socket.onclose = (event: CloseEvent) => {
      if (socket !== this.ws) return;
      this.handleSocketClose(event);
    };

    return socket;
  }

  private handleSocketClose(event: CloseEvent): void {
    if (this.closeReported) return;
    if (!this.intentionalClose && !this.opened && this.reconnectTimer === null) {
      const delay = SIGNALING_RECONNECT_DELAYS_MS[this.reconnectAttempts];
      if (delay !== undefined) {
        this.reconnectAttempts += 1;
        this.reconnectTimer = setTimeout(() => {
          this.reconnectTimer = null;
          if (!this.intentionalClose && !this.closeReported) {
            this.connect();
          }
        }, delay);
        return;
      }
    }
    this.reportClose({ code: event.code, reason: event.reason, expected: this.intentionalClose });
  }

  private reportClose(info: SignalingCloseInfo): void {
    if (this.closeReported) return;
    this.closeReported = true;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.outbox.length = 0;
    this.handlers.onClose(info);
  }

  /**
   * Serialize and send a signaling message.
   * Returns false when the socket is closing/closed or after `leave()`.
   * Returns true when the frame was sent now or queued until the socket opens
   * (including while a bounded reconnect is pending).
   */
  send(message: ClientMessage): boolean {
    if (this.intentionalClose || this.closeReported) return false;
    const payload = JSON.stringify(message);
    if (this.reconnectTimer !== null) {
      this.outbox.push(payload);
      return true;
    }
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
    if (this.reconnectTimer !== null) {
      // No live socket to close — cancel the pending retry and report now.
      this.reportClose({ code: 1000, reason: "Left", expected: true });
      return;
    }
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
