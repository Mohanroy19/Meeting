import { randomBytes } from "node:crypto";
import type { WebSocket } from "ws";
import { MAX_NAME_LENGTH, type MediaState } from "./protocol.js";

export const MAX_PARTICIPANTS = 2;
export const RATE_LIMIT_WINDOW_MS = 60_000;

export const DEFAULT_MEDIA_STATE: Readonly<MediaState> = Object.freeze({
  audioEnabled: true,
  videoEnabled: true,
});

export interface Participant {
  id: string;
  name: string;
  ws: WebSocket;
  mediaState: MediaState;
  /** Heartbeat flag: set to true on pong, flipped to false before each ping. */
  alive: boolean;
}

export interface Room {
  id: string;
  participants: Map<string, Participant>;
  createdAt: number;
  expiresAt: number | null;
  expiryTimer: ReturnType<typeof setTimeout> | null;
  expiryGeneration: number;
}

export type JoinRejectionReason = "room-not-found" | "room-full" | "invalid-name";

export type JoinResult =
  | { ok: true; participant: Participant; peer: Participant | null }
  | { ok: false; reason: JoinRejectionReason };

export type CreateRoomResult =
  | { ok: true; room: Room }
  | { ok: false; reason: "rate-limited" | "capacity" };

export interface LeaveResult {
  removed: boolean;
  roomEmpty: boolean;
}

export interface RoomInfo {
  roomId: string;
  participantCount: number;
  full: boolean;
}

export interface RoomRegistryOptions {
  /** How long an empty room stays joinable. */
  graceMs: number;
  maxRooms: number;
  createLimitPerMinute: number;
  /** Injectable clock; defaults to Date.now (affected by fake timers). */
  now?: () => number;
  generateRoomId?: () => string;
  generateParticipantId?: () => string;
}

interface RateLimitEntry {
  windowStart: number;
  count: number;
}

export function countCharacters(value: string): number {
  return Array.from(value).length;
}

/** Display names are stored trimmed and measured in Unicode code points. */
export function normalizeDisplayName(raw: string): string {
  return raw.trim();
}

export function isValidDisplayName(trimmedName: string): boolean {
  const length = countCharacters(trimmedName);
  return length >= 1 && length <= MAX_NAME_LENGTH;
}

function defaultRoomId(): string {
  return randomBytes(16).toString("base64url"); // 22 chars, 128 bits of entropy
}

function defaultParticipantId(): string {
  return randomBytes(16).toString("base64url");
}

/**
 * In-memory authority for ephemeral two-seat meeting rooms.
 *
 * Lifecycle: a room exists from creation until `graceMs` after it last had a
 * connected participant. A room with at least one connected participant never
 * expires. Timers are generation-guarded so a stale timer can never delete a
 * room that was re-occupied or re-scheduled in the meantime.
 */
export class RoomRegistry {
  private readonly rooms = new Map<string, Room>();
  private readonly rateLimits = new Map<string, RateLimitEntry>();
  private readonly graceMs: number;
  private readonly maxRooms: number;
  private readonly createLimitPerMinute: number;
  private readonly now: () => number;
  private readonly generateRoomId: () => string;
  private readonly generateParticipantId: () => string;

  constructor(options: RoomRegistryOptions) {
    this.graceMs = options.graceMs;
    this.maxRooms = options.maxRooms;
    this.createLimitPerMinute = options.createLimitPerMinute;
    this.now = options.now ?? (() => Date.now());
    this.generateRoomId = options.generateRoomId ?? defaultRoomId;
    this.generateParticipantId = options.generateParticipantId ?? defaultParticipantId;
  }

  get roomCount(): number {
    return this.rooms.size;
  }

  /** Create an empty room, enforcing the per-IP creation rate limit and room cap. */
  createRoom(clientIp: string): CreateRoomResult {
    const now = this.now();
    if (!this.allowCreate(clientIp, now)) {
      return { ok: false, reason: "rate-limited" };
    }
    if (this.rooms.size >= this.maxRooms) {
      return { ok: false, reason: "capacity" };
    }

    const id = this.uniqueRoomId();
    const room: Room = {
      id,
      participants: new Map(),
      createdAt: now,
      expiresAt: null,
      expiryTimer: null,
      expiryGeneration: 0,
    };
    this.rooms.set(id, room);
    this.scheduleExpiry(room);
    return { ok: true, room };
  }

  getRoom(roomId: string): Room | undefined {
    return this.rooms.get(roomId);
  }

  getRoomInfo(roomId: string): RoomInfo | null {
    const room = this.rooms.get(roomId);
    if (!room) return null;
    return {
      roomId: room.id,
      participantCount: room.participants.size,
      full: room.participants.size >= MAX_PARTICIPANTS,
    };
  }

