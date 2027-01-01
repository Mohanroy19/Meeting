import type { WebSocket } from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_HEARTBEAT_INTERVAL_MS, type ServerConfig } from "../src/config.js";
import { createServer, type CreateServerDeps, type MeetingServer } from "../src/server.js";

const ALLOWED_ORIGIN = "http://localhost:5173";

const baseConfig: ServerConfig = {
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

const servers: MeetingServer[] = [];

async function start(overrides: Partial<ServerConfig> = {}, deps: CreateServerDeps = {}) {
  const server = createServer({ ...baseConfig, ...overrides }, deps);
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
  const body = (await response.json()) as { roomId: string; hostToken: string };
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

  it("POST /api/rooms creates a room with a host token and GET /api/rooms/:id reports it", async () => {
    const { baseUrl, server } = await start();
    const response = await fetch(`${baseUrl}/api/rooms`, { method: "POST" });
    expect(response.status).toBe(201);
    const body = (await response.json()) as { roomId: string; hostToken: string };
    expect(Object.keys(body).sort()).toEqual(["hostToken", "roomId"]);
    expect(body.roomId).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(body.hostToken).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(body.hostToken).not.toBe(body.roomId);
    const room = server.registry.getRoom(body.roomId);
    expect(room).toBeDefined();
    expect(room?.hostToken).toBe(body.hostToken);

    const infoResponse = await fetch(`${baseUrl}/api/rooms/${body.roomId}`);
    expect(infoResponse.status).toBe(200);
    const info = (await infoResponse.json()) as Record<string, unknown>;
    expect(info).toEqual({
      roomId: body.roomId,
      participantCount: 0,
      maxParticipants: null,
      full: false,
      locked: false,
      waitingRoomEnabled: false,
    });
    expect(info).not.toHaveProperty("hostToken");
  });

  it("issues distinct host tokens for distinct rooms", async () => {
    const { baseUrl } = await start();
    const first = (await (await fetch(`${baseUrl}/api/rooms`, { method: "POST" })).json()) as {
      roomId: string;
      hostToken: string;
    };
    const second = (await (await fetch(`${baseUrl}/api/rooms`, { method: "POST" })).json()) as {
      roomId: string;
      hostToken: string;
    };
    expect(first.roomId).not.toBe(second.roomId);
    expect(first.hostToken).not.toBe(second.hostToken);
  });

  it("admits unlimited participants by default and reports full=false", async () => {
    const { baseUrl, server } = await start();
    const roomId = await createRoom(baseUrl);
    const ws = {} as WebSocket;
    for (const name of ["Ada", "Grace", "Linus", "Margaret"]) {
      expect(server.registry.join(roomId, name, ws).ok).toBe(true);
    }

    const response = await fetch(`${baseUrl}/api/rooms/${roomId}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      roomId,
      participantCount: 4,
      maxParticipants: null,
      full: false,
      locked: false,
      waitingRoomEnabled: false,
    });
  });

  it("reports the optional cap, full=true at the cap, and lock/waiting-room settings", async () => {
    const { baseUrl, server } = await start({ maxParticipants: 2 });
    const roomId = await createRoom(baseUrl);
    const ws = {} as WebSocket;
    expect(server.registry.join(roomId, "Ada", ws).ok).toBe(true);
    expect(server.registry.join(roomId, "Grace", ws).ok).toBe(true);
    server.registry.setLocked(roomId, true);
    server.registry.setWaitingRoom(roomId, true);

    const response = await fetch(`${baseUrl}/api/rooms/${roomId}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      roomId,
      participantCount: 2,
      maxParticipants: 2,
      full: true,
      locked: true,
      waitingRoomEnabled: true,
    });
  });

  it("reports 404 for a room that was ended", async () => {
    const { baseUrl, server } = await start();
    const roomId = await createRoom(baseUrl);
    expect(server.registry.endRoom(roomId)).not.toBeNull();
    const response = await fetch(`${baseUrl}/api/rooms/${roomId}`);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "room-not-found" });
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

  it("GET /api/ice-servers advertises the public TURN fallback when enabled", async () => {
    const { baseUrl } = await start({ publicTurnFallback: true });
    const response = await fetch(`${baseUrl}/api/ice-servers`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      iceServers: Array<{ urls: string[]; username?: string }>;
    };
    expect(body.iceServers[0]).toEqual({ urls: ["stun:stun.l.google.com:19302"] });
    expect(body.iceServers[1].urls).toContain("turn:openrelay.metered.ca:443");
    expect(body.iceServers[1].username).toBe("openrelayproject");
  });

  it("GET /api/ice-servers advertises fetched Metered TURN ahead of the public fallback", async () => {
    const { baseUrl } = await start(
      {
        publicTurnFallback: true,
        meteredTurn: { apiKey: "key-123", appName: "my-meeting-app" },
      },
      {
        fetchMeteredIceServers: async () => [
          { urls: ["turn:a.relay.metered.ca:80"], username: "u1", credential: "c1" },
        ],
      },
    );
    const response = await fetch(`${baseUrl}/api/ice-servers`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      iceServers: Array<{ urls: string[]; username?: string; credential?: string }>;
    };
    expect(body.iceServers[0]).toEqual({ urls: ["stun:stun.l.google.com:19302"] });
    expect(body.iceServers[1]).toEqual({
      urls: ["turn:a.relay.metered.ca:80"],
      username: "u1",
      credential: "c1",
    });
    expect(body.iceServers[2].username).toBe("openrelayproject");
  });

  it("GET /api/ice-servers falls back to the public list when the Metered fetch fails", async () => {
    const { baseUrl } = await start(
      {
        publicTurnFallback: true,
        meteredTurn: { apiKey: "key-123", appName: "my-meeting-app" },
      },
      {
        fetchMeteredIceServers: async () => {
          throw new Error("upstream down");
        },
      },
    );
    const response = await fetch(`${baseUrl}/api/ice-servers`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      iceServers: Array<{ urls: string[]; username?: string }>;
    };
    // Public fallback (openrelay + staticauth entries) still advertised.
    expect(body.iceServers).toHaveLength(3);
    expect(body.iceServers[1].username).toBe("openrelayproject");
    expect(body.iceServers[2].urls).toContain("turn:staticauth.openrelay.metered.ca:80");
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

  it("emits CORS headers for origins matching a wildcard pattern", async () => {
    const { baseUrl } = await start({ allowedOrigins: ["https://*.vercel.app"] });
    const previewOrigin = "https://meeting-git-feature.vercel.app";

    const allowed = await fetch(`${baseUrl}/health`, { headers: { Origin: previewOrigin } });
    expect(allowed.headers.get("access-control-allow-origin")).toBe(previewOrigin);

    const apex = await fetch(`${baseUrl}/health`, { headers: { Origin: "https://vercel.app" } });
    expect(apex.headers.get("access-control-allow-origin")).toBeNull();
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
