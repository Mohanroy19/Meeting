import { WebSocket } from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_HEARTBEAT_INTERVAL_MS, type ServerConfig } from "../src/config.js";
import {
  CLOSE_CODES,
  MAX_MESSAGE_BYTES,
  parseServerMessage,
  type ClientMessage,
  type ServerMessage,
} from "../src/protocol.js";
import { createServer, type MeetingServer } from "../src/server.js";

const ALLOWED_ORIGIN = "http://localhost:5173";

const baseConfig: ServerConfig = {
  port: 0,
  allowedOrigins: [ALLOWED_ORIGIN],
  roomGraceMs: 600_000,
  maxRooms: 100,
  roomCreateLimitPerMinute: 1000,
  stunUrls: ["stun:stun.l.google.com:19302"],
  turn: null,
  heartbeatIntervalMs: DEFAULT_HEARTBEAT_INTERVAL_MS,
};

type MessageOf<T extends ServerMessage["type"]> = Extract<ServerMessage, { type: T }>;

interface MessageWaiter {
  type: ServerMessage["type"];
  predicate: (message: ServerMessage) => boolean;
  resolve: (message: ServerMessage) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

class TestClient {
  readonly ws: WebSocket;
  readonly messages: ServerMessage[] = [];
  readonly closed: Promise<{ code: number; reason: string }>;
  private readonly cursors = new Map<string, number>();
  private waiters: MessageWaiter[] = [];

  constructor(ws: WebSocket) {
    this.ws = ws;
    // Keep post-close socket errors (e.g. resets during oversized frames) from
    // surfacing as unhandled 'error' events.
    ws.on("error", () => {});

    ws.on("message", (data, isBinary) => {
      if (isBinary) throw new Error("Server sent an unexpected binary frame");
      const text = typeof data === "string" ? data : Buffer.isBuffer(data) ? data.toString("utf8") : Buffer.concat(data).toString("utf8");
      const parsed = parseServerMessage(JSON.parse(text));
      if (!parsed.ok) throw new Error(`Server sent an invalid message: ${text}`);
      this.messages.push(parsed.message);
      this.flushWaiters();
    });

    this.closed = new Promise((resolve) => {
      ws.on("close", (code, reason) => {
        for (const waiter of this.waiters.splice(0)) {
          clearTimeout(waiter.timer);
          waiter.reject(new Error(`Socket closed (${code}) while waiting for a "${waiter.type}" message`));
        }
        resolve({ code, reason: reason.toString() });
      });
    });
  }

  send(message: ClientMessage): void {
    this.ws.send(JSON.stringify(message));
  }

  sendRaw(data: string | Buffer): void {
    this.ws.send(data);
  }

  waitFor<T extends ServerMessage["type"]>(
    type: T,
    predicate: ((message: MessageOf<T>) => boolean) | undefined = undefined,
    timeoutMs = 2000,
  ): Promise<MessageOf<T>> {
    const matches = (message: ServerMessage): message is MessageOf<T> =>
      message.type === type &&
      (predicate === undefined || predicate(message as MessageOf<T>));

    const from = this.cursors.get(type) ?? 0;
    const existingIndex = this.messages.findIndex(
      (message, index) => index >= from && matches(message),
    );
    if (existingIndex >= 0) {
      this.cursors.set(type, existingIndex + 1);
      return Promise.resolve(this.messages[existingIndex] as MessageOf<T>);
    }

    return new Promise<MessageOf<T>>((resolve, reject) => {
      const waiter: MessageWaiter = {
        type,
        predicate: (message) => matches(message),
        resolve: (message) => resolve(message as MessageOf<T>),
        reject,
        timer: setTimeout(() => {
          this.waiters = this.waiters.filter((candidate) => candidate !== waiter);
          reject(
            new Error(
              `Timed out after ${timeoutMs}ms waiting for "${type}"; received: ${JSON.stringify(
                this.messages.map((message) => message.type),
              )}`,
            ),
          );
        }, timeoutMs),
      };
      this.waiters.push(waiter);
    });
  }

  /** Close the connection through the normal closing handshake (no leave message). */
  disconnect(): void {
    if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
      this.ws.close(1000);
    }
  }

  /** Drop the TCP connection abruptly. */
  terminate(): void {
    this.ws.terminate();
  }

  private flushWaiters(): void {
    for (const waiter of [...this.waiters]) {
      const from = this.cursors.get(waiter.type) ?? 0;
      const index = this.messages.findIndex(
        (message, candidateIndex) => candidateIndex >= from && waiter.predicate(message),
      );
      if (index < 0) continue;
      clearTimeout(waiter.timer);
      this.waiters = this.waiters.filter((candidate) => candidate !== waiter);
      this.cursors.set(waiter.type, index + 1);
      waiter.resolve(this.messages[index]);
    }
  }
}

