import type { IncomingMessage, ServerResponse } from "node:http";
import { toIceServers, type ServerConfig } from "./config.js";
import type { RoomRegistry } from "./rooms.js";

export interface HttpHandlerDeps {
  config: ServerConfig;
  registry: RoomRegistry;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Length", Buffer.byteLength(payload));
  res.end(payload);
}

function clientIp(req: IncomingMessage): string {
  const forwarded = req.headers["x-forwarded-for"];
  const headerValue = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  const firstForwarded = headerValue?.split(",")[0]?.trim();
  return firstForwarded || req.socket.remoteAddress || "unknown";
}

function decodeRoomId(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

/**
 * Create the REST request handler. CORS headers are emitted only for origins
 * listed in ALLOWED_ORIGINS; requests from other origins still run without
 * CORS headers so browsers block the response.
 */
export function createHttpHandler({ config, registry }: HttpHandlerDeps) {
  const allowedOrigins = new Set(config.allowedOrigins);

  return function handleRequest(req: IncomingMessage, res: ServerResponse): void {
    const method = (req.method ?? "GET").toUpperCase();
    const url = new URL(req.url ?? "/", "http://localhost");
    const pathname = url.pathname;
    const origin = req.headers.origin;

    if (origin !== undefined && allowedOrigins.has(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
    }

    if (method === "OPTIONS") {
      if (origin !== undefined && allowedOrigins.has(origin)) {
        res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
        res.setHeader("Access-Control-Allow-Headers", "Content-Type");
        res.setHeader("Access-Control-Max-Age", "600");
      }
      res.statusCode = 204;
      res.end();
      return;
    }

    if (method === "GET" && pathname === "/health") {
      sendJson(res, 200, { status: "ok" });
      return;
    }

    if (method === "POST" && pathname === "/api/rooms") {
      req.resume();
      const result = registry.createRoom(clientIp(req));
      if (result.ok) {
        sendJson(res, 201, { roomId: result.room.id, hostToken: result.room.hostToken });
      } else if (result.reason === "rate-limited") {
        sendJson(res, 429, { error: "rate-limited" });
      } else {
        sendJson(res, 503, { error: "capacity" });
      }
      return;
    }

    if (method === "GET" && pathname.startsWith("/api/rooms/")) {
      const rawId = pathname.slice("/api/rooms/".length);
      if (rawId.length > 0 && !rawId.includes("/")) {
        const roomId = decodeRoomId(rawId);
        const info = roomId === null ? null : registry.getRoomInfo(roomId);
        if (info === null) {
          sendJson(res, 404, { error: "room-not-found" });
        } else {
          sendJson(res, 200, info);
        }
        return;
      }
    }

    if (method === "GET" && pathname === "/api/ice-servers") {
      sendJson(res, 200, { iceServers: toIceServers(config) });
      return;
    }

    sendJson(res, 404, { error: "not-found" });
  };
}
