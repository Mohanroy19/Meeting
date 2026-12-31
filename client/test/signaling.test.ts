import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SIGNALING_CONNECT_TIMEOUT_MS,
  SIGNALING_RECONNECT_DELAYS_MS,
  SignalingClient,
  type SignalingCloseInfo,
  type SignalingConnectionState,
} from "../src/call/signaling";
import {
  parseServerMessage,
  type ClientMessage,
  type PeerInfo,
  type RoomSettings,
  type SelfInfo,
  type ServerMessage,
} from "../src/call/protocol";

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];

  readonly url: string;
  readyState = 0; // CONNECTING
  readonly sent: string[] = [];
  readonly closeCalls: Array<{ code?: number; reason?: string }> = [];
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  send(data: string): void {
    if (this.readyState === 0) throw new Error("InvalidStateError: still connecting");
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.closeCalls.push({ code, reason });
    if (this.readyState === 0 || this.readyState === 1) this.readyState = 2;
  }

  simulateOpen(): void {
    this.readyState = 1;
    this.onopen?.(new Event("open"));
  }

  simulateMessage(data: unknown): void {
    this.onmessage?.({ data } as MessageEvent);
  }

  simulateClose(code = 1006, reason = ""): void {
    this.readyState = 3;
    this.onclose?.({ code, reason } as CloseEvent);
  }
}

function setup(
  options: {
    url?: string;
    urls?: readonly string[];
    connectTimeoutMs?: number;
    reconnectDelaysMs?: readonly number[];
    withMalformedHandler?: boolean;
  } = {},
) {
  FakeWebSocket.instances = [];
  const messages: ServerMessage[] = [];
  const closes: SignalingCloseInfo[] = [];
  const malformed: unknown[] = [];
  const states: SignalingConnectionState[] = [];
  const client = new SignalingClient(
    {
      onMessage: (message) => messages.push(message),
      onClose: (info) => closes.push(info),
      onConnectionStateChange: (state) => states.push(state),
      ...(options.withMalformedHandler === false
        ? {}
        : { onMalformedMessage: (raw: unknown) => malformed.push(raw) }),
    },
    {
      WebSocketImpl: FakeWebSocket as unknown as typeof WebSocket,
      ...(options.url === undefined ? {} : { url: options.url }),
      ...(options.urls === undefined ? {} : { urls: options.urls }),
      ...(options.connectTimeoutMs === undefined
        ? {}
        : { connectTimeoutMs: options.connectTimeoutMs }),
      ...(options.reconnectDelaysMs === undefined
        ? {}
        : { reconnectDelaysMs: options.reconnectDelaysMs }),
    },
  );
  const socket = FakeWebSocket.instances[0];
  return { client, socket, messages, closes, malformed, states };
}

const JOIN: ClientMessage = { type: "join", roomId: "AbCdEfGhIjKlMnOpQrStUv", name: "Ada" };
const MEDIA_STATE: ClientMessage = { type: "media-state", audioEnabled: true, videoEnabled: false };
const OFFER: ClientMessage = { type: "offer", to: "p2", sdp: "v=0 offer" };

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("SignalingClient: URL derivation", () => {
  it("derives a same-origin ws URL from the page location", () => {
    const { socket } = setup();
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    expect(socket.url).toBe(`${protocol}//${window.location.host}/ws`);
  });

  it("derives wss://<server>/ws from VITE_SERVER_URL", () => {
    vi.stubEnv("VITE_SERVER_URL", "https://signal.example.com/");
    const { socket } = setup();
    expect(socket.url).toBe("wss://signal.example.com/ws");
  });

  it("lets an explicit url option win over the derived URL", () => {
    vi.stubEnv("VITE_SERVER_URL", "https://signal.example.com/");
    const { socket } = setup({ url: "ws://127.0.0.1:3001/ws" });
    expect(socket.url).toBe("ws://127.0.0.1:3001/ws");
  });
});

