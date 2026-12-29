import type { WebSocket } from "ws";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_MEDIA_STATE,
  RoomRegistry,
  isValidDisplayName,
  normalizeDisplayName,
  type RoomRegistryOptions,
} from "../src/rooms.js";

const GRACE_MS = 600_000; // 10 minutes

function fakeSocket(): WebSocket {
  return {} as WebSocket;
}

const registries: RoomRegistry[] = [];

function makeRegistry(overrides: Partial<RoomRegistryOptions> = {}): RoomRegistry {
  const registry = new RoomRegistry({
    graceMs: GRACE_MS,
    maxRooms: 1000,
    createLimitPerMinute: 1000,
    ...overrides,
  });
  registries.push(registry);
  return registry;
}

function mustCreate(registry: RoomRegistry, ip = "198.51.100.10") {
  const result = registry.createRoom(ip);
  if (!result.ok) throw new Error(`Expected room creation to succeed, got ${result.reason}`);
  return result.room;
}

function mustJoin(registry: RoomRegistry, roomId: string, name = "Ada", socket = fakeSocket()) {
  const result = registry.join(roomId, name, socket);
  if (!result.ok) throw new Error(`Expected join to succeed, got ${result.reason}`);
  return result;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T12:00:00.000Z"));
});

afterEach(() => {
  for (const registry of registries.splice(0)) registry.dispose();
  vi.useRealTimers();
});

