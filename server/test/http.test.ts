import type { WebSocket } from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_HEARTBEAT_INTERVAL_MS, type ServerConfig } from "../src/config.js";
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

const servers: MeetingServer[] = [];

async function start(overrides: Partial<ServerConfig> = {}) {
  const server = createServer({ ...baseConfig, ...overrides });
  const port = await server.listen(0, "127.0.0.1");
  servers.push(server);
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

async function createRoom(baseUrl: string, ip = "198.51.100.20"): Promise<string> {
  const response = await fetch(`${baseUrl}/api/rooms`, {
    method: "POST",
    headers: { "x-forwarded-for": ip },
  });
  expect(response.status).toBe(201);
  const body = (await response.json()) as { roomId: string };
  return body.roomId;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

describe("REST API", () => {
  it("GET /health returns ok with no-store caching", async () => {
    const { baseUrl } = await start();
    const response = await fetch(`${baseUrl}/health`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/application\/json/);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ status: "ok" });
  });

  it("POST /api/rooms creates a room and GET /api/rooms/:id reports it", async () => {
    const { baseUrl, server } = await start();
    const response = await fetch(`${baseUrl}/api/rooms`, { method: "POST" });
    expect(response.status).toBe(201);
    const body = (await response.json()) as { roomId: string };
    expect(body.roomId).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(server.registry.getRoom(body.roomId)).toBeDefined();

    const infoResponse = await fetch(`${baseUrl}/api/rooms/${body.roomId}`);
    expect(infoResponse.status).toBe(200);
    expect(await infoResponse.json()).toEqual({
      roomId: body.roomId,
      participantCount: 0,
      full: false,
    });
  });

  it("reports full=true once two participants are in the room", async () => {
    const { baseUrl, server } = await start();
    const roomId = await createRoom(baseUrl);
    const ws = {} as WebSocket;
    expect(server.registry.join(roomId, "Ada", ws).ok).toBe(true);
    expect(server.registry.join(roomId, "Grace", ws).ok).toBe(true);

    const response = await fetch(`${baseUrl}/api/rooms/${roomId}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ roomId, participantCount: 2, full: true });
  });

  it("returns a JSON 404 for unknown rooms and unknown routes", async () => {
    const { baseUrl } = await start();

    const unknownRoom = await fetch(`${baseUrl}/api/rooms/AAAAAAAAAAAAAAAAAAAAAA`);
    expect(unknownRoom.status).toBe(404);
    expect(await unknownRoom.json()).toEqual({ error: "room-not-found" });

    for (const path of ["/nope", "/api/rooms/", "/api/rooms/id/extra", "/api/unknown"]) {
      const response = await fetch(`${baseUrl}${path}`);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "not-found" });
    }

    const wrongMethod = await fetch(`${baseUrl}/api/ice-servers`, { method: "DELETE" });
    expect(wrongMethod.status).toBe(404);
    expect(await wrongMethod.json()).toEqual({ error: "not-found" });
  });

  it("decodes room IDs and treats malformed encodings as not found", async () => {
    const { baseUrl } = await start();
    const badEncoding = await fetch(`${baseUrl}/api/rooms/%E0%A4%A`);
    expect(badEncoding.status).toBe(404);
    expect(await badEncoding.json()).toEqual({ error: "room-not-found" });
  });

  it("GET /api/ice-servers returns STUN only by default", async () => {
    const { baseUrl } = await start();
    const response = await fetch(`${baseUrl}/api/ice-servers`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      iceServers: [{ urls: ["stun:stun.l.google.com:19302"] }],
    });
  });

  it("GET /api/ice-servers includes TURN when configured", async () => {
    const { baseUrl } = await start({
      stunUrls: ["stun:stun.example.com:3478"],
      turn: {
        urls: ["turn:turn.example.com:3478", "turns:turn.example.com:5349"],
        username: "alice",
        credential: "s3cret",
      },
    });
    const response = await fetch(`${baseUrl}/api/ice-servers`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      iceServers: [
        { urls: ["stun:stun.example.com:3478"] },
        {
          urls: ["turn:turn.example.com:3478", "turns:turn.example.com:5349"],
          username: "alice",
          credential: "s3cret",
        },
      ],
    });
  });
});

describe("CORS", () => {
  it("emits CORS headers only for allowed origins", async () => {
    const { baseUrl } = await start();

    const allowed = await fetch(`${baseUrl}/health`, { headers: { Origin: ALLOWED_ORIGIN } });
    expect(allowed.headers.get("access-control-allow-origin")).toBe(ALLOWED_ORIGIN);
    expect(allowed.headers.get("vary")).toMatch(/Origin/i);

    const unlisted = await fetch(`${baseUrl}/health`, {
      headers: { Origin: "https://evil.example.com" },
    });
    expect(unlisted.status).toBe(200);
    expect(unlisted.headers.get("access-control-allow-origin")).toBeNull();

    const noOrigin = await fetch(`${baseUrl}/health`);
    expect(noOrigin.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("answers preflight requests with CORS headers only for allowed origins", async () => {
    const { baseUrl } = await start();

    const allowed = await fetch(`${baseUrl}/api/rooms`, {
      method: "OPTIONS",
      headers: { Origin: ALLOWED_ORIGIN, "Access-Control-Request-Method": "POST" },
    });
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get("access-control-allow-origin")).toBe(ALLOWED_ORIGIN);
    expect(allowed.headers.get("access-control-allow-methods")).toContain("POST");
    expect(allowed.headers.get("access-control-allow-headers")).toContain("Content-Type");

    const unlisted = await fetch(`${baseUrl}/api/rooms`, {
      method: "OPTIONS",
      headers: { Origin: "https://evil.example.com", "Access-Control-Request-Method": "POST" },
    });
    expect(unlisted.status).toBe(204);
    expect(unlisted.headers.get("access-control-allow-origin")).toBeNull();
    expect(unlisted.headers.get("access-control-allow-methods")).toBeNull();
  });
});

describe("creation safeguards over HTTP", () => {
  it("returns 429 after the per-IP limit and keeps other IPs independent", async () => {
    const { baseUrl } = await start({ roomCreateLimitPerMinute: 2 });

    expect((await fetch(`${baseUrl}/api/rooms`, { method: "POST", headers: { "x-forwarded-for": "203.0.113.7" } })).status).toBe(201);
    expect((await fetch(`${baseUrl}/api/rooms`, { method: "POST", headers: { "x-forwarded-for": "203.0.113.7" } })).status).toBe(201);

    const limited = await fetch(`${baseUrl}/api/rooms`, { method: "POST", headers: { "x-forwarded-for": "203.0.113.7" } });
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: "rate-limited" });

    const otherIp = await fetch(`${baseUrl}/api/rooms`, { method: "POST", headers: { "x-forwarded-for": "203.0.113.8" } });
    expect(otherIp.status).toBe(201);
  });

  it("returns 503 when the room cap is reached", async () => {
    const { baseUrl } = await start({ maxRooms: 1 });
    expect((await fetch(`${baseUrl}/api/rooms`, { method: "POST", headers: { "x-forwarded-for": "203.0.113.1" } })).status).toBe(201);

    const full = await fetch(`${baseUrl}/api/rooms`, { method: "POST", headers: { "x-forwarded-for": "203.0.113.2" } });
    expect(full.status).toBe(503);
    expect(await full.json()).toEqual({ error: "capacity" });
  });
});
