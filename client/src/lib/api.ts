import { apiUrl } from "./config";

export type ApiErrorCode =
  | "room-not-found"
  | "rate-limited"
  | "capacity"
  | "network"
  | "server";

export const API_ERROR_MESSAGES = {
  "room-not-found": "Meeting not found",
  "rate-limited":
    "Too many meetings were started from this network. Please wait a minute and try again.",
  capacity: "The meeting server is at capacity right now. Please try again in a moment.",
  network: "Can't reach the meeting server. Check your connection and try again.",
  server: "Something went wrong talking to the meeting server. Please try again.",
} as const;

/** Error thrown by the REST helpers, carrying a stable code and optional HTTP status. */
export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly status: number | null;

  constructor(code: ApiErrorCode, message: string, status: number | null = null) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
  }
}

/** Human-friendly message for any thrown error, with a caller-provided fallback. */
export function apiErrorMessage(error: unknown, fallback: string): string {
  return error instanceof ApiError ? error.message : fallback;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

interface JsonResult {
  status: number;
  body: unknown;
}

/**
 * Retry delays for transient failures (network error, or 502/504 from the
 * hosting proxy while the signaling server is cold-starting). The window
 * must outlast a free-tier cold start, which can take ~50s; each attempt
 * itself also waits on the server/proxy, so total elapsed time is longer.
 */
export const API_RETRY_DELAYS_MS = [1000, 2000, 4000, 8000, 10000] as const;

/** Status codes that mean "upstream not reachable yet", not a real answer. */
const RETRYABLE_STATUSES = new Set([502, 504]);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJson(path: string, init?: RequestInit): Promise<JsonResult> {
  for (let attempt = 0; ; attempt += 1) {
    const delay = API_RETRY_DELAYS_MS[attempt];
    let response: Response;
    try {
      response = await fetch(apiUrl(path), {
        ...init,
        headers: { Accept: "application/json", ...(init?.headers ?? {}) },
      });
    } catch {
      if (delay !== undefined) {
        await sleep(delay);
        continue;
      }
      throw new ApiError("network", API_ERROR_MESSAGES.network);
    }
    if (delay !== undefined && RETRYABLE_STATUSES.has(response.status)) {
      await sleep(delay);
      continue;
    }

    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    return { status: response.status, body };
  }
}

export interface CreatedRoom {
  roomId: string;
  hostToken: string;
}

export interface RoomInfo {
  roomId: string;
  participantCount: number;
  /**
   * Configured admitted-participant cap, or null when the server imposes no
   * fixed cap (the default).
   */
  maxParticipants: number | null;
  full: boolean;
  locked: boolean;
  waitingRoomEnabled: boolean;
}

/** `POST /api/rooms` — create a new empty room and return its ID and host token. */
export async function createRoom(): Promise<CreatedRoom> {
  const { status, body } = await fetchJson("/api/rooms", { method: "POST" });

  if (
    status === 201 &&
    isRecord(body) &&
    typeof body.roomId === "string" &&
    body.roomId.length > 0 &&
    typeof body.hostToken === "string" &&
    body.hostToken.length > 0
  ) {
    return { roomId: body.roomId, hostToken: body.hostToken };
  }
  if (status === 429) {
    throw new ApiError("rate-limited", API_ERROR_MESSAGES["rate-limited"], status);
  }
  if (status === 503) {
    throw new ApiError("capacity", API_ERROR_MESSAGES.capacity, status);
  }
  throw new ApiError("server", API_ERROR_MESSAGES.server, status);
}

/** `GET /api/rooms/:roomId` — advisory availability check used when a room page loads. */
export async function getRoom(roomId: string): Promise<RoomInfo> {
  const { status, body } = await fetchJson(`/api/rooms/${encodeURIComponent(roomId)}`);

  if (
    status === 200 &&
    isRecord(body) &&
    typeof body.roomId === "string" &&
    typeof body.participantCount === "number" &&
    (body.maxParticipants === null || typeof body.maxParticipants === "number") &&
    typeof body.full === "boolean" &&
    typeof body.locked === "boolean" &&
    typeof body.waitingRoomEnabled === "boolean"
  ) {
    return {
      roomId: body.roomId,
      participantCount: body.participantCount,
      maxParticipants: body.maxParticipants,
      full: body.full,
      locked: body.locked,
      waitingRoomEnabled: body.waitingRoomEnabled,
    };
  }
  if (status === 404) {
    throw new ApiError("room-not-found", API_ERROR_MESSAGES["room-not-found"], status);
  }
  throw new ApiError("server", API_ERROR_MESSAGES.server, status);
}

function isIceServer(value: unknown): value is RTCIceServer {
  if (!isRecord(value)) return false;
  const { urls } = value;
  if (typeof urls === "string") return urls.length > 0;
  return Array.isArray(urls) && urls.length > 0 && urls.every((url) => typeof url === "string");
}

/** `GET /api/ice-servers` — STUN/TURN configuration for `RTCPeerConnection`. */
export async function getIceServers(): Promise<RTCIceServer[]> {
  const { status, body } = await fetchJson("/api/ice-servers", { cache: "no-store" });

  if (status === 200 && isRecord(body) && Array.isArray(body.iceServers)) {
    const servers: unknown[] = body.iceServers;
    if (servers.every(isIceServer)) return servers;
  }
  throw new ApiError("server", API_ERROR_MESSAGES.server, status);
}