  /**
   * Admit a named participant if the room exists and has a free seat.
   * `peer` is the participant who was already in the room, if any.
   */
  join(roomId: string, rawName: string, ws: WebSocket): JoinResult {
    const room = this.rooms.get(roomId);
    if (!room) return { ok: false, reason: "room-not-found" };

    const name = normalizeDisplayName(rawName);
    if (!isValidDisplayName(name)) return { ok: false, reason: "invalid-name" };
    if (room.participants.size >= MAX_PARTICIPANTS) return { ok: false, reason: "room-full" };

    const existing = room.participants.values().next().value as Participant | undefined;
    const participant: Participant = {
      id: this.uniqueParticipantId(),
      name,
      ws,
      mediaState: { ...DEFAULT_MEDIA_STATE },
      alive: true,
    };
    room.participants.set(participant.id, participant);
    this.cancelExpiry(room);
    return { ok: true, participant, peer: existing ?? null };
  }

  /**
   * Remove a participant. Idempotent: removing an unknown participant or room
   * reports `removed: false` and leaves expiry state untouched. When the last
   * participant leaves, the room enters its grace period.
   */
  leave(roomId: string, participantId: string): LeaveResult {
    const room = this.rooms.get(roomId);
    if (!room) return { removed: false, roomEmpty: false };
    const participant = room.participants.get(participantId);
    if (!participant) return { removed: false, roomEmpty: false };
    room.participants.delete(participantId);
    const roomEmpty = room.participants.size === 0;
    if (roomEmpty) this.scheduleExpiry(room);
    return { removed: true, roomEmpty };
  }

  /** The other participant in the same room, or null when alone / not in the room. */
  getPeer(roomId: string, participantId: string): Participant | null {
    const room = this.rooms.get(roomId);
    if (!room) return null;
    for (const participant of room.participants.values()) {
      if (participant.id !== participantId) return participant;
    }
    return null;
  }

  updateMediaState(roomId: string, participantId: string, state: MediaState): Participant | null {
    const room = this.rooms.get(roomId);
    const participant = room?.participants.get(participantId);
    if (!participant) return null;
    participant.mediaState = { audioEnabled: state.audioEnabled, videoEnabled: state.videoEnabled };
    return participant;
  }

  /** Clear all rooms and timers (used by tests and graceful shutdown). */
  dispose(): void {
    for (const room of this.rooms.values()) {
      if (room.expiryTimer !== null) clearTimeout(room.expiryTimer);
      room.expiryTimer = null;
      room.expiryGeneration += 1;
    }
    this.rooms.clear();
    this.rateLimits.clear();
  }

  private uniqueRoomId(): string {
    let id = this.generateRoomId();
    while (this.rooms.has(id)) id = this.generateRoomId();
    return id;
  }

  private uniqueParticipantId(): string {
    const roomIds = new Set<string>();
    for (const room of this.rooms.values()) {
      for (const id of room.participants.keys()) roomIds.add(id);
    }
    let id = this.generateParticipantId();
    while (roomIds.has(id)) id = this.generateParticipantId();
    return id;
  }

  private allowCreate(clientIp: string, now: number): boolean {
    this.pruneRateLimits(now);
    const entry = this.rateLimits.get(clientIp);
    if (!entry || now - entry.windowStart >= RATE_LIMIT_WINDOW_MS) {
      this.rateLimits.set(clientIp, { windowStart: now, count: 1 });
      return true;
    }
    if (entry.count >= this.createLimitPerMinute) return false;
    entry.count += 1;
    return true;
  }

  private pruneRateLimits(now: number): void {
    if (this.rateLimits.size < 1000) return;
    for (const [ip, entry] of this.rateLimits) {
      if (now - entry.windowStart >= RATE_LIMIT_WINDOW_MS) this.rateLimits.delete(ip);
    }
  }

  private scheduleExpiry(room: Room): void {
    if (room.expiryTimer !== null) clearTimeout(room.expiryTimer);
    const generation = ++room.expiryGeneration;
    const delay = this.graceMs;
    room.expiresAt = this.now() + delay;
    const timer = setTimeout(() => {
      // Ignore stale callbacks (timer replaced or room re-occupied) and never
      // delete an occupied room.
      if (room.expiryGeneration !== generation) return;
      if (room.participants.size > 0) return;
      room.expiryTimer = null;
      room.expiresAt = null;
      this.rooms.delete(room.id);
    }, delay);
    if (typeof (timer as { unref?: () => void }).unref === "function") {
      (timer as { unref: () => void }).unref();
    }
    room.expiryTimer = timer;
  }

  private cancelExpiry(room: Room): void {
    if (room.expiryTimer !== null) {
      clearTimeout(room.expiryTimer);
      room.expiryTimer = null;
    }
    room.expiryGeneration += 1;
    room.expiresAt = null;
  }
}
