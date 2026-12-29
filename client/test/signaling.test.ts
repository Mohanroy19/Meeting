import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SignalingClient,
  type SignalingCloseInfo,
} from "../src/call/signaling";
import {
  parseServerMessage,
  type ClientMessage,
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

function setup(options: { url?: string; withMalformedHandler?: boolean } = {}) {
  FakeWebSocket.instances = [];
  const messages: ServerMessage[] = [];
  const closes: SignalingCloseInfo[] = [];
  const malformed: unknown[] = [];
  const client = new SignalingClient(
    {
      onMessage: (message) => messages.push(message),
      onClose: (info) => closes.push(info),
      ...(options.withMalformedHandler === false
        ? {}
        : { onMalformedMessage: (raw: unknown) => malformed.push(raw) }),
    },
    {
      WebSocketImpl: FakeWebSocket as unknown as typeof WebSocket,
      ...(options.url === undefined ? {} : { url: options.url }),
    },
  );
  const socket = FakeWebSocket.instances[0];
  return { client, socket, messages, closes, malformed };
}

const JOIN: ClientMessage = { type: "join", roomId: "AbCdEfGhIjKlMnOpQrStUv", name: "Ada" };
const MEDIA_STATE: ClientMessage = { type: "media-state", audioEnabled: true, videoEnabled: false };
const OFFER: ClientMessage = { type: "offer", sdp: "v=0 offer" };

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
      { type: "answer", sdp: "v=0 answer" },
      {
        type: "ice-candidate",
        candidate: { candidate: "candidate:1", sdpMid: "0", sdpMLineIndex: 0, usernameFragment: "abcd" },
      },
      MEDIA_STATE,
      { type: "restart-request" },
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
  const serverMessages: ServerMessage[] = [
    { type: "joined", roomId: "room-1", self: { id: "p1", name: "Ada" }, peer: null },
    {
      type: "peer-joined",
      peer: { id: "p2", name: "Grace", mediaState: { audioEnabled: true, videoEnabled: true } },
    },
    { type: "offer", from: "p1", sdp: "v=0 offer" },
    { type: "answer", from: "p2", sdp: "v=0 answer" },
    {
      type: "ice-candidate",
      from: "p1",
      candidate: { candidate: "candidate:1", sdpMid: "0", sdpMLineIndex: 0, usernameFragment: "abcd" },
    },
    { type: "media-state", from: "p2", audioEnabled: false, videoEnabled: true },
    { type: "restart-request", from: "p2" },
    { type: "peer-left", peerId: "p2" },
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
      JSON.stringify({ type: "error", code: "unknown-code", message: "x" }),
      new ArrayBuffer(4),
    ];
    for (const frame of badFrames) expect(() => socket.simulateMessage(frame)).not.toThrow();

    expect(messages).toEqual([]);
    expect(malformed).toHaveLength(badFrames.length);

    // The socket keeps processing valid frames afterwards.
    const valid: ServerMessage = { type: "peer-left", peerId: "p2" };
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

  it("discards queued messages when the socket closes before opening", () => {
    const { client, socket, closes } = setup({ url: "ws://test/ws" });
    expect(client.send(JOIN)).toBe(true);

    socket.simulateClose(1006, "");

    expect(closes).toEqual([{ code: 1006, reason: "", expected: false }]);
    expect(socket.sent).toEqual([]);

    // A late open event cannot flush the discarded queue.
    socket.simulateOpen();
    expect(socket.sent).toEqual([]);
    expect(client.send(OFFER)).toBe(false);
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
    ["joined with bad peer", { type: "joined", roomId: "r", self: { id: "p", name: "A" }, peer: { id: "q" } }],
    ["peer-joined without media state", { type: "peer-joined", peer: { id: "q", name: "B" } }],
    ["peer-left with numeric id", { type: "peer-left", peerId: 7 }],
    ["offer from non-string", { type: "offer", from: 1, sdp: "v=0" }],
    ["candidate with fractional index", { type: "ice-candidate", from: "p", candidate: { candidate: "c", sdpMid: "0", sdpMLineIndex: 0.5 } }],
    ["candidate with negative index", { type: "ice-candidate", from: "p", candidate: { candidate: "c", sdpMid: "0", sdpMLineIndex: -1 } }],
    ["candidate with missing sdpMid", { type: "ice-candidate", from: "p", candidate: { candidate: "c", sdpMLineIndex: 0 } }],
    ["candidate with numeric usernameFragment", { type: "ice-candidate", from: "p", candidate: { candidate: "c", sdpMid: "0", sdpMLineIndex: 0, usernameFragment: 5 } }],
    ["media-state with string flags", { type: "media-state", from: "p", audioEnabled: "yes", videoEnabled: true }],
    ["restart-request without from", { type: "restart-request" }],
    ["error with non-string message", { type: "error", code: "room-full", message: 1 }],
  ])("rejects %s", (_label, value) => {
    expect(parseServerMessage(value)).toBeNull();
  });
});