describe("SignalingClient: sending", () => {
  it("queues messages sent while connecting and flushes them in order on open", () => {
    const { client, socket } = setup({ url: "ws://test/ws" });

    expect(client.send(JOIN)).toBe(true);
    expect(client.send(MEDIA_STATE)).toBe(true);
    expect(socket.sent).toEqual([]);

    socket.simulateOpen();

    expect(socket.sent).toEqual([JSON.stringify(JOIN), JSON.stringify(MEDIA_STATE)]);
    expect(client.send(OFFER)).toBe(true);
    expect(socket.sent[2]).toBe(JSON.stringify(OFFER));
  });

  it("serializes every client message type as JSON", () => {
    const { client, socket } = setup({ url: "ws://test/ws" });
    socket.simulateOpen();
    const outbound: ClientMessage[] = [
      JOIN,
      OFFER,
      { type: "answer", to: "p2", sdp: "v=0 answer" },
      {
        type: "ice-candidate",
        to: "p2",
        candidate: { candidate: "candidate:1", sdpMid: "0", sdpMLineIndex: 0, usernameFragment: "abcd" },
      },
      MEDIA_STATE,
      { type: "leave" },
      { type: "restart-request", to: "p2" },
      { type: "chat", text: "hello" },
      { type: "participant-mute", participantId: "p2" },
      { type: "participant-ask-unmute", participantId: "p2" },
      { type: "participant-camera-off", participantId: "p2" },
      { type: "participant-ask-camera-on", participantId: "p2" },
      { type: "mute-all" },
      { type: "set-cohost", participantId: "p2", enabled: true },
      { type: "participant-chat-block", participantId: "p2", blocked: true },
      { type: "kick", participantId: "p2" },
      { type: "lock", locked: true },
      { type: "waiting-room", enabled: false },
      { type: "admit", waitingId: "w1" },
      { type: "reject", waitingId: "w1" },
      { type: "chat-enabled", enabled: false },
      { type: "end-meeting" },
    ];
    for (const message of outbound) expect(client.send(message)).toBe(true);
    expect(socket.sent).toEqual(outbound.map((message) => JSON.stringify(message)));
  });

  it("returns false instead of throwing when the socket is closed", () => {
    const { client, socket } = setup({ url: "ws://test/ws" });
    socket.readyState = 3;
    expect(client.send(JOIN)).toBe(false);
    expect(socket.sent).toEqual([]);
  });
});

