import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { WebSocket } from "ws";
import {
  MAX_CHAT_LENGTH,
  MAX_NAME_LENGTH,
  type ChatMessage,
  type MediaState,
  type Role,
} from "./protocol.js";

export const RATE_LIMIT_WINDOW_MS = 60_000;

export const DEFAULT_MEDIA_STATE: Readonly<MediaState> = Object.freeze({
  audioEnabled: true,
  videoEnabled: true,
});

export interface Participant {
  id: string;
  name: string;
  ws: WebSocket;
  role: Role;
  mediaState: MediaState;
  /** Forced mute is active until a moderator asks the participant to unmute. */
  audioLocked: boolean;
  /** Forced camera-off is active until a moderator asks the participant to turn it back on. */
  videoLocked: boolean;
  chatBlocked: boolean;
  /** Heartbeat flag: set to true on pong, flipped to false before each ping. */
  alive: boolean;
}

export interface Waiter {
  id: string;
  name: string;
  ws: WebSocket;
  alive: boolean;
}

export interface Room {
  id: string;
  /** Secret returned only to the room creator; grants host on join. */
  hostToken: string;
  /** Insertion order is admission order. */
  participants: Map<string, Participant>;
  /** In insertion (arrival) order; no fixed cap. */
  waiting: Map<string, Waiter>;
  waitingRoomEnabled: boolean;
  locked: boolean;
  chatEnabled: boolean;
  createdAt: number;
  expiresAt: number | null;
  expiryTimer: ReturnType<typeof setTimeout> | null;
  expiryGeneration: number;
}

export type JoinRejectionReason =
  | "room-not-found"
  | "room-full"
  | "room-locked"
  | "invalid-name";

export type JoinResult =
  | { ok: true; status: "admitted"; participant: Participant; room: Room }
  | { ok: true; status: "waiting"; waiter: Waiter; room: Room }
  | { ok: false; reason: JoinRejectionReason };

export type CreateRoomResult =
  | { ok: true; room: Room }
  | { ok: false; reason: "rate-limited" | "capacity" };

export interface LeaveResult {
  removed: boolean;
  roomEmpty: boolean;
  /** Set when the departing host handed off to another admitted participant. */
  promotedHostId: string | null;
}

export interface WaitingRoomToggleResult {
  room: Room;
  /** Waiters promoted to admitted participants, in arrival order. */
  admitted: Participant[];
  /** Waiters who could not be admitted because the optional cap is full. */
  overflow: Waiter[];
}

export type AdmitResult =
  | { ok: true; participant: Participant; room: Room }
  | { ok: false; reason: "waiting-not-found" | "room-full" };

export type RejectResult =
  | { ok: true; waiter: Waiter; room: Room }
  | { ok: false; reason: "waiting-not-found" };

export interface EndRoomResult {
  room: Room;
  participants: Participant[];
  waiters: Waiter[];
}

export interface RoomInfo {
  roomId: string;
  participantCount: number;
  maxParticipants: number | null;
  full: boolean;
  locked: boolean;
  waitingRoomEnabled: boolean;
}

export type ExpiryListener = (roomId: string, waiters: Waiter[]) => void;