class UpgradeRejectedError extends Error {
  readonly statusCode: number;
  constructor(statusCode: number) {
    super(`WebSocket upgrade rejected with HTTP ${statusCode}`);
    this.name = "UpgradeRejectedError";
    this.statusCode = statusCode;
  }
}

const servers: MeetingServer[] = [];

async function start(overrides: Partial<ServerConfig> = {}) {
  const server = createServer({ ...baseConfig, ...overrides });
  const port = await server.listen(0, "127.0.0.1");
  servers.push(server);
  return { server, port, baseUrl: `http://127.0.0.1:${port}` };
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

let ipCounter = 0;

async function createRoom(port: number): Promise<string> {
  ipCounter += 1;
  const response = await fetch(`http://127.0.0.1:${port}/api/rooms`, {
    method: "POST",
    headers: { "x-forwarded-for": `198.51.100.${(ipCounter % 200) + 1}` },
  });
  expect(response.status).toBe(201);
  const body = (await response.json()) as { roomId: string };
  return body.roomId;
}

function connect(
  port: number,
  options: { origin?: string | null; path?: string; autoPong?: boolean } = {},
): Promise<TestClient> {
  const { origin = ALLOWED_ORIGIN, path = "/ws", autoPong = true } = options;
  const headers: Record<string, string> = {};
  if (origin !== null) headers.Origin = origin;

  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers, autoPong });
    ws.once("open", () => resolve(new TestClient(ws)));
    ws.once("unexpected-response", (_request, response) => {
      const statusCode = response.statusCode ?? 0;
      response.destroy();
      reject(new UpgradeRejectedError(statusCode));
    });
    ws.once("error", (error) => reject(error));
  });
}

async function upgradeStatus(
  port: number,
  options: { origin?: string | null; path?: string } = {},
): Promise<number> {
  try {
    const client = await connect(port, options);
    client.terminate();
    return 101;
  } catch (error) {
    if (error instanceof UpgradeRejectedError) return error.statusCode;
    throw error;
  }
}

async function join(client: TestClient, roomId: string, name: string): Promise<MessageOf<"joined">> {
  client.send({ type: "join", roomId, name });
  return client.waitFor("joined");
}

async function createPair(port: number, options: { secondAutoPong?: boolean } = {}) {
  const roomId = await createRoom(port);
  const first = await connect(port);
  const firstJoined = await join(first, roomId, "Ada");
  const second = await connect(port, { autoPong: options.secondAutoPong ?? true });
  const secondJoined = await join(second, roomId, "Grace");
  const peerJoined = await first.waitFor("peer-joined");
  return {
    roomId,
    first,
    second,
    firstId: firstJoined.self.id,
    secondId: secondJoined.self.id,
    firstJoined,
    secondJoined,
    peerJoined,
  };
}

function settle(ms = 60): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function until(
  check: () => boolean | Promise<boolean>,
  timeoutMs = 3000,
  intervalMs = 15,
): Promise<void> {
  const startedAt = Date.now();
  for (;;) {
    if (await check()) return;
    if (Date.now() - startedAt > timeoutMs) throw new Error("Condition was not met in time");
    await settle(intervalMs);
  }
}

async function roomStatus(port: number, roomId: string): Promise<number> {
  const response = await fetch(`http://127.0.0.1:${port}/api/rooms/${roomId}`);
  await response.arrayBuffer();
  return response.status;
}

describe("signaling upgrade and origin restriction", () => {
  it("accepts connections from an allowed origin on /ws and admits joins", async () => {
    const { server, port } = await start();
    const roomId = await createRoom(port);
    const client = await connect(port);
    const joined = await join(client, roomId, "Ada");

    expect(joined.roomId).toBe(roomId);
    expect(server.registry.getRoomInfo(roomId)?.participantCount).toBe(1);
    client.disconnect();
    await client.closed;
  });

  it("rejects upgrades without an Origin header with 403 and enrolls nobody", async () => {
    const { server, port } = await start();
    const roomId = await createRoom(port);

    expect(await upgradeStatus(port, { origin: null })).toBe(403);
    await settle();
    expect(server.registry.getRoomInfo(roomId)?.participantCount).toBe(0);
  });

  it("rejects upgrades from an unlisted origin with 403", async () => {
    const { port } = await start();
    expect(await upgradeStatus(port, { origin: "https://evil.example.com" })).toBe(403);
    expect(
      await upgradeStatus(port, { origin: "http://localhost:5173.evil.example.com" }),
    ).toBe(403);
  });

  it("accepts every origin in a multi-origin allow list", async () => {
    const { port } = await start({
      allowedOrigins: ["http://localhost:5173", "https://meet.example.com"],
    });
    const client = await connect(port, { origin: "https://meet.example.com" });
    expect(client.ws.readyState).toBe(WebSocket.OPEN);
    client.disconnect();
    await client.closed;
  });

  it("rejects upgrades on paths other than /ws with 404", async () => {
    const { port } = await start();
    expect(await upgradeStatus(port, { path: "/socket" })).toBe(404);
    expect(await upgradeStatus(port, { path: "/ws/extra" })).toBe(404);
    expect(await upgradeStatus(port, { path: "/ws?room=abc" })).toBe(101);
  });
});