describe("SignalingClient: receiving", () => {
  const SELF: SelfInfo = { id: "p1", name: "Ada", role: "host" };
  const PEER: PeerInfo = {
    id: "p2",
    name: "Grace",
    role: "participant",
    mediaState: { audioEnabled: false, videoEnabled: true },
    audioLocked: false,
    videoLocked: false,
    chatBlocked: false,
  };
  const SETTINGS: RoomSettings = { locked: false, waitingRoomEnabled: false, chatEnabled: true };
  const SELF_PEER: PeerInfo = {
    ...SELF,
    mediaState: { audioEnabled: true, videoEnabled: true },
    audioLocked: false,
    videoLocked: false,
    chatBlocked: false,
  };
  const snapshot = (): {
    self: SelfInfo;
    participants: PeerInfo[];
    settings: RoomSettings;
    waiting: [];
  } => ({
    self: SELF,
    participants: [SELF_PEER, PEER],
    settings: SETTINGS,
    waiting: [],
  });
  const serverMessages: ServerMessage[] = [
    { type: "joined", roomId: "room-1", ...snapshot() },
    { type: "room-state", ...snapshot() },
    { type: "waiting", roomId: "room-1", self: { id: "w1", name: "Linus" } },
    { type: "offer", from: "p1", sdp: "v=0 offer" },
    { type: "answer", from: "p2", sdp: "v=0 answer" },
    {
      type: "ice-candidate",
      from: "p1",
      candidate: { candidate: "candidate:1", sdpMid: "0", sdpMLineIndex: 0, usernameFragment: "abcd" },
    },
    { type: "restart-request", from: "p2" },
    {
      type: "chat",
      message: { id: "m1", from: "p2", name: "Grace", text: "hi", sentAt: 1700000000000 },
    },
    { type: "moderation", action: "mute", byName: "Ada", message: "Ada muted you" },
    { type: "moderation", action: "ask-camera-on", byName: "Ada" },
    { type: "removed", reason: "kicked", byId: "p1", byName: "Ada" },
    { type: "error", code: "room-full", message: "Meeting is full" },
  ];

  it("dispatches parsed server messages in order", () => {
    const { socket, messages, malformed } = setup({ url: "ws://test/ws" });
    socket.simulateOpen();
    for (const message of serverMessages) socket.simulateMessage(JSON.stringify(message));

    expect(messages).toEqual(serverMessages);
    expect(malformed).toEqual([]);
  });

  it("surfaces malformed and unrecognized frames without throwing and keeps working", () => {
    const { socket, messages, malformed } = setup({ url: "ws://test/ws" });
    socket.simulateOpen();

    const badFrames: unknown[] = [
      "{not json",
      "null",
      "42",
      JSON.stringify({ type: "dance" }),
      JSON.stringify({ type: "offer", from: "p1" }),
      JSON.stringify({ type: "joined", roomId: "r", self: { id: "p1", name: "Ada" } }),
      JSON.stringify({ type: "peer-left", peerId: "p2" }),
      JSON.stringify({ type: "error", code: "unknown-code", message: "x" }),
      new ArrayBuffer(4),
    ];
    for (const frame of badFrames) expect(() => socket.simulateMessage(frame)).not.toThrow();

    expect(messages).toEqual([]);
    expect(malformed).toHaveLength(badFrames.length);

    // The socket keeps processing valid frames afterwards.
    const valid: ServerMessage = { type: "restart-request", from: "p2" };
    socket.simulateMessage(JSON.stringify(valid));
    expect(messages).toEqual([valid]);
  });

  it("works without a malformed-message handler", () => {
    const { socket, messages } = setup({ url: "ws://test/ws", withMalformedHandler: false });
    expect(() => socket.simulateMessage("{oops")).not.toThrow();
    expect(messages).toEqual([]);
  });
});

