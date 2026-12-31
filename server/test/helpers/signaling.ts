import { WebSocket } from "ws";
import { DEFAULT_HEARTBEAT_INTERVAL_MS, type ServerConfig } from "../../src/config.js";
import {
  parseServerMessage,
  type ClientMessage,
  type ServerMessage,
} from "../../src/protocol.js";
import { createServer, type MeetingServer } from "../../src/server.js";

export const ALLOWED_ORIGIN = "http://localhost:5173";

export const baseConfig: ServerConfig = {
  port: 0,
  allowedOrigins: [ALLOWED_ORIGIN],
  roomGraceMs: 600_000,
  maxRooms: 100,
  roomCreateLimitPerMinute: 1000,
  maxParticipants: null,
  stunUrls: ["stun:stun.l.google.com:19302"],
  turn: null,
  meteredTurn: null,
  publicTurnFallback: false,
  heartbeatIntervalMs: DEFAULT_HEARTBEAT_INTERVAL_MS,
};

export type MessageOf<T extends ServerMessage["type"]> = Extract<ServerMessage, { type: T }>;

interface MessageWaiter {
  type: ServerMessage["type"];
  predicate: (message: ServerMessage) => boolean;
  resolve: (message: ServerMessage) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class TestClient {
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
      const text =
        typeof data === "string"
          ? data
          : Buffer.isBuffer(data)
            ? data.toString("utf8")
            : Buffer.concat(data).toString("utf8");
      const parsed = parseServerMessage(JSON.parse(text));
      if (!parsed.ok) throw new Error(`Server sent an invalid message: ${text}`);
      this.messages.push(parsed.message);
      this.flushWaiters();
    });

    this.closed = new Promise((resolve) => {
      ws.on("close", (code, reason) => {
        for (const waiter of this.waiters.splice(0)) {
          clearTimeout(waiter.timer);
          waiter.reject(
            new Error(`Socket closed (${code}) while waiting for a "${waiter.type}" message`),
          );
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

  /** Wait for the next error frame (optionally of a specific code). */
  waitForError(code?: string, timeoutMs = 2000): Promise<MessageOf<"error">> {
    return this.waitFor(
      "error",
      code === undefined ? undefined : (message) => message.code === code,
      timeoutMs,
    );
  }

  /** All messages received so far of one type, in order. */
  all<T extends ServerMessage["type"]>(type: T): Array<MessageOf<T>> {
    return this.messages.filter(
      (message): message is MessageOf<T> => message.type === type,
    );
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

export class UpgradeRejectedError extends Error {
  readonly statusCode: number;
  constructor(statusCode: number) {
    super(`WebSocket upgrade rejected with HTTP ${statusCode}`);
    this.name = "UpgradeRejectedError";
    this.statusCode = statusCode;
  }
}

const servers: MeetingServer[] = [];

export async function startServer(overrides: Partial<ServerConfig> = {}) {
  const server = createServer({ ...baseConfig, ...overrides });
  const port = await server.listen(0, "127.0.0.1");
  servers.push(server);
  return { server, port, baseUrl: `http://127.0.0.1:${port}` };
}

export async function closeServers(): Promise<void> {
  await Promise.all(servers.splice(0).map((server) => server.close()));
}

let ipCounter = 0;

export async function createRoom(
  port: number,
): Promise<{ roomId: string; hostToken: string }> {
  ipCounter += 1;
  const response = await fetch(`http://127.0.0.1:${port}/api/rooms`, {
    method: "POST",
    headers: { "x-forwarded-for": `198.51.100.${(ipCounter % 200) + 1}` },
  });
  if (response.status !== 201) {
    throw new Error(`Expected room creation to return 201, got ${response.status}`);
  }
  return (await response.json()) as { roomId: string; hostToken: string };
}

export function connect(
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

export async function upgradeStatus(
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

/** Send a join and wait for the `joined` snapshot (bare; for host-token flows use it directly). */
export async function joinRoom(
  client: TestClient,
  roomId: string,
  name: string,
  hostToken?: string,
): Promise<MessageOf<"joined">> {
  if (hostToken === undefined) client.send({ type: "join", roomId, name });
  else client.send({ type: "join", roomId, name, hostToken });
  return client.waitFor("joined");
}

/** Admit a named guest and wait until existing participants observe the room-state update. */
export async function joinGuest(
  port: number,
  roomId: string,
  name: string,
  options: { autoPong?: boolean } = {},
): Promise<{
  client: TestClient;
  joined: MessageOf<"joined">;
  id: string;
}> {
  const client = await connect(port, { autoPong: options.autoPong ?? true });
  const joined = await joinRoom(client, roomId, name);
  return { client, joined, id: joined.self.id };
}

/** Create a room over REST and admit its host-token holder as the first participant. */
export async function createRoomWithHost(port: number, name = "Ada") {
  const { roomId, hostToken } = await createRoom(port);
  const host = await connect(port);
  const hostJoined = await joinRoom(host, roomId, name, hostToken);
  return { roomId, hostToken, host, hostId: hostJoined.self.id, hostJoined };
}

/** Find one participant entry in a room-state / joined snapshot by id. */
export function participantEntry(
  snapshot: { participants: Array<{ id: string }> },
  id: string,
) {
  return snapshot.participants.find((participant) => participant.id === id);
}

export function settle(ms = 60): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function until(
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

export async function roomResponse(
  port: number,
  roomId: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(`http://127.0.0.1:${port}/api/rooms/${roomId}`);
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

export async function roomStatus(port: number, roomId: string): Promise<number> {
  const { status } = await roomResponse(port, roomId);
  return status;
}
