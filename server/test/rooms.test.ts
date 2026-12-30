import type { WebSocket } from "ws";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_MEDIA_STATE,
  RoomRegistry,
  isValidChatText,
  isValidDisplayName,
  normalizeChatText,
  normalizeDisplayName,
  type RoomRegistryOptions,
  type Waiter,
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

function mustJoin(
  registry: RoomRegistry,
  roomId: string,
  name = "Ada",
  options: { socket?: WebSocket; hostToken?: string } = {},
) {
  const result = registry.join(roomId, name, options.socket ?? fakeSocket(), options.hostToken);
  if (!result.ok) throw new Error(`Expected join to succeed, got ${result.reason}`);
  if (result.status !== "admitted") throw new Error("Expected admission, got waiting");
  return { participant: result.participant, room: result.room };
}

function mustWait(
  registry: RoomRegistry,
  roomId: string,
  name = "Guest",
  options: { socket?: WebSocket; hostToken?: string } = {},
) {
  const result = registry.join(roomId, name, options.socket ?? fakeSocket(), options.hostToken);
  if (!result.ok) throw new Error(`Expected join to succeed, got ${result.reason}`);
  if (result.status !== "waiting") throw new Error("Expected waiting, got admission");
  return { waiter: result.waiter, room: result.room };
}

function info(registry: RoomRegistry, roomId: string) {
  return registry.getRoomInfo(roomId);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T12:00:00.000Z"));
});

afterEach(() => {
  for (const registry of registries.splice(0)) registry.dispose();
  vi.useRealTimers();
});