describe("SignalingClient: close semantics", () => {
  it("sends leave, closes with 1000, and reports an expected close exactly once", () => {
    const { client, socket, closes } = setup({ url: "ws://test/ws" });
    socket.simulateOpen();
    client.send(JOIN);

    client.leave();

    expect(socket.sent).toEqual([JSON.stringify(JOIN), JSON.stringify({ type: "leave" })]);
    expect(socket.closeCalls).toEqual([{ code: 1000, reason: "Left" }]);
    expect(client.send(OFFER)).toBe(false);

    socket.simulateClose(1000, "Left");
    expect(closes).toEqual([{ code: 1000, reason: "Left", expected: true }]);

    // Duplicate close events and repeated leave() calls are ignored.
    socket.simulateClose(1006, "late");
    client.leave();
    expect(closes).toHaveLength(1);
    expect(socket.closeCalls).toHaveLength(1);
    expect(socket.sent.filter((frame) => frame.includes("leave"))).toHaveLength(1);
  });

  it("reports an unexpected close and stops accepting sends", () => {
    const { client, socket, closes } = setup({ url: "ws://test/ws" });
    socket.simulateOpen();

    socket.simulateClose(1006, "network lost");

    expect(closes).toEqual([{ code: 1006, reason: "network lost", expected: false }]);
    expect(client.send(OFFER)).toBe(false);
    client.leave();
    expect(socket.closeCalls).toEqual([]);
    expect(closes).toHaveLength(1);
  });

  it("retries with bounded backoff when the socket closes before opening, then reports once and discards the queue", () => {
    vi.useFakeTimers();
    try {
      const { client, socket, closes } = setup({ url: "ws://test/ws" });
      expect(client.send(JOIN)).toBe(true);

      socket.simulateClose(1006, "");
      // No immediate close report and no new socket yet: backoff is pending.
      expect(closes).toEqual([]);
      expect(FakeWebSocket.instances).toHaveLength(1);
      // Sends during the backoff window are queued, not dropped.
      expect(client.send(MEDIA_STATE)).toBe(true);

      for (const [index, delay] of SIGNALING_RECONNECT_DELAYS_MS.entries()) {
        vi.advanceTimersByTime(delay);
        expect(FakeWebSocket.instances).toHaveLength(index + 2);
        const isLast = index === SIGNALING_RECONNECT_DELAYS_MS.length - 1;
        FakeWebSocket.instances[index + 1].simulateClose(1006, isLast ? "still down" : "");
        if (!isLast) expect(closes).toEqual([]);
      }

      // Retries exhausted: reported exactly once, queue discarded.
      expect(closes).toEqual([{ code: 1006, reason: "still down", expected: false }]);
      for (const instance of FakeWebSocket.instances) {
        expect(instance.sent).toEqual([]);
      }
      expect(client.send(OFFER)).toBe(false);

      // A late open event on an old socket cannot flush anything.
      socket.simulateOpen();
      expect(socket.sent).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("flushes the queued join on a successful retry before first open", () => {
    vi.useFakeTimers();
    try {
      const { client, socket, closes } = setup({ url: "ws://test/ws" });
      expect(client.send(JOIN)).toBe(true);

      socket.simulateClose(1006, "");
      vi.advanceTimersByTime(1000);
      const retrySocket = FakeWebSocket.instances[1];
      retrySocket.simulateOpen();

      expect(retrySocket.sent).toEqual([JSON.stringify(JOIN)]);
      expect(closes).toEqual([]);
      expect(client.send(MEDIA_STATE)).toBe(true);
      expect(retrySocket.sent).toEqual([JSON.stringify(JOIN), JSON.stringify(MEDIA_STATE)]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels a pending reconnect on leave() and reports an expected close once", () => {
    vi.useFakeTimers();
    try {
      const { client, socket, closes } = setup({ url: "ws://test/ws" });
      expect(client.send(JOIN)).toBe(true);
      socket.simulateClose(1006, "");
      expect(FakeWebSocket.instances).toHaveLength(1);

      client.leave();
      expect(closes).toEqual([{ code: 1000, reason: "Left", expected: true }]);

      vi.advanceTimersByTime(10000);
      expect(FakeWebSocket.instances).toHaveLength(1);
      client.leave();
      expect(closes).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("handles leave() before the socket opens: closes without flushing queued frames", () => {
    const { client, socket, closes } = setup({ url: "ws://test/ws" });
    expect(client.send(JOIN)).toBe(true);

    client.leave();

    expect(socket.closeCalls).toEqual([{ code: 1000, reason: "Left" }]);
    expect(socket.sent).toEqual([]);

    socket.simulateOpen();
    expect(socket.sent).toEqual([]);

    socket.simulateClose(1000, "Left");
    expect(closes).toEqual([{ code: 1000, reason: "Left", expected: true }]);
  });
});

describe("SignalingClient: connect timeout, states, and candidate cycling", () => {
  it("abandons a hung CONNECTING socket at the timeout and retries, reported as reconnecting", () => {
    vi.useFakeTimers();
    try {
      const { client, socket, closes, states } = setup({
        url: "ws://primary/ws",
        connectTimeoutMs: 5_000,
      });
      expect(client.send(JOIN)).toBe(true);
      expect(client.connectionState).toBe("connecting");

      // Handshake hangs (no open, no close) past the connect timeout.
      vi.advanceTimersByTime(5_000);
      expect(socket.closeCalls).toHaveLength(1);
      expect(client.connectionState).toBe("reconnecting");
      expect(states).toEqual(["reconnecting"]);
      expect(closes).toEqual([]);

      // The browser's own late close event for the timed-out socket is ignored.
      socket.simulateClose(1006, "late");
      expect(FakeWebSocket.instances).toHaveLength(1);

      // Backoff retry connects and flushes the queued join.
      vi.advanceTimersByTime(SIGNALING_RECONNECT_DELAYS_MS[0]);
      expect(FakeWebSocket.instances).toHaveLength(2);
      const retrySocket = FakeWebSocket.instances[1];
      retrySocket.simulateOpen();
      expect(retrySocket.sent).toEqual([JSON.stringify(JOIN)]);
      expect(states).toEqual(["reconnecting", "connected"]);
      expect(client.connectionState).toBe("connected");
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports connected on open and closed after an intentional leave", () => {
    const { client, socket, states } = setup({ url: "ws://test/ws" });
    socket.simulateOpen();
    expect(states).toEqual(["connected"]);
    client.leave();
    socket.simulateClose(1000, "Left");
    expect(states).toEqual(["connected", "closed"]);
    expect(client.connectionState).toBe("closed");
  });

  it("reports failed after exhausting a shortened reconnect schedule", () => {
    vi.useFakeTimers();
    try {
      const { socket, closes, states } = setup({
        url: "ws://test/ws",
        reconnectDelaysMs: [10, 20],
        connectTimeoutMs: 0,
      });
      socket.simulateClose(1006, "");
      vi.advanceTimersByTime(10);
      FakeWebSocket.instances[1].simulateClose(1006, "");
      vi.advanceTimersByTime(20);
      FakeWebSocket.instances[2].simulateClose(1006, "still down");
      expect(states).toEqual(["reconnecting", "failed"]);
      expect(closes).toEqual([{ code: 1006, reason: "still down", expected: false }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("cycles pre-open retries across candidate URLs and connects via the secondary", () => {
    vi.useFakeTimers();
    try {
      const { client, socket, states } = setup({
        urls: ["ws://primary/ws", "ws://secondary/ws"],
        connectTimeoutMs: 0,
      });
      expect(socket.url).toBe("ws://primary/ws");
      expect(client.url).toBe("ws://primary/ws");
      expect(client.send(JOIN)).toBe(true);

      socket.simulateClose(1006, "");
      vi.advanceTimersByTime(SIGNALING_RECONNECT_DELAYS_MS[0]);

      const retrySocket = FakeWebSocket.instances[1];
      expect(retrySocket.url).toBe("ws://secondary/ws");
      expect(client.url).toBe("ws://secondary/ws");
      retrySocket.simulateOpen();
      expect(retrySocket.sent).toEqual([JSON.stringify(JOIN)]);
      expect(states).toEqual(["reconnecting", "connected"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses the documented default connect timeout", () => {
    expect(SIGNALING_CONNECT_TIMEOUT_MS).toBe(10_000);
  });
});

describe("parseServerMessage", () => {
  it("accepts candidate frames with optional and null fields", () => {
    const message = parseServerMessage({
      type: "ice-candidate",
      from: "p1",
      candidate: { candidate: "candidate:1", sdpMid: null, sdpMLineIndex: null },
    });
    expect(message).toEqual({
      type: "ice-candidate",
      from: "p1",
      candidate: { candidate: "candidate:1", sdpMid: null, sdpMLineIndex: null },
    });
  });

  it.each([
    ["non-object", "hello"],
    ["array", []],
    ["unknown type", { type: "hello" }],
    ["obsolete peer-joined", { type: "peer-joined", peer: { id: "q", name: "B" } }],
    ["peer-left with numeric id", { type: "peer-left", peerId: 7 }],
    ["offer from non-string", { type: "offer", from: 1, sdp: "v=0" }],
    ["candidate with fractional index", { type: "ice-candidate", from: "p", candidate: { candidate: "c", sdpMid: "0", sdpMLineIndex: 0.5 } }],
    ["candidate with negative index", { type: "ice-candidate", from: "p", candidate: { candidate: "c", sdpMid: "0", sdpMLineIndex: -1 } }],
    ["candidate with missing sdpMid", { type: "ice-candidate", from: "p", candidate: { candidate: "c", sdpMLineIndex: 0 } }],
    ["candidate with numeric usernameFragment", { type: "ice-candidate", from: "p", candidate: { candidate: "c", sdpMid: "0", sdpMLineIndex: 0, usernameFragment: 5 } }],
    ["restart-request without from", { type: "restart-request" }],
    ["error with non-string message", { type: "error", code: "room-full", message: 1 }],
  ])("rejects %s", (_label, value) => {
    expect(parseServerMessage(value)).toBeNull();
  });
});
