import { wsUrlCandidates } from "../lib/config";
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

/**
 * Per-attempt connect timeout: a socket still CONNECTING after this long
 * (e.g. a firewall silently dropping the SYN/handshake on a restrictive
 * network) is abandoned locally so the bounded backoff retry can proceed
 * instead of stalling indefinitely in CONNECTING.
 */
export const SIGNALING_CONNECT_TIMEOUT_MS = 10_000;

/** Observable signaling connection state. */
export type SignalingConnectionState =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "failed"
  | "closed";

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
  /** Called on signaling connection-state transitions. Never throws. */
  onConnectionStateChange?: (state: SignalingConnectionState) => void;
}

export interface SignalingClientOptions {
  /** Overrides the derived `ws(s)://<server>/ws` URL (used by tests). Single candidate. */
  url?: string;
  /**
   * Ordered WS URL candidates cycled across pre-open retries (defaults to
   * `wsUrlCandidates()`). The first candidate is tried first.
   */
  urls?: readonly string[];
  /** WebSocket constructor override (used by tests). */
  WebSocketImpl?: typeof WebSocket;
  /** Per-attempt connect timeout in ms; 0 disables. Default 10_000. */
  connectTimeoutMs?: number;
  /** Pre-open reconnect delay schedule override (used by diagnostics/tests). */
  reconnectDelaysMs?: readonly number[];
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
  private currentUrl: string;
  private readonly candidates: readonly string[];
  private readonly connectTimeoutMs: number;
  private readonly reconnectDelaysMs: readonly number[];

  /** URL of the current (or most recent) connection attempt. */
  get url(): string {
    return this.currentUrl;
  }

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
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private timedOutSocket: WebSocket | null = null;
  private state: SignalingConnectionState = "connecting";

  /** Current observable connection state. */
  get connectionState(): SignalingConnectionState {
    return this.state;
  }

  constructor(handlers: SignalingHandlers, options: SignalingClientOptions = {}) {
    this.handlers = handlers;
    this.candidates =
      options.urls !== undefined && options.urls.length > 0
        ? [...options.urls]
        : options.url !== undefined
          ? [options.url]
          : wsUrlCandidates();
    this.currentUrl = this.candidates[0];
    this.connectTimeoutMs = options.connectTimeoutMs ?? SIGNALING_CONNECT_TIMEOUT_MS;
    this.reconnectDelaysMs = options.reconnectDelaysMs ?? SIGNALING_RECONNECT_DELAYS_MS;
    this.WebSocketImpl = options.WebSocketImpl ?? WebSocket;
    this.ws = this.connect();
  }

  private setConnectionState(state: SignalingConnectionState): void {
    if (this.state === state) return;
    this.state = state;
    try {
      this.handlers.onConnectionStateChange?.(state);
    } catch {
      // Observers must never break signaling.
    }
  }

  private connect(): WebSocket {
    // Pre-open retries cycle through the candidate origins so a blocked
    // primary origin does not prevent joining via a secondary one.
    this.currentUrl = this.candidates[this.reconnectAttempts % this.candidates.length];
    const socket = new this.WebSocketImpl(this.currentUrl);
    this.ws = socket;
    this.armConnectTimer(socket);

    socket.onopen = () => {
      if (socket !== this.ws || this.intentionalClose || this.closeReported) return;
      this.opened = true;
      this.clearConnectTimer();
      this.setConnectionState("connected");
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
      // The connect-timeout path already handled this socket's close; the
      // browser's own close event for it must not be handled twice.
      if (socket === this.timedOutSocket) return;
      this.handleSocketClose(event);
    };

    return socket;
  }

  private armConnectTimer(socket: WebSocket): void {
    this.clearConnectTimer();
    if (this.connectTimeoutMs <= 0) return;
    this.connectTimer = setTimeout(() => {
      this.connectTimer = null;
      if (socket !== this.ws || this.opened || this.intentionalClose || this.closeReported) {
        return;
      }
      if (socket.readyState !== WS_CONNECTING) return;
      this.timedOutSocket = socket;
      try {
        socket.close();
      } catch {
        // Handle the close locally below regardless.
      }
      this.handleSocketClose({
        code: 1006,
        reason: "connect timeout",
      } as CloseEvent);
    }, this.connectTimeoutMs);
    // Never keep a Node test/process alive just for this timer.
    (this.connectTimer as unknown as { unref?: () => void }).unref?.();
  }

  private clearConnectTimer(): void {
    if (this.connectTimer !== null) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
  }

  private handleSocketClose(event: CloseEvent): void {
    if (this.closeReported) return;
    this.clearConnectTimer();
    if (!this.intentionalClose && !this.opened && this.reconnectTimer === null) {
      const delay = this.reconnectDelaysMs[this.reconnectAttempts];
      if (delay !== undefined) {
        this.reconnectAttempts += 1;
        this.setConnectionState("reconnecting");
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
    this.clearConnectTimer();
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.outbox.length = 0;
    this.setConnectionState(info.expected ? "closed" : "failed");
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
    this.clearConnectTimer();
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