describe("RoomRegistry: creation, identity, and defaults", () => {
  it("creates rooms with distinct 22-character URL-safe IDs and host tokens", () => {
    const registry = makeRegistry();
    const ids = new Set<string>();
    const tokens = new Set<string>();
    for (let i = 0; i < 50; i += 1) {
      const room = mustCreate(registry);
      expect(room.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
      expect(room.hostToken).toMatch(/^[A-Za-z0-9_-]{22}$/);
      expect(room.hostToken).not.toBe(room.id);
      ids.add(room.id);
      tokens.add(room.hostToken);
    }
    expect(ids.size).toBe(50);
    expect(tokens.size).toBe(50);
    expect(registry.roomCount).toBe(50);
  });

  it("uses a fresh host token generator per room", () => {
    let tokenCalls = 0;
    const registry = makeRegistry({
      generateHostToken: () => `token-${++tokenCalls}`,
    });
    const first = mustCreate(registry);
    const second = mustCreate(registry);
    expect(first.hostToken).toBe("token-1");
    expect(second.hostToken).toBe("token-2");
  });

  it("retries on the (theoretical) room ID collision", () => {
    const ids = ["duplicate-id-000000001", "duplicate-id-000000002"];
    let call = 0;
    const registry = makeRegistry({ generateRoomId: () => ids[Math.min(call++, ids.length - 1)] });
    const first = mustCreate(registry);
    const second = mustCreate(registry);
    expect(first.id).toBe("duplicate-id-000000001");
    expect(second.id).toBe("duplicate-id-000000002");
  });

  it("creates rooms unlocked, with chat enabled and the waiting room off", () => {
    const registry = makeRegistry();
    const room = mustCreate(registry);
    expect(room.locked).toBe(false);
    expect(room.chatEnabled).toBe(true);
    expect(room.waitingRoomEnabled).toBe(false);
    expect(room.participants.size).toBe(0);
    expect(room.waiting.size).toBe(0);
  });

  it("reports room info with unlimited capacity by default and null for unknown rooms", () => {
    const registry = makeRegistry();
    const room = mustCreate(registry);
    expect(info(registry, room.id)).toEqual({
      roomId: room.id,
      participantCount: 0,
      maxParticipants: null,
      full: false,
      locked: false,
      waitingRoomEnabled: false,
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
    expect(left).toEqual({ removed: true, roomEmpty: true, promotedHostId: null });

    vi.advanceTimersByTime(GRACE_MS - 1);
    expect(registry.getRoom(room.id)).toBeDefined();

    vi.advanceTimersByTime(1);
    expect(registry.getRoom(room.id)).toBeUndefined();
  });

  it("keeps a room alive indefinitely while any admitted participant stays connected", () => {
    const registry = makeRegistry();
    const room = mustCreate(registry);
    const first = mustJoin(registry, room.id, "Ada").participant;
    const second = mustJoin(registry, room.id, "Grace").participant;

    expect(registry.leave(room.id, first.id)).toEqual({
      removed: true,
      roomEmpty: false,
      promotedHostId: second.id,
    });
    vi.advanceTimersByTime(GRACE_MS * 10);
    expect(registry.getRoom(room.id)).toBeDefined();
    expect(info(registry, room.id)).toEqual({
      roomId: room.id,
      participantCount: 1,
      maxParticipants: null,
      full: false,
      locked: false,
      waitingRoomEnabled: false,
    });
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

    expect(registry.leave(room.id, participant.id)).toEqual({
      removed: true,
      roomEmpty: true,
      promotedHostId: null,
    });
    expect(registry.leave(room.id, participant.id)).toEqual({
      removed: false,
      roomEmpty: false,
      promotedHostId: null,
    });
    expect(registry.leave("unknown-room", "nobody")).toEqual({
      removed: false,
      roomEmpty: false,
      promotedHostId: null,
    });

    // The second leave must not have rescheduled anything unexpectedly.
    vi.advanceTimersByTime(GRACE_MS);
    expect(registry.getRoom(room.id)).toBeUndefined();
  });

  it("expires a room whose only remaining members are waiters and hands them to the expiry listener", () => {
    const registry = makeRegistry({ graceMs: 1000 });
    const notified: Array<{ roomId: string; waiters: Waiter[] }> = [];
    registry.setExpiryListener((roomId, waiters) => notified.push({ roomId, waiters }));

    const room = mustCreate(registry);
    const host = mustJoin(registry, room.id, "Ada").participant;
    registry.setWaitingRoom(room.id, true);
    const { waiter } = mustWait(registry, room.id, "Grace");

    registry.leave(room.id, host.id); // waiters remain, but do not keep the room alive
    expect(info(registry, room.id)).toMatchObject({ participantCount: 0 });
    expect(registry.getRoom(room.id)?.waiting.size).toBe(1);

    vi.advanceTimersByTime(999);
    expect(registry.getRoom(room.id)).toBeDefined();
    expect(notified).toHaveLength(0);

    vi.advanceTimersByTime(1);
    expect(registry.getRoom(room.id)).toBeUndefined();
    expect(registry.roomCount).toBe(0);
    expect(notified).toHaveLength(1);
    expect(notified[0].roomId).toBe(room.id);
    expect(notified[0].waiters.map((entry) => entry.id)).toEqual([waiter.id]);
    expect(notified[0].waiters[0].name).toBe("Grace");
  });

  it("does not let newly waiting visitors cancel an already-running grace timer", () => {
    const registry = makeRegistry({ graceMs: 1000 });
    const notified: string[] = [];
    registry.setExpiryListener((_roomId, waiters) => {
      for (const waiter of waiters) notified.push(waiter.name);
    });

    const room = mustCreate(registry);
    const host = mustJoin(registry, room.id, "Ada").participant;
    registry.setWaitingRoom(room.id, true);
    mustWait(registry, room.id, "First");
    registry.leave(room.id, host.id);

    vi.advanceTimersByTime(500);
    mustWait(registry, room.id, "Second"); // joins during grace, still only waits
    vi.advanceTimersByTime(499);
    expect(registry.getRoom(room.id)).toBeDefined();
    vi.advanceTimersByTime(1);
    expect(registry.getRoom(room.id)).toBeUndefined();
    expect(notified).toEqual(["First", "Second"]);
  });

  it("lets a host-token admission during grace cancel expiry even with waiters present", () => {
    const registry = makeRegistry({ graceMs: 1000 });
    const room = mustCreate(registry);
    const host = mustJoin(registry, room.id, "Ada", { hostToken: room.hostToken }).participant;
    registry.setWaitingRoom(room.id, true);
    mustWait(registry, room.id, "Grace");
    registry.leave(room.id, host.id);

    vi.advanceTimersByTime(500);
    const returning = mustJoin(registry, room.id, "Ada", { hostToken: room.hostToken }).participant;
    expect(returning.role).toBe("host");
    vi.advanceTimersByTime(5000);
    expect(registry.getRoom(room.id)).toBeDefined();
    expect(registry.getRoom(room.id)?.waiting.size).toBe(1);
  });

  it("does not notify the expiry listener when a room without waiters expires", () => {
    const registry = makeRegistry({ graceMs: 1000 });
    const listener = vi.fn();
    registry.setExpiryListener(listener);
    const room = mustCreate(registry);
    registry.leave(room.id, mustJoin(registry, room.id, "Ada").participant.id);
    vi.advanceTimersByTime(1000);
    expect(registry.getRoom(room.id)).toBeUndefined();
    expect(listener).not.toHaveBeenCalled();
  });

  it("clears rooms and timers on dispose", () => {
    const registry = makeRegistry();
    const room = mustCreate(registry);
    mustJoin(registry, room.id, "Ada");
    registry.dispose();
    expect(registry.getRoom(room.id)).toBeUndefined();
    expect(registry.roomCount).toBe(0);
    expect(() => vi.advanceTimersByTime(GRACE_MS * 2)).not.toThrow();
  });
});

describe("RoomRegistry: admission, roles, capacity, and names", () => {
  it("rejects joins for unknown rooms before validating the name", () => {
    const registry = makeRegistry();
    expect(registry.join("missing-room", "   ", fakeSocket())).toEqual({
      ok: false,
      reason: "room-not-found",
    });
  });

  it("admits one participant with defaults and promotes them to host", () => {
    const registry = makeRegistry();
    const room = mustCreate(registry);
    const { participant } = mustJoin(registry, room.id, "Ada");

    expect(participant.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(participant.id).not.toBe(room.hostToken);
    expect(participant.name).toBe("Ada");
    expect(participant.role).toBe("host");
    expect(participant.mediaState).toEqual(DEFAULT_MEDIA_STATE);
    expect(participant.mediaState).not.toBe(DEFAULT_MEDIA_STATE);
    expect(participant.audioLocked).toBe(false);
    expect(participant.videoLocked).toBe(false);
    expect(participant.chatBlocked).toBe(false);
    expect(participant.alive).toBe(true);
  });

  it("admits three or more participants with no fixed cap by default", () => {
    const registry = makeRegistry();
    const room = mustCreate(registry);

    const first = mustJoin(registry, room.id, "Ada").participant;
    expect(first.role).toBe("host");
    for (let i = 0; i < 24; i += 1) {
      const guest = mustJoin(registry, room.id, `Guest ${i}`).participant;
      expect(guest.role).toBe("participant");
    }
    expect(info(registry, room.id)).toEqual({
      roomId: room.id,
      participantCount: 25,
      maxParticipants: null,
      full: false,
      locked: false,
      waitingRoomEnabled: false,
    });
    const hosts = [...room.participants.values()].filter((p) => p.role === "host");
    expect(hosts.map((p) => p.id)).toEqual([first.id]);
  });

  it("enforces the optional MAX_PARTICIPANTS cap and frees slots on leave", () => {
    const registry = makeRegistry({ maxParticipants: 3 });
    const room = mustCreate(registry);
    const first = mustJoin(registry, room.id, "Ada").participant;
    const second = mustJoin(registry, room.id, "Grace").participant;
    const third = mustJoin(registry, room.id, "Linus").participant;

    expect(info(registry, room.id)).toEqual({
      roomId: room.id,
      participantCount: 3,
      maxParticipants: 3,
      full: true,
      locked: false,
      waitingRoomEnabled: false,
    });
    expect(registry.join(room.id, "Margaret", fakeSocket())).toEqual({
      ok: false,
      reason: "room-full",
    });
    // Even a valid host token cannot exceed the configured cap.
    expect(
      registry.join(room.id, "Creator", fakeSocket(), room.hostToken),
    ).toEqual({ ok: false, reason: "room-full" });
    // The rejected joins left the room untouched.
    expect([...room.participants.keys()]).toEqual([first.id, second.id, third.id]);

    registry.leave(room.id, second.id);
    expect(info(registry, room.id)?.full).toBe(false);
    const replacement = mustJoin(registry, room.id, "Margaret").participant;
    expect(replacement.role).toBe("participant");
    expect(info(registry, room.id)?.participantCount).toBe(3);
  });

  it("grants host only for the exact host token and keeps guests as participants", () => {
    const registry = makeRegistry();
    const room = mustCreate(registry);
    const host = mustJoin(registry, room.id, "Ada", { hostToken: room.hostToken }).participant;
    expect(host.role).toBe("host");

    const guest = mustJoin(registry, room.id, "Grace", { hostToken: "wrong-token" }).participant;
    expect(guest.role).toBe("participant");

    const noToken = mustJoin(registry, room.id, "Linus").participant;
    expect(noToken.role).toBe("participant");
    // A prefix or superstring of the token is not accepted.
    const almost = mustJoin(registry, room.id, "Margaret", {
      hostToken: room.hostToken.slice(0, -1),
    }).participant;
    expect(almost.role).toBe("participant");
  });

  it("promotes the first admitted guest to host when joining an empty hostless room", () => {
    const registry = makeRegistry();
    const room = mustCreate(registry);
    const host = mustJoin(registry, room.id, "Ada").participant;
    registry.leave(room.id, host.id);

    const newcomer = mustJoin(registry, room.id, "Grace").participant;
    expect(newcomer.role).toBe("host");
    const next = mustJoin(registry, room.id, "Linus").participant;
    expect(next.role).toBe("participant");
  });

  it("transfers host to the earliest-admitted co-host, else the earliest participant", () => {
    const registry = makeRegistry();
    const room = mustCreate(registry);
    const host = mustJoin(registry, room.id, "Host", { hostToken: room.hostToken }).participant;
    const early = mustJoin(registry, room.id, "Early").participant;
    const cohostLate = mustJoin(registry, room.id, "CoLate").participant;
    const cohostEarly = mustJoin(registry, room.id, "CoEarly").participant;
    const late = mustJoin(registry, room.id, "Late").participant;

    expect(registry.setCohost(room.id, cohostLate.id, true)?.role).toBe("co-host");
    expect(registry.setCohost(room.id, cohostEarly.id, true)?.role).toBe("co-host");

    // Earliest-admitted co-host (CoLate joined before CoEarly) takes over.
    expect(registry.leave(room.id, host.id)).toEqual({
      removed: true,
      roomEmpty: false,
      promotedHostId: cohostLate.id,
    });
    expect(registry.getParticipant(room.id, cohostLate.id)?.role).toBe("host");
    expect(registry.getParticipant(room.id, cohostEarly.id)?.role).toBe("co-host");
    expect(registry.getParticipant(room.id, early.id)?.role).toBe("participant");

    // When no co-host remains, the earliest-admitted participant takes over.
    registry.setCohost(room.id, cohostEarly.id, false);
    expect(registry.leave(room.id, cohostLate.id)).toEqual({
      removed: true,
      roomEmpty: false,
      promotedHostId: early.id,
    });
    expect(registry.getParticipant(room.id, early.id)?.role).toBe("host");
    expect(late.role).toBe("participant");
  });

  it("lets a host-token holder reclaim host and demotes the previous host to co-host", () => {
    const registry = makeRegistry();
    const room = mustCreate(registry);
    const host = mustJoin(registry, room.id, "Ada", { hostToken: room.hostToken }).participant;
    const cohost = mustJoin(registry, room.id, "Grace").participant;
    registry.setCohost(room.id, cohost.id, true);

    registry.leave(room.id, host.id);
    expect(registry.getParticipant(room.id, cohost.id)?.role).toBe("host");

    const returning = mustJoin(registry, room.id, "Ada", { hostToken: room.hostToken }).participant;
    expect(returning.role).toBe("host");
    expect(registry.getParticipant(room.id, cohost.id)?.role).toBe("co-host");
    expect([...room.participants.values()].filter((p) => p.role === "host")).toHaveLength(1);

    // The original token remains valid for another reclaim.
    registry.leave(room.id, returning.id);
    expect(registry.getParticipant(room.id, cohost.id)?.role).toBe("host");
    const again = mustJoin(registry, room.id, "Ada", { hostToken: room.hostToken }).participant;
    expect(again.role).toBe("host");
    expect(registry.getParticipant(room.id, cohost.id)?.role).toBe("co-host");
  });

  it("does not treat a participant's own ID as a host token", () => {
    const registry = makeRegistry();
    const room = mustCreate(registry);
    const host = mustJoin(registry, room.id, "Ada", { hostToken: room.hostToken }).participant;
    const impostor = mustJoin(registry, room.id, "Grace", {
      hostToken: host.id,
    }).participant;
    expect(impostor.role).toBe("participant");
  });

  it("assigns distinct participant and waiter identities even with a colliding generator", () => {
    const registry = makeRegistry();
    const room = mustCreate(registry);
    const first = mustJoin(registry, room.id, "Ada").participant;
    const second = mustJoin(registry, room.id, "Ada").participant;
    expect(first.id).not.toBe(second.id);

    let calls = 0;
    const colliding = makeRegistry({
      generateParticipantId: () => `id-${Math.min(++calls, 2)}`,
    });
    const other = mustCreate(colliding);
    const a = mustJoin(colliding, other.id, "A").participant;
    const b = mustJoin(colliding, other.id, "B").participant;
    expect(a.id).toMatch(/^id-\d+$/);
    expect(b.id).not.toBe(a.id);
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

  it("validates waiting visitors' names before queueing them", () => {
    const registry = makeRegistry();
    const room = mustCreate(registry);
    registry.setWaitingRoom(room.id, true);
    expect(registry.join(room.id, "   ", fakeSocket())).toEqual({
      ok: false,
      reason: "invalid-name",
    });
    expect(room.waiting.size).toBe(0);
  });
});

describe("RoomRegistry: lock and waiting room", () => {
  it("rejects non-host joins while locked and admits host-token joins", () => {
    const registry = makeRegistry();
    const room = mustCreate(registry);
    mustJoin(registry, room.id, "Ada", { hostToken: room.hostToken });

    expect(registry.setLocked(room.id, true)).toBe(room);
    expect(room.locked).toBe(true);
    expect(info(registry, room.id)?.locked).toBe(true);

    expect(registry.join(room.id, "Grace", fakeSocket())).toEqual({
      ok: false,
      reason: "room-locked",
    });
    // Wrong token does not bypass the lock.
    expect(registry.join(room.id, "Grace", fakeSocket(), "nope")).toEqual({
      ok: false,
      reason: "room-locked",
    });
    const host = mustJoin(registry, room.id, "Ada Again", { hostToken: room.hostToken }).participant;
    expect(host.role).toBe("host");
    expect(room.participants.size).toBe(2);

    registry.setLocked(room.id, false);
    expect(mustJoin(registry, room.id, "Grace").participant.role).toBe("participant");
    expect(registry.setLocked("missing", true)).toBeNull();
  });

  it("parks non-host joins in the waiting list with a stable waiting identity", () => {
    const registry = makeRegistry();
    const room = mustCreate(registry);
    const host = mustJoin(registry, room.id, "Ada", { hostToken: room.hostToken }).participant;
    registry.setWaitingRoom(room.id, true);

    const first = mustWait(registry, room.id, "  Grace  ");
    const second = mustWait(registry, room.id, "Linus");
    expect(first.waiter.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(first.waiter.id).not.toBe(host.id);
    expect(first.waiter.name).toBe("Grace");
    expect(first.waiter.id).not.toBe(second.waiter.id);
    expect([...room.waiting.keys()]).toEqual([first.waiter.id, second.waiter.id]);

    // Waiters are not admitted participants and do not count toward the room info.
    expect(info(registry, room.id)).toEqual({
      roomId: room.id,
      participantCount: 1,
      maxParticipants: null,
      full: false,
      locked: false,
      waitingRoomEnabled: true,
    });
    expect(room.participants.size).toBe(1);

    // A valid host token bypasses the waiting room.
    const returningHost = mustJoin(registry, room.id, "Ada Two", {
      hostToken: room.hostToken,
    }).participant;
    expect(returningHost.role).toBe("host");
    expect(room.waiting.size).toBe(2);
  });

  it("lets the host token bypass both lock and waiting room together", () => {
    const registry = makeRegistry();
    const room = mustCreate(registry);
    mustJoin(registry, room.id, "Ada", { hostToken: room.hostToken });
    registry.setWaitingRoom(room.id, true);
    registry.setLocked(room.id, true);

    expect(registry.join(room.id, "Guest", fakeSocket())).toEqual({
      ok: false,
      reason: "room-locked",
    });
    const host = mustJoin(registry, room.id, "Ada", { hostToken: room.hostToken }).participant;
    expect(host.role).toBe("host");
  });

  it("admits a waiter with the same identity, and rejects unknown waiter IDs", () => {
    const registry = makeRegistry();
    const room = mustCreate(registry);
    mustJoin(registry, room.id, "Ada", { hostToken: room.hostToken });
    registry.setWaitingRoom(room.id, true);
    const { waiter } = mustWait(registry, room.id, "Grace");

    const admitted = registry.admitWaiter(room.id, waiter.id);
    expect(admitted.ok).toBe(true);
    if (!admitted.ok) return;
    expect(admitted.participant.id).toBe(waiter.id);
    expect(admitted.participant.name).toBe("Grace");
    expect(admitted.participant.role).toBe("participant");
    expect(admitted.participant.mediaState).toEqual(DEFAULT_MEDIA_STATE);
    expect(room.waiting.size).toBe(0);
    expect(registry.getParticipant(room.id, waiter.id)).toBe(admitted.participant);
    expect(info(registry, room.id)?.participantCount).toBe(2);

    expect(registry.admitWaiter(room.id, waiter.id)).toEqual({
      ok: false,
      reason: "waiting-not-found",
    });
    expect(registry.admitWaiter(room.id, "never-existed")).toEqual({
      ok: false,
      reason: "waiting-not-found",
    });
    expect(registry.admitWaiter("missing-room", "w1")).toEqual({
      ok: false,
      reason: "waiting-not-found",
    });
  });

  it("promotes an admitted waiter to host if the room somehow has no host", () => {
    const registry = makeRegistry();
    const room = mustCreate(registry);
    const host = mustJoin(registry, room.id, "Ada").participant;
    registry.setWaitingRoom(room.id, true);
    const { waiter } = mustWait(registry, room.id, "Grace");

    // The host leaves during grace; the waiter remains queued. Admitting into
    // the hostless room promotes the earliest admitted participant (the newcomer).
    registry.leave(room.id, host.id);
    const admitted = registry.admitWaiter(room.id, waiter.id);
    expect(admitted.ok).toBe(true);
    if (admitted.ok) expect(admitted.participant.role).toBe("host");
    expect(room.waiting.size).toBe(0);

    // Admission cancels the pending expiry.
    vi.advanceTimersByTime(GRACE_MS * 2);
    expect(registry.getRoom(room.id)).toBeDefined();
  });

  it("rejects admit with room-full at the optional cap and leaves the waiter queued", () => {
    const registry = makeRegistry({ maxParticipants: 2 });
    const room = mustCreate(registry);
    mustJoin(registry, room.id, "Ada", { hostToken: room.hostToken });
    registry.setWaitingRoom(room.id, true);
    const first = mustWait(registry, room.id, "Grace");
    const second = mustWait(registry, room.id, "Linus");

    // Waiters do not consume capacity, so both can queue.
    expect(room.waiting.size).toBe(2);
    expect(registry.admitWaiter(room.id, first.waiter.id).ok).toBe(true);
    expect(registry.admitWaiter(room.id, second.waiter.id)).toEqual({
      ok: false,
      reason: "room-full",
    });
    expect([...room.waiting.keys()]).toEqual([second.waiter.id]);
    expect(info(registry, room.id)).toMatchObject({
      participantCount: 2,
      maxParticipants: 2,
      full: true,
    });

    // Freeing a seat lets the remaining waiter be admitted.
    registry.leave(room.id, first.waiter.id);
    const admitted = registry.admitWaiter(room.id, second.waiter.id);
    expect(admitted.ok).toBe(true);
    expect(room.waiting.size).toBe(0);
  });

  it("rejects a waiter without admitting them and reports unknown IDs", () => {
    const registry = makeRegistry();
    const room = mustCreate(registry);
    mustJoin(registry, room.id, "Ada");
    registry.setWaitingRoom(room.id, true);
    const { waiter } = mustWait(registry, room.id, "Grace");

    const rejected = registry.rejectWaiter(room.id, waiter.id);
    expect(rejected.ok).toBe(true);
    if (rejected.ok) {
      expect(rejected.waiter.id).toBe(waiter.id);
      expect(rejected.waiter.name).toBe("Grace");
    }
    expect(room.waiting.size).toBe(0);
    expect(registry.getParticipant(room.id, waiter.id)).toBeNull();
    expect(registry.rejectWaiter(room.id, waiter.id)).toEqual({
      ok: false,
      reason: "waiting-not-found",
    });
    expect(registry.rejectWaiter("missing-room", "w1")).toEqual({
      ok: false,
      reason: "waiting-not-found",
    });
  });

  it("removes waiters individually and reports whether anything was removed", () => {
    const registry = makeRegistry();
    const room = mustCreate(registry);
    mustJoin(registry, room.id, "Ada");
    registry.setWaitingRoom(room.id, true);
    const { waiter } = mustWait(registry, room.id, "Grace");

    expect(registry.removeWaiter(room.id, waiter.id)).toBe(true);
    expect(registry.removeWaiter(room.id, waiter.id)).toBe(false);
    expect(registry.removeWaiter("missing-room", "w1")).toBe(false);
    expect(room.waiting.size).toBe(0);
  });

  it("auto-admits all waiters in arrival order regardless of lock when the waiting room is disabled", () => {
    const registry = makeRegistry();
    const room = mustCreate(registry);
    const host = mustJoin(registry, room.id, "Ada", { hostToken: room.hostToken }).participant;
    registry.setWaitingRoom(room.id, true);
    const first = mustWait(registry, room.id, "First");
    const second = mustWait(registry, room.id, "Second");
    const third = mustWait(registry, room.id, "Third");
    registry.setLocked(room.id, true);

    const result = registry.setWaitingRoom(room.id, false);
    expect(result).not.toBeNull();
    expect(result?.room).toBe(room);
    expect(result?.overflow).toEqual([]);
    expect(result?.admitted.map((p) => p.id)).toEqual([
      first.waiter.id,
      second.waiter.id,
      third.waiter.id,
    ]);
    expect(result?.admitted.map((p) => p.name)).toEqual(["First", "Second", "Third"]);
    for (const admitted of result?.admitted ?? []) {
      expect(admitted.role).toBe("participant");
    }
    expect(room.waiting.size).toBe(0);
    expect([...room.participants.keys()]).toEqual([
      host.id,
      first.waiter.id,
      second.waiter.id,
      third.waiter.id,
    ]);
    expect(room.locked).toBe(true); // lock state is untouched
    expect(room.waitingRoomEnabled).toBe(false);
  });

  it("auto-admits waiters only up to the optional cap and reports the overflow", () => {
    const registry = makeRegistry({ maxParticipants: 3 });
    const room = mustCreate(registry);
    const host = mustJoin(registry, room.id, "Ada", { hostToken: room.hostToken }).participant;
    registry.setWaitingRoom(room.id, true);
    const first = mustWait(registry, room.id, "First");
    const second = mustWait(registry, room.id, "Second");
    const third = mustWait(registry, room.id, "Third");

    const result = registry.setWaitingRoom(room.id, false);
    expect(result?.admitted.map((p) => p.id)).toEqual([first.waiter.id, second.waiter.id]);
    expect(result?.overflow.map((w) => w.id)).toEqual([third.waiter.id]);
    expect(room.waiting.size).toBe(0);
    expect([...room.participants.keys()]).toEqual([host.id, first.waiter.id, second.waiter.id]);
    expect(info(registry, room.id)?.full).toBe(true);
  });

  it("does not disturb waiters when the waiting room is enabled", () => {
    const registry = makeRegistry();
    const room = mustCreate(registry);
    mustJoin(registry, room.id, "Ada");
    const result = registry.setWaitingRoom(room.id, true);
    expect(result).toEqual({ room, admitted: [], overflow: [] });
    expect(room.waitingRoomEnabled).toBe(true);
    expect(registry.setWaitingRoom("missing", true)).toBeNull();

    // Toggling it to the value it already has is harmless.
    const { waiter } = mustWait(registry, room.id, "Grace");
    const again = registry.setWaitingRoom(room.id, true);
    expect(again?.admitted).toEqual([]);
    expect(again?.overflow).toEqual([]);
    expect(room.waiting.has(waiter.id)).toBe(true);
  });
});

describe("RoomRegistry: media state, locks, chat, and roles", () => {
  function roomWithHostAndGuest(maxParticipants: number | null = null) {
    const registry = makeRegistry({ maxParticipants });
    const room = mustCreate(registry);
    const host = mustJoin(registry, room.id, "Ada", { hostToken: room.hostToken }).participant;
    const guest = mustJoin(registry, room.id, "Grace").participant;
    return { registry, room, host, guest };
  }

  it("stores requested media state and returns null for unknown participants or rooms", () => {
    const { registry, room, guest } = roomWithHostAndGuest();
    const updated = registry.updateMediaState(room.id, guest.id, {
      audioEnabled: false,
      videoEnabled: false,
    });
    expect(updated).toBe(guest);
    expect(guest.mediaState).toEqual({ audioEnabled: false, videoEnabled: false });
    expect(
      registry.updateMediaState("missing", guest.id, DEFAULT_MEDIA_STATE),
    ).toBeNull();
    expect(
      registry.updateMediaState(room.id, "nobody", DEFAULT_MEDIA_STATE),
    ).toBeNull();
  });

  it("force-mutes and locks audio, refuses re-enable, and clears the lock on ask-unmute", () => {
    const { registry, room, guest } = roomWithHostAndGuest();

    expect(registry.forceMute(room.id, guest.id)).toBe(guest);
    expect(guest.audioLocked).toBe(true);
    expect(guest.mediaState).toEqual({ audioEnabled: false, videoEnabled: true });

    // A locked participant cannot re-enable audio through media-state.
    registry.updateMediaState(room.id, guest.id, { audioEnabled: true, videoEnabled: true });
    expect(guest.mediaState).toEqual({ audioEnabled: false, videoEnabled: true });
    expect(guest.audioLocked).toBe(true);

    // The video device is independent.
    registry.updateMediaState(room.id, guest.id, { audioEnabled: true, videoEnabled: false });
    expect(guest.mediaState).toEqual({ audioEnabled: false, videoEnabled: false });

    // Ask clears the lock without enabling the microphone.
    expect(registry.askUnmute(room.id, guest.id)).toBe(guest);
    expect(guest.audioLocked).toBe(false);
    expect(guest.mediaState).toEqual({ audioEnabled: false, videoEnabled: false });

    // Once unlocked, the participant can unmute themselves.
    registry.updateMediaState(room.id, guest.id, { audioEnabled: true, videoEnabled: false });
    expect(guest.mediaState).toEqual({ audioEnabled: true, videoEnabled: false });

    expect(registry.forceMute("missing", guest.id)).toBeNull();
    expect(registry.askUnmute(room.id, "nobody")).toBeNull();
  });

  it("turns the camera off without locking it, so the participant can turn it back on themselves", () => {
    const { registry, room, guest } = roomWithHostAndGuest();

    expect(registry.forceCameraOff(room.id, guest.id)).toBe(guest);
    expect(guest.videoLocked).toBe(false);
    expect(guest.mediaState).toEqual({ audioEnabled: true, videoEnabled: false });

    // No lock: the participant re-enables their own camera immediately.
    registry.updateMediaState(room.id, guest.id, { audioEnabled: true, videoEnabled: true });
    expect(guest.mediaState).toEqual({ audioEnabled: true, videoEnabled: true });
    expect(guest.videoLocked).toBe(false);

    // ask-camera-on never enables the camera on the target's behalf.
    expect(registry.forceCameraOff(room.id, guest.id)).toBe(guest);
    expect(registry.askCameraOn(room.id, guest.id)).toBe(guest);
    expect(guest.videoLocked).toBe(false);
    expect(guest.mediaState).toEqual({ audioEnabled: true, videoEnabled: false });

    registry.updateMediaState(room.id, guest.id, { audioEnabled: true, videoEnabled: true });
    expect(guest.mediaState).toEqual({ audioEnabled: true, videoEnabled: true });

    expect(registry.forceCameraOff("missing", guest.id)).toBeNull();
    expect(registry.askCameraOn(room.id, "nobody")).toBeNull();
  });

  it("leaves the other media flag alone when locking one device", () => {
    const { registry, room, guest } = roomWithHostAndGuest();
    registry.updateMediaState(room.id, guest.id, { audioEnabled: true, videoEnabled: false });
    registry.forceMute(room.id, guest.id);
    expect(guest.mediaState).toEqual({ audioEnabled: false, videoEnabled: false });
    expect(guest.videoLocked).toBe(false);

    registry.updateMediaState(room.id, guest.id, { audioEnabled: false, videoEnabled: true });
    expect(guest.mediaState).toEqual({ audioEnabled: false, videoEnabled: true });
  });

  it("mutes and locks every other admitted participant, including co-hosts, while sparing the host", () => {
    const registry = makeRegistry();
    const room = mustCreate(registry);
    const host = mustJoin(registry, room.id, "Ada", { hostToken: room.hostToken }).participant;
    const cohost = mustJoin(registry, room.id, "Grace").participant;
    const guest = mustJoin(registry, room.id, "Linus").participant;
    registry.setCohost(room.id, cohost.id, true);

    const affected = registry.muteAll(room.id, host.id);
    expect(affected.map((p) => p.id)).toEqual([cohost.id, guest.id]);
    for (const target of [cohost, guest]) {
      expect(target.audioLocked).toBe(true);
      expect(target.mediaState.audioEnabled).toBe(false);
      expect(target.videoLocked).toBe(false);
      expect(target.mediaState.videoEnabled).toBe(true);
    }
    expect(host.audioLocked).toBe(false);
    expect(host.mediaState).toEqual({ audioEnabled: true, videoEnabled: true });

    // Muted targets stay locked until asked individually.
    registry.updateMediaState(room.id, cohost.id, { audioEnabled: true, videoEnabled: true });
    expect(cohost.mediaState.audioEnabled).toBe(false);
    expect(registry.muteAll("missing", host.id)).toEqual([]);
    expect(registry.muteAll(room.id, "nobody")).toHaveLength(3);
  });

  it("toggles chat blocks and co-host roles while protecting the host role", () => {
    const { registry, room, host, guest } = roomWithHostAndGuest();

    expect(registry.setChatBlocked(room.id, guest.id, true)).toBe(guest);
    expect(guest.chatBlocked).toBe(true);
    expect(registry.setChatBlocked(room.id, guest.id, false)).toBe(guest);
    expect(guest.chatBlocked).toBe(false);
    expect(registry.setChatBlocked(room.id, "nobody", true)).toBeNull();

    expect(registry.setCohost(room.id, guest.id, true)).toBe(guest);
    expect(guest.role).toBe("co-host");
    expect(registry.setCohost(room.id, guest.id, false)).toBe(guest);
    expect(guest.role).toBe("participant");

    // The host role cannot be assigned or removed through setCohost.
    expect(registry.setCohost(room.id, host.id, false)).toBeNull();
    expect(registry.setCohost(room.id, host.id, true)).toBeNull();
    expect(host.role).toBe("host");
    expect(registry.setCohost(room.id, "nobody", true)).toBeNull();
  });

  it("toggles chat globally and reports missing rooms", () => {
    const { registry, room } = roomWithHostAndGuest();
    expect(registry.setChatEnabled(room.id, false)).toBe(room);
    expect(room.chatEnabled).toBe(false);
    expect(registry.setChatEnabled(room.id, true)).toBe(room);
    expect(room.chatEnabled).toBe(true);
    expect(registry.setChatEnabled("missing", false)).toBeNull();
  });

  it("builds server-authored chat messages with generated IDs and timestamps", () => {
    let idCalls = 0;
    let clock = 1_700_000_000_000;
    const registry = makeRegistry({
      generateChatMessageId: () => `msg-${++idCalls}`,
      now: () => clock,
    });
    const room = mustCreate(registry);
    const host = mustJoin(registry, room.id, "Ada", { hostToken: room.hostToken }).participant;

    const first = registry.createChatMessage(host, "hello");
    clock += 1234;
    const second = registry.createChatMessage(host, "again");
    expect(first).toEqual({
      id: "msg-1",
      from: host.id,
      name: "Ada",
      text: "hello",
      sentAt: 1_700_000_000_000,
    });
    expect(second.id).toBe("msg-2");
    expect(second.sentAt).toBe(1_700_000_001_234);
    expect(second.from).toBe(host.id);
    expect(second.name).toBe("Ada");
    expect(second.text).toBe("again");
  });

  it("validates trimmed chat text using Unicode code points", () => {
    expect(normalizeChatText("  hello  ")).toBe("hello");
    expect(normalizeChatText("   ")).toBe("");
    expect(isValidChatText(normalizeChatText("   "))).toBe(false);
    expect(isValidChatText("")).toBe(false);
    expect(isValidChatText("a")).toBe(true);
    expect(isValidChatText("x".repeat(2000))).toBe(true);
    expect(isValidChatText("x".repeat(2001))).toBe(false);
    expect(isValidChatText("😀".repeat(2000))).toBe(true);
    expect(isValidChatText("😀".repeat(2001))).toBe(false);
  });
});

describe("RoomRegistry: end meeting", () => {
  it("deletes the room immediately, returns participants and waiters, and cancels expiry", () => {
    const registry = makeRegistry({ graceMs: 1000 });
    const listener = vi.fn();
    registry.setExpiryListener(listener);
    const room = mustCreate(registry);
    const host = mustJoin(registry, room.id, "Ada", { hostToken: room.hostToken }).participant;
    const guest = mustJoin(registry, room.id, "Grace").participant;
    registry.setWaitingRoom(room.id, true);
    const { waiter } = mustWait(registry, room.id, "Linus");

    const ended = registry.endRoom(room.id);
    expect(ended).not.toBeNull();
    expect(ended?.participants.map((p) => p.id)).toEqual([host.id, guest.id]);
    expect(ended?.waiters.map((w) => w.id)).toEqual([waiter.id]);
    expect(registry.getRoom(room.id)).toBeUndefined();
    expect(registry.getRoomInfo(room.id)).toBeNull();
    expect(registry.roomCount).toBe(0);

    // Late cleanup and timer ticks are no-ops.
    expect(registry.leave(room.id, host.id)).toEqual({
      removed: false,
      roomEmpty: false,
      promotedHostId: null,
    });
    expect(registry.removeWaiter(room.id, waiter.id)).toBe(false);
    vi.advanceTimersByTime(5000);
    expect(listener).not.toHaveBeenCalled();
  });

  it("returns null for unknown rooms", () => {
    const registry = makeRegistry();
    expect(registry.endRoom("missing-room")).toBeNull();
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