describe("join admission and snapshots", () => {
  it("admits the first participant with a unique identity and no peer", async () => {
    const { server, port } = await start();
    const roomId = await createRoom(port);
    const client = await connect(port);

    const joined = await join(client, roomId, "  Ada Lovelace  ");
    expect(joined).toEqual({
      type: "joined",
      roomId,
      self: { id: joined.self.id, name: "Ada Lovelace" },
      peer: null,
    });
    expect(joined.self.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(server.registry.getRoomInfo(roomId)).toEqual({
      roomId,
      participantCount: 1,
      full: false,
    });
    await settle();
    expect(client.messages).toHaveLength(1);
  });

  it("admits the second participant with the existing participant in the snapshot and notifies the first", async () => {
    const { server, port } = await start();
    const roomId = await createRoom(port);
    const first = await connect(port);
    const firstJoined = await join(first, roomId, "Ada");
    const second = await connect(port);
    const secondJoined = await join(second, roomId, "Grace");
    const peerJoined = await first.waitFor("peer-joined");

    expect(secondJoined.peer).toEqual({
      id: firstJoined.self.id,
      name: "Ada",
      mediaState: { audioEnabled: true, videoEnabled: true },
    });
    expect(peerJoined).toEqual({
      type: "peer-joined",
      peer: {
        id: secondJoined.self.id,
        name: "Grace",
        mediaState: { audioEnabled: true, videoEnabled: true },
      },
    });
    expect(secondJoined.self.id).not.toBe(firstJoined.self.id);
    expect(server.registry.getRoomInfo(roomId)?.full).toBe(true);
    await settle();
    expect(first.messages.map((message) => message.type)).toEqual(["joined", "peer-joined"]);
    expect(second.messages.map((message) => message.type)).toEqual(["joined"]);
  });

  it("includes the existing participant's latest media state in the snapshot", async () => {
    const { port } = await start();
    const roomId = await createRoom(port);
    const first = await connect(port);
    await join(first, roomId, "Ada");
    first.send({ type: "media-state", audioEnabled: false, videoEnabled: false });
    await settle();
    // Alone in the room: the state is stored without any response to the sender.
    expect(first.messages).toHaveLength(1);

    const second = await connect(port);
    const secondJoined = await join(second, roomId, "Grace");
    expect(secondJoined.peer?.mediaState).toEqual({ audioEnabled: false, videoEnabled: false });
  });

  it("rejects joins for unknown rooms with room-not-found and closes with 4001", async () => {
    const { server, port } = await start();
    const client = await connect(port);

    client.send({ type: "join", roomId: "AAAAAAAAAAAAAAAAAAAAAA", name: "Ada" });
    const error = await client.waitFor("error");
    expect(error.code).toBe("room-not-found");
    expect(error.message.length).toBeGreaterThan(0);
    expect(await client.closed).toMatchObject({ code: 4001 });
    expect(server.registry.roomCount).toBe(0);
  });

  it("rejects a third participant with room-full, closes with 4002, and leaves the pair untouched", async () => {
    const { server, port } = await start();
    const { roomId, first, second, firstId, secondId, firstJoined, secondJoined } =
      await createPair(port);

    const third = await connect(port);
    third.send({ type: "join", roomId, name: "Linus" });
    const error = await third.waitFor("error");
    expect(error.code).toBe("room-full");
    expect(await third.closed).toMatchObject({ code: 4002 });

    await settle();
    // Neither existing participant was notified of the rejected join.
    expect(first.messages.map((message) => message.type)).toEqual(["joined", "peer-joined"]);
    expect(second.messages.map((message) => message.type)).toEqual(["joined"]);
    expect(server.registry.getRoomInfo(roomId)).toEqual({
      roomId,
      participantCount: 2,
      full: true,
    });

    // The pair still relays normally.
    first.send({ type: "offer", sdp: "still-working" });
    const offer = await second.waitFor("offer");
    expect(offer).toEqual({ type: "offer", from: firstId, sdp: "still-working" });
    expect(secondId).not.toBe(firstId);
    expect(firstJoined.self.id).toBe(firstId);
    expect(secondJoined.peer?.id).toBe(firstId);
  });

  it.each([
    ["empty", ""],
    ["spaces only", "   "],
    ["tabs and newlines", "\t\n  \n"],
    ["41 ASCII characters", "x".repeat(41)],
    ["41 emoji", "😀".repeat(41)],
    ["40 characters with surrounding spaces plus one more", ` ${"x".repeat(41)} `],
  ])("rejects an invalid display name (%s) with invalid-name and closes with 4003", async (_label, name) => {
    const { server, port } = await start();
    const roomId = await createRoom(port);
    const client = await connect(port);

    client.send({ type: "join", roomId, name });
    const error = await client.waitFor("error");
    expect(error.code).toBe("invalid-name");
    expect(await client.closed).toMatchObject({ code: 4003 });
    expect(server.registry.getRoomInfo(roomId)).toEqual({
      roomId,
      participantCount: 0,
      full: false,
    });
  });

  it("accepts names of exactly 40 characters (counted as code points) and trims whitespace", async () => {
    const { port } = await start();
    const roomId = await createRoom(port);
    const client = await connect(port);
    const emojiName = "😀".repeat(40);

    const joined = await join(client, roomId, `  ${emojiName}  `);
    expect(joined.self.name).toBe(emojiName);
    expect(Array.from(joined.self.name)).toHaveLength(40);
  });

  it("does not consume a seat when a join is rejected", async () => {
    const { port } = await start();
    const roomId = await createRoom(port);
    const rejected = await connect(port);
    rejected.send({ type: "join", roomId, name: "" });
    await rejected.waitFor("error");
    await rejected.closed;

    const first = await connect(port);
    const firstJoined = await join(first, roomId, "Ada");
    const second = await connect(port);
    const secondJoined = await join(second, roomId, "Grace");
    expect(secondJoined.peer?.id).toBe(firstJoined.self.id);
  });

  it("checks the room before the name for unknown rooms", async () => {
    const { port } = await start();
    const client = await connect(port);
    client.send({ type: "join", roomId: "missing-room", name: "   " });
    const error = await client.waitFor("error");
    expect(error.code).toBe("room-not-found");
    expect(await client.closed).toMatchObject({ code: 4001 });
  });
});

describe("presence and disconnect handling", () => {
  it("notifies the remaining participant with peer-left when the other closes the socket, freeing the seat", async () => {
    const { server, port } = await start();
    const { roomId, first, second, firstId, secondId } = await createPair(port);

    second.disconnect();
    const peerLeft = await first.waitFor("peer-left");
    expect(peerLeft).toEqual({ type: "peer-left", peerId: secondId });
    expect(server.registry.getRoomInfo(roomId)).toEqual({
      roomId,
      participantCount: 1,
      full: false,
    });

    const newcomer = await connect(port);
    const newcomerJoined = await join(newcomer, roomId, "Linus");
    expect(newcomerJoined.peer).toEqual({
      id: firstId,
      name: "Ada",
      mediaState: { audioEnabled: true, videoEnabled: true },
    });
    const announced = await first.waitFor("peer-joined");
    expect(announced.peer.id).toBe(newcomerJoined.self.id);
    expect(announced.peer.name).toBe("Linus");
  });

  it("cleans up an abruptly terminated connection and frees the seat", async () => {
    const { server, port } = await start();
    const { roomId, first, second, firstId, secondId } = await createPair(port);

    second.terminate();
    const peerLeft = await first.waitFor("peer-left");
    expect(peerLeft).toEqual({ type: "peer-left", peerId: secondId });
    expect(server.registry.getRoomInfo(roomId)).toEqual({
      roomId,
      participantCount: 1,
      full: false,
    });

    const newcomer = await connect(port);
    const newcomerJoined = await join(newcomer, roomId, "Linus");
    expect(newcomerJoined.peer?.id).toBe(firstId);
    expect(newcomerJoined.peer?.name).toBe("Ada");
    await first.waitFor("peer-joined", (message) => message.peer.id === newcomerJoined.self.id);
  });

  it("keeps presence events inside their own room", async () => {
    const { port } = await start();
    const roomA = await createRoom(port);
    const roomB = await createRoom(port);

    const a1 = await connect(port);
    const a1Joined = await join(a1, roomA, "Ada");
    const a2 = await connect(port);
    const a2Joined = await join(a2, roomA, "Grace");
    await a1.waitFor("peer-joined");

    const b1 = await connect(port);
    const b1Joined = await join(b1, roomB, "Linus");

    expect(a1Joined.self.id).not.toBe(b1Joined.self.id);
    await settle();
    expect(b1.messages).toHaveLength(1);

    // Departure from room A reaches only room A's other participant.
    a2.disconnect();
    await a1.waitFor("peer-left");
    await settle();
    expect(b1.messages).toEqual([expect.objectContaining({ type: "joined" })]);
    expect(a2Joined.self.id).not.toBe(a1Joined.self.id);

    // A new participant in room A must not notify room B either.
    const a3 = await connect(port);
    await join(a3, roomA, "Margaret");
    await a1.waitFor("peer-joined", (message) => message.peer.name === "Margaret");
    await settle();
    expect(b1.messages).toHaveLength(1);
  });
});

describe("session and media relay", () => {
  it("relays offer and answer with sender identity and unchanged payload", async () => {
    const { port } = await start();
    const { first, second, firstId, secondId } = await createPair(port);
    const offerSdp = "v=0\r\no=- 4611731400430051336 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n";
    const answerSdp = "v=0\r\no=- 7614219274584779017 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n";

    first.send({ type: "offer", sdp: offerSdp });
    expect(await second.waitFor("offer")).toEqual({
      type: "offer",
      from: firstId,
      sdp: offerSdp,
    });

    second.send({ type: "answer", sdp: answerSdp });
    expect(await first.waitFor("answer")).toEqual({
      type: "answer",
      from: secondId,
      sdp: answerSdp,
    });
  });

  it("relays ICE candidates unchanged, including optional and null fields", async () => {
    const { port } = await start();
    const { first, second, firstId, secondId } = await createPair(port);

    const candidateA = {
      candidate: "candidate:842163049 1 udp 1677729535 203.0.113.5 54321 typ srflx raddr 0.0.0.0 rport 0",
      sdpMid: "0",
      sdpMLineIndex: 0,
      usernameFragment: "4Z3h",
    };
    first.send({ type: "ice-candidate", candidate: candidateA });
    expect(await second.waitFor("ice-candidate")).toEqual({
      type: "ice-candidate",
      from: firstId,
      candidate: candidateA,
    });

    const candidateB = {
      candidate: "candidate:1 1 UDP 2122260223 192.0.2.1 60000 typ host",
      sdpMid: null,
      sdpMLineIndex: null,
    };
    second.send({ type: "ice-candidate", candidate: candidateB });
    expect(await first.waitFor("ice-candidate")).toEqual({
      type: "ice-candidate",
      from: secondId,
      candidate: candidateB,
    });
  });

  it("relays media-state, stores it, and does not echo it to the sender", async () => {
    const { server, port } = await start();
    const { roomId, first, second, firstId, secondId } = await createPair(port);

    first.send({ type: "media-state", audioEnabled: true, videoEnabled: false });
    expect(await second.waitFor("media-state")).toEqual({
      type: "media-state",
      from: firstId,
      audioEnabled: true,
      videoEnabled: false,
    });
    expect(server.registry.getPeer(roomId, secondId)?.mediaState).toEqual({
      audioEnabled: true,
      videoEnabled: false,
    });

    second.send({ type: "media-state", audioEnabled: false, videoEnabled: false });
    expect(await first.waitFor("media-state")).toEqual({
      type: "media-state",
      from: secondId,
      audioEnabled: false,
      videoEnabled: false,
    });

    await settle();
    // The sender never receives its own media-state echo.
    expect(first.messages.map((message) => message.type)).toEqual([
      "joined",
      "peer-joined",
      "media-state",
    ]);
    expect(second.messages.map((message) => message.type)).toEqual(["joined", "media-state"]);
  });

  it("relays restart-request to the peer with the sender identity", async () => {
    const { port } = await start();
    const { first, second, secondId } = await createPair(port);

    second.send({ type: "restart-request" });
    expect(await first.waitFor("restart-request")).toEqual({
      type: "restart-request",
      from: secondId,
    });
    await settle();
    expect(second.messages.map((message) => message.type)).toEqual(["joined"]);
  });

  it("answers offer, answer, and restart-request with no-peer errors while alone, and drops ICE silently", async () => {
    const { port } = await start();
    const roomId = await createRoom(port);
    const solo = await connect(port);
    await join(solo, roomId, "Ada");

    for (const message of [
      { type: "offer", sdp: "v=0" },
      { type: "answer", sdp: "v=0" },
      { type: "restart-request" },
    ] as const) {
      solo.send(message);
      const error = await solo.waitFor("error");
      expect(error.code).toBe("no-peer");
    }

    solo.send({
      type: "ice-candidate",
      candidate: { candidate: "candidate:1", sdpMid: "0", sdpMLineIndex: 0 },
    });
    solo.send({ type: "media-state", audioEnabled: false, videoEnabled: true });
    await settle();

    // Drops and state updates produce no error and do not disconnect the sender.
    expect(solo.messages.map((message) => message.type)).toEqual([
      "joined",
      "error",
      "error",
      "error",
    ]);
    expect(solo.ws.readyState).toBe(WebSocket.OPEN);

    const newcomer = await connect(port);
    const joined = await join(newcomer, roomId, "Grace");
    expect(joined.peer?.mediaState).toEqual({ audioEnabled: false, videoEnabled: true });
  });

  it("never relays messages or ICE between different rooms", async () => {
    const { port } = await start();
    const { first: a1, second: a2 } = await createPair(port);
    const { first: b1, second: b2 } = await createPair(port);

    a1.send({ type: "offer", sdp: "room-a-offer" });
    await a2.waitFor("offer");
    a1.send({
      type: "ice-candidate",
      candidate: { candidate: "candidate:room-a", sdpMid: "0", sdpMLineIndex: 0 },
    });
    await a2.waitFor("ice-candidate");
    await settle();

    expect(b1.messages.map((message) => message.type)).toEqual(["joined", "peer-joined"]);
    expect(b2.messages.map((message) => message.type)).toEqual(["joined"]);
  });
});

describe("explicit leave", () => {
  it("removes the leaver, notifies the peer, closes with 1000, and frees the seat", async () => {
    const { server, port } = await start();
    const { roomId, first, second, firstId, secondId } = await createPair(port);

    second.send({ type: "leave" });
    const peerLeft = await first.waitFor("peer-left");
    expect(peerLeft).toEqual({ type: "peer-left", peerId: secondId });
    expect(await second.closed).toMatchObject({ code: 1000 });
    expect(server.registry.getRoomInfo(roomId)).toEqual({
      roomId,
      participantCount: 1,
      full: false,
    });

    // Messages sent after leaving are not relayed on the leaver's behalf.
    first.send({ type: "offer", sdp: "anyone-there" });
    const error = await first.waitFor("error");
    expect(error.code).toBe("no-peer");
    expect(second.messages.map((message) => message.type)).toEqual(["joined"]);

    const newcomer = await connect(port);
    const newcomerJoined = await join(newcomer, roomId, "Linus");
    expect(newcomerJoined.peer?.id).toBe(firstId);
    const announced = await first.waitFor("peer-joined");
    expect(announced.peer.id).toBe(newcomerJoined.self.id);
    expect(announced.peer.name).toBe("Linus");
  });

  it("keeps an emptied room joinable during its grace period after the last participant leaves", async () => {
    const { server, port } = await start();
    const roomId = await createRoom(port);
    const solo = await connect(port);
    const joined = await join(solo, roomId, "Ada");

    solo.send({ type: "leave" });
    expect(await solo.closed).toMatchObject({ code: 1000 });
    expect(server.registry.getRoomInfo(roomId)).toEqual({
      roomId,
      participantCount: 0,
      full: false,
    });

    const newcomer = await connect(port);
    const newcomerJoined = await join(newcomer, roomId, "Grace");
    expect(newcomerJoined.peer).toBeNull();
    expect(newcomerJoined.self.id).not.toBe(joined.self.id);
  });
});

describe("message validation and limits", () => {
  async function expectInvalidFirstFrame(client: TestClient): Promise<void> {
    const error = await client.waitFor("error");
    expect(error.code).toBe("invalid-message");
    expect(await client.closed).toMatchObject({ code: CLOSE_CODES.INVALID_FIRST_MESSAGE });
  }

  it.each([
    ["malformed JSON", "{not json"],
    ["empty frame", ""],
    ["JSON array", "[]"],
    ["JSON null", "null"],
    ["unrecognized type", JSON.stringify({ type: "dance" })],
    ["join missing name", JSON.stringify({ type: "join", roomId: "x" })],
    ["join with numeric name", JSON.stringify({ type: "join", roomId: "x", name: 5 })],
    ["offer missing sdp", JSON.stringify({ type: "offer" })],
    ["binary frame", Buffer.from([0xde, 0xad, 0xbe, 0xef])],
  ])("closes the connection with 4000 on an invalid first frame: %s", async (_label, frame) => {
    const { server, port } = await start();
    const roomId = await createRoom(port);
    const client = await connect(port);

    client.sendRaw(frame);
    await expectInvalidFirstFrame(client);
    expect(server.registry.getRoomInfo(roomId)?.participantCount).toBe(0);
  });

  it("drops well-formed signaling messages sent before join with not-joined and still admits a later join", async () => {
    const { port } = await start();
    const roomId = await createRoom(port);
    const client = await connect(port);

    for (const message of [
      { type: "offer", sdp: "v=0" },
      { type: "answer", sdp: "v=0" },
      { type: "restart-request" },
      { type: "leave" },
      {
        type: "ice-candidate",
        candidate: { candidate: "candidate:1", sdpMid: "0", sdpMLineIndex: 0 },
      },
      { type: "media-state", audioEnabled: false, videoEnabled: false },
    ] as const) {
      client.send(message);
      const error = await client.waitFor("error");
      expect(error.code).toBe("not-joined");
    }
    expect(client.ws.readyState).toBe(WebSocket.OPEN);

    const joined = await join(client, roomId, "Ada");
    expect(joined.peer).toBeNull();
  });

  it("answers malformed, unrecognized, binary, and repeated join frames from an admitted participant with invalid-message while keeping the room intact", async () => {
    const { server, port } = await start();
    const { roomId, first, second, firstId, secondId } = await createPair(port);

    first.sendRaw("{oops");
    expect((await first.waitFor("error")).code).toBe("invalid-message");

    first.send({ type: "dance" } as unknown as ClientMessage);
    expect((await first.waitFor("error")).code).toBe("invalid-message");

    first.sendRaw(JSON.stringify({ type: "offer" }));
    expect((await first.waitFor("error")).code).toBe("invalid-message");

    first.sendRaw(Buffer.from([1, 2, 3]));
    expect((await first.waitFor("error")).code).toBe("invalid-message");

    // A second join from an admitted participant is not allowed either.
    first.send({ type: "join", roomId, name: "Impostor" });
    expect((await first.waitFor("error")).code).toBe("invalid-message");

    expect(first.ws.readyState).toBe(WebSocket.OPEN);
    expect(server.registry.getRoomInfo(roomId)).toEqual({
      roomId,
      participantCount: 2,
      full: true,
    });
    await settle();
    // None of the rejected frames reached or disturbed the peer.
    expect(second.messages.map((message) => message.type)).toEqual(["joined"]);

    // Normal relay still works afterwards.
    first.send({ type: "offer", sdp: "v=0 after-errors" });
    expect(await second.waitFor("offer")).toEqual({
      type: "offer",
      from: firstId,
      sdp: "v=0 after-errors",
    });
    second.send({ type: "answer", sdp: "v=0 answer" });
    expect(await first.waitFor("answer")).toEqual({
      type: "answer",
      from: secondId,
      sdp: "v=0 answer",
    });
  });

  it("rejects an oversized (>64 KiB) message from an admitted participant with message-too-large and relays nothing", async () => {
    const { server, port } = await start();
    const { roomId, first, second, firstId } = await createPair(port);

    const oversizedSdp = "x".repeat(70 * 1024);
    const payload = JSON.stringify({ type: "offer", sdp: oversizedSdp });
    expect(Buffer.byteLength(payload)).toBeGreaterThan(MAX_MESSAGE_BYTES);

    first.sendRaw(payload);
    const error = await first.waitFor("error");
    expect(error.code).toBe("message-too-large");
    expect(first.ws.readyState).toBe(WebSocket.OPEN);
    await settle();
    expect(second.messages.map((message) => message.type)).toEqual(["joined"]);
    expect(server.registry.getRoomInfo(roomId)?.participantCount).toBe(2);

    first.send({ type: "offer", sdp: "small-enough" });
    expect(await second.waitFor("offer")).toEqual({
      type: "offer",
      from: firstId,
      sdp: "small-enough",
    });
  });

  it("rejects an oversized first message with message-too-large and closes with 4000 without enrolling", async () => {
    const { server, port } = await start();
    const roomId = await createRoom(port);
    const client = await connect(port);

    client.sendRaw(JSON.stringify({ type: "join", roomId, name: "x".repeat(70 * 1024) }));
    const error = await client.waitFor("error");
    expect(error.code).toBe("message-too-large");
    expect(await client.closed).toMatchObject({ code: CLOSE_CODES.INVALID_FIRST_MESSAGE });
    expect(server.registry.getRoomInfo(roomId)?.participantCount).toBe(0);
  });

  it("accepts a message of exactly 64 KiB and rejects one byte more", async () => {
    const { port } = await start();
    const { first, second, firstId } = await createPair(port);

    const prefix = JSON.stringify({ type: "offer", sdp: "" });
    const exactSdpLength = MAX_MESSAGE_BYTES - Buffer.byteLength(prefix);
    expect(Buffer.byteLength(JSON.stringify({ type: "offer", sdp: "a".repeat(exactSdpLength) }))).toBe(
      MAX_MESSAGE_BYTES,
    );

    first.send({ type: "offer", sdp: "a".repeat(exactSdpLength) });
    const relayed = await second.waitFor("offer");
    expect(relayed.from).toBe(firstId);
    expect(relayed.sdp).toHaveLength(exactSdpLength);

    first.send({ type: "offer", sdp: "a".repeat(exactSdpLength + 1) });
    expect((await first.waitFor("error")).code).toBe("message-too-large");
    await settle(80);
    // Only the boundary-sized offer was relayed.
    expect(second.messages.filter((message) => message.type === "offer")).toHaveLength(1);
  });

  it("terminates connections that exceed the 256 KiB hard frame limit (1009) and frees the seat", async () => {
    const { server, port } = await start();
    const { roomId, first, second, secondId } = await createPair(port);

    const huge = JSON.stringify({ type: "offer", sdp: "y".repeat(300 * 1024) });
    second.sendRaw(huge);
    expect(await second.closed).toMatchObject({ code: 1009 });

    const peerLeft = await first.waitFor("peer-left");
    expect(peerLeft).toEqual({ type: "peer-left", peerId: secondId });
    expect(server.registry.getRoomInfo(roomId)?.participantCount).toBe(1);
  });
});

describe("heartbeat", () => {
  it("removes a participant that stops answering pings and notifies the peer", async () => {
    const { server, port } = await start({ heartbeatIntervalMs: 150 });
    // The second client never answers server pings, simulating a dead connection
    // (pings at 150ms, termination on the next cycle at 300ms).
    const { roomId, first, second, firstId, secondId } = await createPair(port, {
      secondAutoPong: false,
    });

    const peerLeft = await first.waitFor(
      "peer-left",
      (message) => message.peerId === secondId,
      3000,
    );
    expect(peerLeft).toEqual({ type: "peer-left", peerId: secondId });
    expect(server.registry.getRoomInfo(roomId)?.participantCount).toBe(1);
    expect(second.ws.readyState).toBe(WebSocket.CLOSED);

    // The freed seat can be reused, and room A's remaining participant sees the newcomer.
    const newcomer = await connect(port);
    const newcomerJoined = await join(newcomer, roomId, "Linus");
    expect(newcomerJoined.peer?.id).toBe(firstId);
    await first.waitFor("peer-joined", (message) => message.peer.id === newcomerJoined.self.id);
  });

  it("keeps healthy auto-ponging connections alive across many ping cycles", async () => {
    const { server, port } = await start({ heartbeatIntervalMs: 60 });
    const { roomId, first, second, firstId } = await createPair(port);

    await settle(60 * 5); // five ping cycles
    expect(server.registry.getRoomInfo(roomId)?.participantCount).toBe(2);
    expect(first.messages.map((message) => message.type)).toEqual(["joined", "peer-joined"]);
    expect(second.messages.map((message) => message.type)).toEqual(["joined"]);

    first.send({ type: "offer", sdp: "still-alive" });
    expect(await second.waitFor("offer")).toEqual({
      type: "offer",
      from: firstId,
      sdp: "still-alive",
    });
  });
});

describe("room expiry with real timers", () => {
  it("expires an empty room after the configured grace period", async () => {
    const { server, port } = await start({ roomGraceMs: 120 });
    const roomId = await createRoom(port);
    expect(await roomStatus(port, roomId)).toBe(200);

    await until(async () => (await roomStatus(port, roomId)) === 404);
    expect(server.registry.getRoomInfo(roomId)).toBeNull();

    const client = await connect(port);
    client.send({ type: "join", roomId, name: "Ada" });
    const error = await client.waitFor("error");
    expect(error.code).toBe("room-not-found");
    expect(await client.closed).toMatchObject({ code: CLOSE_CODES.ROOM_NOT_FOUND });
  });

  it("keeps an occupied room alive past the grace period and expires it after the last participant leaves", async () => {
    const { server, port } = await start({ roomGraceMs: 120 });
    const roomId = await createRoom(port);
    const client = await connect(port);
    await join(client, roomId, "Ada");

    await settle(300);
    expect(await roomStatus(port, roomId)).toBe(200);
    expect(server.registry.getRoomInfo(roomId)?.participantCount).toBe(1);

    // Leaving starts a fresh grace period.
    client.disconnect();
    await until(() => server.registry.getRoomInfo(roomId)?.participantCount === 0);
    expect(server.registry.getRoomInfo(roomId)).toEqual({
      roomId,
      participantCount: 0,
      full: false,
    });
    expect(await roomStatus(port, roomId)).toBe(200);

    await until(async () => (await roomStatus(port, roomId)) === 404);
  });

  it("cancels expiry when someone joins a room emptied during the grace period", async () => {
    const { server, port } = await start({ roomGraceMs: 150 });
    const roomId = await createRoom(port);
    const first = await connect(port);
    await join(first, roomId, "Ada");
    first.send({ type: "leave" });
    await first.closed;

    const second = await connect(port);
    const joined = await join(second, roomId, "Grace");
    expect(joined.peer).toBeNull();

    await settle(350);
    expect(await roomStatus(port, roomId)).toBe(200);
    expect(server.registry.getRoomInfo(roomId)?.participantCount).toBe(1);
  });
});