export interface RoomRegistryOptions {
  /** How long an empty room stays joinable. */
  graceMs: number;
  maxRooms: number;
  createLimitPerMinute: number;
  /** Optional admitted-participant cap; null or undefined = no fixed cap. */
  maxParticipants?: number | null;
  /** Injectable clock; defaults to Date.now (affected by fake timers). */
  now?: () => number;
  generateRoomId?: () => string;
  generateHostToken?: () => string;
  generateParticipantId?: () => string;
  generateChatMessageId?: () => string;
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

/** Chat text is stored trimmed and measured in Unicode code points. */
export function normalizeChatText(raw: string): string {
  return raw.trim();
}

export function isValidChatText(trimmedText: string): boolean {
  const length = countCharacters(trimmedText);
  return length >= 1 && length <= MAX_CHAT_LENGTH;
}

function defaultRoomId(): string {
  return randomBytes(16).toString("base64url"); // 22 chars, 128 bits of entropy
}

function defaultHostToken(): string {
  return randomBytes(16).toString("base64url"); // 128 bits of entropy
}

function defaultParticipantId(): string {
  return randomBytes(16).toString("base64url");
}

function defaultChatMessageId(): string {
  return randomUUID();
}

function tokensMatch(expected: string, provided: string | undefined): boolean {
  if (provided === undefined) return false;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(provided, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function hasHost(room: Room): boolean {
  for (const participant of room.participants.values()) {
    if (participant.role === "host") return true;
  }
  return false;
}

function firstParticipant(room: Room): Participant | null {
  for (const participant of room.participants.values()) return participant;
  return null;
}

/**
 * In-memory authority for ephemeral moderated meeting rooms.
 *
 * Lifecycle: a room exists from creation until `graceMs` after it last had an
 * admitted participant. Only admitted participants keep a room alive; waiting
 * visitors do not. The optional operator cap limits admitted participants only.
 * Timers are generation-guarded so a stale timer can never delete a room that
 * was re-occupied or re-scheduled in the meantime.
 */
export class RoomRegistry {
  private readonly rooms = new Map<string, Room>();
  private readonly rateLimits = new Map<string, RateLimitEntry>();
  private readonly graceMs: number;
  private readonly maxRooms: number;
  private readonly createLimitPerMinute: number;
  private readonly maxParticipants: number | null;
  private readonly now: () => number;
  private readonly generateRoomId: () => string;
  private readonly generateHostToken: () => string;
  private readonly generateParticipantId: () => string;
  private readonly generateChatMessageId: () => string;
  private expiryListener: ExpiryListener | null = null;

  constructor(options: RoomRegistryOptions) {
    this.graceMs = options.graceMs;
    this.maxRooms = options.maxRooms;
    this.createLimitPerMinute = options.createLimitPerMinute;
    this.maxParticipants = options.maxParticipants ?? null;
    this.now = options.now ?? (() => Date.now());
    this.generateRoomId = options.generateRoomId ?? defaultRoomId;
    this.generateHostToken = options.generateHostToken ?? defaultHostToken;
    this.generateParticipantId = options.generateParticipantId ?? defaultParticipantId;
    this.generateChatMessageId = options.generateChatMessageId ?? defaultChatMessageId;
  }

  get roomCount(): number {
    return this.rooms.size;
  }

  /** Called when a room expires while waiters are still queued (for cleanup). */
  setExpiryListener(listener: ExpiryListener | null): void {
    this.expiryListener = listener;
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
      hostToken: this.generateHostToken(),
      participants: new Map(),
      waiting: new Map(),
      waitingRoomEnabled: false,
      locked: false,
      chatEnabled: true,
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
    const count = room.participants.size;
    return {
      roomId: room.id,
      participantCount: count,
      maxParticipants: this.maxParticipants,
      full: this.maxParticipants !== null && count >= this.maxParticipants,
      locked: room.locked,
      waitingRoomEnabled: room.waitingRoomEnabled,
    };
  }

  /**
   * Join a room. A valid host token bypasses lock and waiting room, but every
   * join (including host-token holders) is subject to the optional capacity cap.
   * Without a valid token, a locked room rejects and an enabled waiting room
   * parks the visitor in the waiting list.
   */
  join(
    roomId: string,
    rawName: string,
    ws: WebSocket,
    hostToken?: string,
  ): JoinResult {
    const room = this.rooms.get(roomId);
    if (!room) return { ok: false, reason: "room-not-found" };

    const name = normalizeDisplayName(rawName);
    if (!isValidDisplayName(name)) return { ok: false, reason: "invalid-name" };
    if (!this.hasCapacity(room)) return { ok: false, reason: "room-full" };

    const isHostToken = tokensMatch(room.hostToken, hostToken);
    if (!isHostToken) {
      if (room.locked) return { ok: false, reason: "room-locked" };
      if (room.waitingRoomEnabled) {
        const waiter: Waiter = {
          id: this.uniqueConnectionId(),
          name,
          ws,
          alive: true,
        };
        room.waiting.set(waiter.id, waiter);
        return { ok: true, status: "waiting", waiter, room };
      }
    }

    const participant = this.insertParticipant(room, {
      id: this.uniqueConnectionId(),
      name,
      ws,
      role: isHostToken ? "host" : "participant",
      alive: true,
    });
    return { ok: true, status: "admitted", participant, room };
  }

  /**
   * Remove an admitted participant. Idempotent. When the last admitted
   * participant leaves, the room enters its grace period (waiters remain but do
   * not keep it alive). A departing host hands off to the earliest co-host,
   * otherwise the earliest remaining participant.
   */
  leave(roomId: string, participantId: string): LeaveResult {
    const room = this.rooms.get(roomId);
    if (!room) return { removed: false, roomEmpty: false, promotedHostId: null };
    const participant = room.participants.get(participantId);
    if (!participant) return { removed: false, roomEmpty: false, promotedHostId: null };

    room.participants.delete(participantId);
    let promotedHostId: string | null = null;
    if (room.participants.size === 0) {
      this.scheduleExpiry(room);
    } else if (participant.role === "host" && !hasHost(room)) {
      let successor: Participant | null = null;
      for (const candidate of room.participants.values()) {
        if (candidate.role === "co-host") {
          successor = candidate;
          break;
        }
      }
      if (successor === null) successor = firstParticipant(room);
      if (successor !== null) {
        successor.role = "host";
        promotedHostId = successor.id;
      }
    }
    return { removed: true, roomEmpty: room.participants.size === 0, promotedHostId };
  }

  /** Remove a waiting visitor (leave, reject, overflow, or disconnect). */
  removeWaiter(roomId: string, waitingId: string): boolean {
    const room = this.rooms.get(roomId);
    if (!room) return false;
    return room.waiting.delete(waitingId);
  }

  getParticipant(roomId: string, participantId: string): Participant | null {
    return this.rooms.get(roomId)?.participants.get(participantId) ?? null;
  }

  getWaiter(roomId: string, waitingId: string): Waiter | null {
    return this.rooms.get(roomId)?.waiting.get(waitingId) ?? null;
  }

  /**
   * Apply a participant's requested media state. A locked device can never be
   * re-enabled by the participant; the stored state stays false.
   */
  updateMediaState(
    roomId: string,
    participantId: string,
    state: MediaState,
  ): Participant | null {
    const participant = this.getParticipant(roomId, participantId);
    if (!participant) return null;
    participant.mediaState = {
      audioEnabled:
        participant.audioLocked ? false : Boolean(state.audioEnabled),
      videoEnabled:
        participant.videoLocked ? false : Boolean(state.videoEnabled),
    };
    return participant;
  }

  /** Force-mute and lock a participant's microphone. */
  forceMute(roomId: string, participantId: string): Participant | null {
    const participant = this.getParticipant(roomId, participantId);
    if (!participant) return null;
    participant.audioLocked = true;
    participant.mediaState = { ...participant.mediaState, audioEnabled: false };
    return participant;
  }

  /** Clear a forced-mute lock; never enables the microphone on the target's behalf. */
  askUnmute(roomId: string, participantId: string): Participant | null {
    const participant = this.getParticipant(roomId, participantId);
    if (!participant) return null;
    participant.audioLocked = false;
    return participant;
  }

  /**
   * Force a participant's camera off without locking it: only the participant
   * themselves may turn their camera back on, via their own toggle (or by
   * accepting an ask-camera-on prompt), at any time.
   */
  forceCameraOff(roomId: string, participantId: string): Participant | null {
    const participant = this.getParticipant(roomId, participantId);
    if (!participant) return null;
    participant.videoLocked = false;
    participant.mediaState = { ...participant.mediaState, videoEnabled: false };
    return participant;
  }

  /** Clear a forced camera-off lock; never enables the camera on the target's behalf. */
  askCameraOn(roomId: string, participantId: string): Participant | null {
    const participant = this.getParticipant(roomId, participantId);
    if (!participant) return null;
    participant.videoLocked = false;
    return participant;
  }

  /**
   * Mute and lock every admitted participant except `exceptId` (the host),
   * including co-hosts. Returns all targets so the caller can notify each.
   */
  muteAll(roomId: string, exceptId: string): Participant[] {
    const room = this.rooms.get(roomId);
    if (!room) return [];
    const affected: Participant[] = [];
    for (const participant of room.participants.values()) {
      if (participant.id === exceptId) continue;
      participant.audioLocked = true;
      participant.mediaState = { ...participant.mediaState, audioEnabled: false };
      affected.push(participant);
    }
    return affected;
  }

  setCohost(roomId: string, participantId: string, enabled: boolean): Participant | null {
    const participant = this.getParticipant(roomId, participantId);
    if (!participant || participant.role === "host") return null;
    participant.role = enabled ? "co-host" : "participant";
    return participant;
  }

  setChatBlocked(roomId: string, participantId: string, blocked: boolean): Participant | null {
    const participant = this.getParticipant(roomId, participantId);
    if (!participant) return null;
    participant.chatBlocked = Boolean(blocked);
    return participant;
  }

  setLocked(roomId: string, locked: boolean): Room | null {
    const room = this.rooms.get(roomId);
    if (!room) return null;
    room.locked = Boolean(locked);
    return room;
  }

  setChatEnabled(roomId: string, enabled: boolean): Room | null {
    const room = this.rooms.get(roomId);
    if (!room) return null;
    room.chatEnabled = Boolean(enabled);
    return room;
  }

  /**
   * Toggle the waiting room. Enabling only changes the setting. Disabling
   * auto-admits every waiting visitor in arrival order regardless of lock
   * state; when the optional cap fills, the remaining waiters are removed from
   * the waiting list and returned as `overflow`.
   */
  setWaitingRoom(roomId: string, enabled: boolean): WaitingRoomToggleResult | null {
    const room = this.rooms.get(roomId);
    if (!room) return null;
    room.waitingRoomEnabled = Boolean(enabled);
    const admitted: Participant[] = [];
    const overflow: Waiter[] = [];
    if (!room.waitingRoomEnabled) {
      for (const waiter of [...room.waiting.values()]) {
        room.waiting.delete(waiter.id);
        if (!this.hasCapacity(room)) {
          overflow.push(waiter);
          continue;
        }
        admitted.push(
          this.insertParticipant(room, {
            id: waiter.id,
            name: waiter.name,
            ws: waiter.ws,
            role: "participant",
            alive: waiter.alive,
          }),
        );
      }
    }
    return { room, admitted, overflow };
  }

  /** Admit a waiting visitor. A full optional cap leaves the waiter queued. */
  admitWaiter(roomId: string, waitingId: string): AdmitResult {
    const room = this.rooms.get(roomId);
    const waiter = room?.waiting.get(waitingId);
    if (!room || !waiter) return { ok: false, reason: "waiting-not-found" };
    if (!this.hasCapacity(room)) return { ok: false, reason: "room-full" };
    room.waiting.delete(waitingId);
    const participant = this.insertParticipant(room, {
      id: waiter.id,
      name: waiter.name,
      ws: waiter.ws,
      role: "participant",
      alive: waiter.alive,
    });
    return { ok: true, participant, room };
  }

  /** Reject a waiting visitor: remove them from the queue and hand them back. */
  rejectWaiter(roomId: string, waitingId: string): RejectResult {
    const room = this.rooms.get(roomId);
    const waiter = room?.waiting.get(waitingId);
    if (!room || !waiter) return { ok: false, reason: "waiting-not-found" };
    room.waiting.delete(waitingId);
    return { ok: true, waiter, room };
  }

  /** End the meeting immediately: delete the room and return everyone in it. */
  endRoom(roomId: string): EndRoomResult | null {
    const room = this.rooms.get(roomId);
    if (!room) return null;
    this.cancelExpiry(room);
    this.rooms.delete(roomId);
    const result: EndRoomResult = {
      room,
      participants: [...room.participants.values()],
      waiters: [...room.waiting.values()],
    };
    room.participants.clear();
    room.waiting.clear();
    return result;
  }

  /** Build a server-authored chat message (no persistence). */
  createChatMessage(from: Participant, text: string): ChatMessage {
    return {
      id: this.generateChatMessageId(),
      from: from.id,
      name: from.name,
      text,
      sentAt: this.now(),
    };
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

  private hasCapacity(room: Room): boolean {
    return this.maxParticipants === null || room.participants.size < this.maxParticipants;
  }

  /**
   * Insert an admitted participant, maintaining the single-host invariant:
   * a host-token admission demotes any current host to co-host; any other
   * admission into a hostless room promotes the earliest-admitted participant
   * (which is the newcomer when the room was empty).
   */
  private insertParticipant(
    room: Room,
    init: {
      id: string;
      name: string;
      ws: WebSocket;
      role: Role;
      alive: boolean;
    },
  ): Participant {
    const participant: Participant = {
      id: init.id,
      name: init.name,
      ws: init.ws,
      role: init.role,
      mediaState: { ...DEFAULT_MEDIA_STATE },
      audioLocked: false,
      videoLocked: false,
      chatBlocked: false,
      alive: init.alive,
    };
    room.participants.set(participant.id, participant);
    this.cancelExpiry(room);

    if (participant.role === "host") {
      for (const other of room.participants.values()) {
        if (other.id !== participant.id && other.role === "host") {
          other.role = "co-host";
        }
      }
    } else if (!hasHost(room)) {
      const earliest = firstParticipant(room);
      if (earliest !== null) earliest.role = "host";
    }
    return participant;
  }

  private uniqueRoomId(): string {
    let id = this.generateRoomId();
    while (this.rooms.has(id)) id = this.generateRoomId();
    return id;
  }

  private uniqueConnectionId(): string {
    const taken = new Set<string>();
    for (const room of this.rooms.values()) {
      for (const id of room.participants.keys()) taken.add(id);
      for (const id of room.waiting.keys()) taken.add(id);
    }
    let id = this.generateParticipantId();
    while (taken.has(id)) id = this.generateParticipantId();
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
      // delete a room that still has an admitted participant.
      if (room.expiryGeneration !== generation) return;
      if (room.participants.size > 0) return;
      room.expiryTimer = null;
      room.expiresAt = null;
      this.rooms.delete(room.id);
      const waiters = [...room.waiting.values()];
      room.waiting.clear();
      if (waiters.length > 0 && this.expiryListener) {
        this.expiryListener(room.id, waiters);
      }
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