describe("RoomRegistry: creation and identity", () => {
  it("creates rooms with distinct 22-character URL-safe random IDs", () => {
    const registry = makeRegistry();
    const ids = new Set<string>();
    for (let i = 0; i < 50; i += 1) {
      const room = mustCreate(registry);
      expect(room.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
      ids.add(room.id);
    }
    expect(ids.size).toBe(50);
    expect(registry.roomCount).toBe(50);
  });

  it("retries on the (theoretical) ID collision", () => {
    const ids = ["duplicate-id-000000001", "duplicate-id-000000002"];
    let call = 0;
    const registry = makeRegistry({ generateRoomId: () => ids[Math.min(call++, ids.length - 1)] });
    const first = mustCreate(registry);
    const second = mustCreate(registry);
    expect(first.id).toBe("duplicate-id-000000001");
    expect(second.id).toBe("duplicate-id-000000002");
  });

  it("reports room info for empty rooms and null for unknown rooms", () => {
    const registry = makeRegistry();
    const room = mustCreate(registry);
    expect(registry.getRoomInfo(room.id)).toEqual({
      roomId: room.id,
      participantCount: 0,
      full: false,
    });
    expect(registry.getRoomInfo("does-not-exist")).toBeNull();
    expect(registry.getRoom(room.id)).toBe(room);
  });
});

describe("RoomRegistry: lifecycle and grace period", () => {
  it("removes a room nobody joined after the grace period", () => {
    const registry = makeRegistry();
    const room = mustCreate(registry);

    vi.advanceTimersByTime(GRACE_MS - 1);
    expect(registry.getRoom(room.id)).toBeDefined();

    vi.advanceTimersByTime(1);
    expect(registry.getRoom(room.id)).toBeUndefined();
    expect(registry.getRoomInfo(room.id)).toBeNull();
    expect(registry.roomCount).toBe(0);
  });

  it("never expires an occupied room and starts the grace period when the last participant leaves", () => {
    const registry = makeRegistry();
    const room = mustCreate(registry);
    const { participant } = mustJoin(registry, room.id, "Ada");

    vi.advanceTimersByTime(GRACE_MS * 5);
    expect(registry.getRoom(room.id)).toBeDefined();

    const left = registry.leave(room.id, participant.id);
    expect(left).toEqual({ removed: true, roomEmpty: true });

    vi.advanceTimersByTime(GRACE_MS - 1);
    expect(registry.getRoom(room.id)).toBeDefined();

    vi.advanceTimersByTime(1);
    expect(registry.getRoom(room.id)).toBeUndefined();
  });

  it("keeps a room alive indefinitely while one of two participants stays connected", () => {
    const registry = makeRegistry();
    const room = mustCreate(registry);
    const first = mustJoin(registry, room.id, "Ada").participant;
    const second = mustJoin(registry, room.id, "Grace").participant;

    expect(registry.leave(room.id, first.id)).toEqual({ removed: true, roomEmpty: false });
    vi.advanceTimersByTime(GRACE_MS * 10);
    expect(registry.getRoom(room.id)).toBeDefined();
    expect(registry.getRoomInfo(room.id)).toEqual({
      roomId: room.id,
      participantCount: 1,
      full: false,
    });

    // The freed seat can be taken, and the newcomer sees the remaining participant as peer.
    const third = mustJoin(registry, room.id, "Linus").participant;
    expect(registry.getPeer(room.id, third.id)?.id).toBe(second.id);
    expect(registry.getRoomInfo(room.id)?.full).toBe(true);
  });

  it("cancels a pending expiry when a participant joins during the grace period", () => {
    const registry = makeRegistry();
    const room = mustCreate(registry);
    const first = mustJoin(registry, room.id, "Ada").participant;
    registry.leave(room.id, first.id); // grace timer scheduled for t0 + 10min

    vi.advanceTimersByTime(GRACE_MS / 2);
    mustJoin(registry, room.id, "Grace");

    // Passing the original expiry time must not delete the re-occupied room.
    vi.advanceTimersByTime(GRACE_MS / 2 + 1);
    expect(registry.getRoom(room.id)).toBeDefined();

    vi.advanceTimersByTime(GRACE_MS * 3);
    expect(registry.getRoom(room.id)).toBeDefined();
  });

  it("cancels a pending expiry when a never-joined room is entered late", () => {
    const registry = makeRegistry();
    const room = mustCreate(registry);

    vi.advanceTimersByTime(GRACE_MS - 100);
    mustJoin(registry, room.id, "Ada");
    vi.advanceTimersByTime(GRACE_MS * 2);
    expect(registry.getRoom(room.id)).toBeDefined();
  });

  it("schedules a fresh grace period each time a room is emptied again", () => {
    const registry = makeRegistry();
    const room = mustCreate(registry);
    const first = mustJoin(registry, room.id, "Ada").participant;
    vi.advanceTimersByTime(50_000);
    registry.leave(room.id, first.id); // expiry at (t0 + 50s) + 10min

    // Past the original creation + 10min mark, but still inside the fresh grace period.
    vi.advanceTimersByTime(GRACE_MS - 1);
    expect(registry.getRoom(room.id)).toBeDefined();
    vi.advanceTimersByTime(1);
    expect(registry.getRoom(room.id)).toBeUndefined();
  });

  it("makes leave idempotent and ignores unknown rooms or participants", () => {
    const registry = makeRegistry();
    const room = mustCreate(registry);
    const { participant } = mustJoin(registry, room.id, "Ada");

    expect(registry.leave(room.id, participant.id)).toEqual({ removed: true, roomEmpty: true });
    expect(registry.leave(room.id, participant.id)).toEqual({ removed: false, roomEmpty: false });
    expect(registry.leave("unknown-room", "nobody")).toEqual({ removed: false, roomEmpty: false });

    // The second leave must not have rescheduled anything unexpectedly.
    vi.advanceTimersByTime(GRACE_MS);
    expect(registry.getRoom(room.id)).toBeUndefined();
  });

  it("clears rooms and timers on dispose", () => {
    const registry = makeRegistry();
    const room = mustCreate(registry);
    registry.dispose();
    expect(registry.getRoom(room.id)).toBeUndefined();
    expect(registry.roomCount).toBe(0);
    expect(() => vi.advanceTimersByTime(GRACE_MS * 2)).not.toThrow();
  });
});

describe("RoomRegistry: admission, capacity, and names", () => {
  it("rejects joins for unknown rooms", () => {
    const registry = makeRegistry();
    expect(registry.join("missing-room", "Ada", fakeSocket())).toEqual({
      ok: false,
      reason: "room-not-found",
    });
  });

  it("admits two participants and rejects a third with room-full", () => {
    const registry = makeRegistry();
    const room = mustCreate(registry);

    const first = mustJoin(registry, room.id, "Ada");
    expect(first.peer).toBeNull();
    expect(first.participant.name).toBe("Ada");
    expect(first.participant.mediaState).toEqual({ audioEnabled: true, videoEnabled: true });
    expect(first.participant.id).toMatch(/^[A-Za-z0-9_-]{22}$/);

    const second = mustJoin(registry, room.id, "Grace");
    expect(second.peer?.id).toBe(first.participant.id);
    expect(second.peer?.name).toBe("Ada");

    expect(registry.join(room.id, "Linus", fakeSocket())).toEqual({
      ok: false,
      reason: "room-full",
    });
    expect(registry.getRoomInfo(room.id)).toEqual({
      roomId: room.id,
      participantCount: 2,
      full: true,
    });

    // A rejected third join must not alter the existing pair.
    expect(registry.getPeer(room.id, first.participant.id)?.id).toBe(second.participant.id);
    expect(registry.getPeer(room.id, second.participant.id)?.id).toBe(first.participant.id);
  });

  it("assigns distinct participant identities", () => {
    const registry = makeRegistry();
    const room = mustCreate(registry);
    const first = mustJoin(registry, room.id, "Ada").participant;
    const second = mustJoin(registry, room.id, "Ada").participant;
    expect(first.id).not.toBe(second.id);
  });

  it("trims valid names and rejects blank or over-long names with invalid-name", () => {
    const registry = makeRegistry();
    const room = mustCreate(registry);

    const trimmed = mustJoin(registry, room.id, "   Ada Lovelace   ");
    expect(trimmed.participant.name).toBe("Ada Lovelace");

    const secondRoom = mustCreate(registry);
    expect(registry.join(secondRoom.id, "   ", fakeSocket())).toEqual({
      ok: false,
      reason: "invalid-name",
    });
    expect(registry.join(secondRoom.id, "", fakeSocket())).toEqual({
      ok: false,
      reason: "invalid-name",
    });
    expect(registry.join(secondRoom.id, "x".repeat(41), fakeSocket())).toEqual({
      ok: false,
      reason: "invalid-name",
    });
    // Rejections must not consume a seat.
    expect(registry.getRoomInfo(secondRoom.id)?.participantCount).toBe(0);

    const forty = "x".repeat(40);
    expect(registry.join(secondRoom.id, `  ${forty}  `, fakeSocket()).ok).toBe(true);
  });

  it("counts name length in Unicode code points", () => {
    const registry = makeRegistry();
    const room = mustCreate(registry);
    const fortyEmoji = "😀".repeat(40);
    expect(mustJoin(registry, room.id, fortyEmoji).participant.name).toBe(fortyEmoji);

    const other = mustCreate(registry);
    expect(registry.join(other.id, "😀".repeat(41), fakeSocket())).toEqual({
      ok: false,
      reason: "invalid-name",
    });
    expect(isValidDisplayName("😀".repeat(40))).toBe(true);
    expect(isValidDisplayName("😀".repeat(41))).toBe(false);
    expect(normalizeDisplayName("  Ada  ")).toBe("Ada");
  });

  it("checks room existence before name validity", () => {
    const registry = makeRegistry();
    expect(registry.join("missing-room", "   ", fakeSocket())).toEqual({
      ok: false,
      reason: "room-not-found",
    });
  });

  it("stores and returns updated media state", () => {
    const registry = makeRegistry();
    const room = mustCreate(registry);
    const first = mustJoin(registry, room.id, "Ada").participant;
    const second = mustJoin(registry, room.id, "Grace").participant;

    const updated = registry.updateMediaState(room.id, first.id, {
      audioEnabled: false,
      videoEnabled: false,
    });
    expect(updated?.mediaState).toEqual({ audioEnabled: false, videoEnabled: false });
    expect(registry.getPeer(room.id, second.id)?.mediaState).toEqual({
      audioEnabled: false,
      videoEnabled: false,
    });
    expect(registry.getPeer(room.id, second.id)?.id).toBe(first.id);
    expect(registry.updateMediaState("missing", first.id, DEFAULT_MEDIA_STATE)).toBeNull();
  });
});

describe("RoomRegistry: creation safeguards", () => {
  it("enforces the per-IP fixed-window creation limit and resets after one minute", () => {
    const registry = makeRegistry({ createLimitPerMinute: 2 });
    expect(registry.createRoom("203.0.113.5").ok).toBe(true);
    expect(registry.createRoom("203.0.113.5").ok).toBe(true);
    expect(registry.createRoom("203.0.113.5")).toEqual({ ok: false, reason: "rate-limited" });

    // A different address has its own budget.
    expect(registry.createRoom("203.0.113.6").ok).toBe(true);

    vi.advanceTimersByTime(59_999);
    expect(registry.createRoom("203.0.113.5")).toEqual({ ok: false, reason: "rate-limited" });

    vi.advanceTimersByTime(1);
    expect(registry.createRoom("203.0.113.5").ok).toBe(true);
    expect(registry.createRoom("203.0.113.5").ok).toBe(true);
    expect(registry.createRoom("203.0.113.5")).toEqual({ ok: false, reason: "rate-limited" });
  });

  it("uses the injected clock for the rate-limit window", () => {
    let now = 5_000_000;
    const registry = makeRegistry({
      createLimitPerMinute: 1,
      now: () => now,
    });
    expect(registry.createRoom("203.0.113.9").ok).toBe(true);
    expect(registry.createRoom("203.0.113.9")).toEqual({ ok: false, reason: "rate-limited" });

    now += 60_000;
    expect(registry.createRoom("203.0.113.9").ok).toBe(true);
  });

  it("rejects creation with capacity when MAX_ROOMS is reached and recovers after expiry", () => {
    const registry = makeRegistry({ maxRooms: 2, graceMs: 1000 });
    expect(registry.createRoom("203.0.113.1").ok).toBe(true);
    expect(registry.createRoom("203.0.113.2").ok).toBe(true);
    expect(registry.createRoom("203.0.113.3")).toEqual({ ok: false, reason: "capacity" });
    expect(registry.roomCount).toBe(2);

    vi.advanceTimersByTime(1000);
    expect(registry.roomCount).toBe(0);
    expect(registry.createRoom("203.0.113.3").ok).toBe(true);
  });

  it("reports rate-limited before capacity for the same request", () => {
    const registry = makeRegistry({ maxRooms: 1, createLimitPerMinute: 1 });
    expect(registry.createRoom("203.0.113.1").ok).toBe(true);
    expect(registry.createRoom("203.0.113.1")).toEqual({ ok: false, reason: "rate-limited" });
    expect(registry.createRoom("203.0.113.2")).toEqual({ ok: false, reason: "capacity" });
  });
});
