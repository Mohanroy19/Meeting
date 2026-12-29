import { describe, expect, it } from "vitest";
import {
  CLOSE_CODES,
  ERROR_CODES,
  MAX_CHAT_LENGTH,
  MAX_NAME_LENGTH,
  parseServerMessage,
  type PeerInfo,
  type RoomSettings,
  type SelfInfo,
  type ServerMessage,
  type WaitingInfo,
} from "../src/call/protocol";

const SELF: SelfInfo = { id: "p1", name: "Ada", role: "host" };
const SELF_PEER: PeerInfo = {
  ...SELF,
  mediaState: { audioEnabled: true, videoEnabled: true },
  audioLocked: false,
  videoLocked: false,
  chatBlocked: false,
};
const PEER: PeerInfo = {
  id: "p2",
  name: "Grace",
  role: "participant",
  mediaState: { audioEnabled: true, videoEnabled: false },
  audioLocked: false,
  videoLocked: true,
  chatBlocked: false,
};
const SETTINGS: RoomSettings = { locked: false, waitingRoomEnabled: true, chatEnabled: true };

function snapshot(): {
  self: SelfInfo;
  participants: PeerInfo[];
  settings: RoomSettings;
  waiting: WaitingInfo[];
} {
  return {
    self: SELF,
    participants: [SELF_PEER, PEER],
    settings: SETTINGS,
    waiting: [{ id: "w1", name: "Linus" }],
  };
}

describe("protocol constants", () => {
  it("exports the D5 limits, error codes, and close codes", () => {
    expect(MAX_NAME_LENGTH).toBe(40);
    expect(MAX_CHAT_LENGTH).toBe(2000);
    expect([...ERROR_CODES]).toEqual([
      "room-not-found",
      "room-full",
      "room-locked",
      "invalid-name",
      "not-joined",
      "participant-not-found",
      "waiting-not-found",
      "permission-denied",
      "chat-disabled",
      "chat-blocked",
      "invalid-message",
      "message-too-large",
    ]);
    expect(ERROR_CODES).not.toContain("no-peer");
    expect(CLOSE_CODES).toEqual({
      INVALID_FIRST_MESSAGE: 4000,
      ROOM_NOT_FOUND: 4001,
      ROOM_FULL: 4002,
      INVALID_NAME: 4003,
      ROOM_LOCKED: 4004,
      WAITING_REJECTED: 4005,
      KICKED: 4006,
      MEETING_ENDED: 4007,
    });
  });
});

describe("parseServerMessage: valid frames", () => {
  const valid: ServerMessage[] = [
    { type: "joined", roomId: "room-1", ...snapshot() },
    { type: "room-state", ...snapshot() },
    { type: "waiting", roomId: "room-1", self: { id: "w1", name: "Linus" } },
    { type: "offer", from: "p1", sdp: "v=0 offer" },
    { type: "answer", from: "p2", sdp: "v=0 answer" },
    {
      type: "ice-candidate",
      from: "p1",
      candidate: { candidate: "candidate:1", sdpMid: "0", sdpMLineIndex: 0, usernameFragment: "abcd" },
    },
    { type: "restart-request", from: "p2" },
    {
      type: "chat",
      message: { id: "m1", from: "p1", name: "Ada", text: "hello", sentAt: 1700000000000 },
    },
    { type: "moderation", action: "mute", byName: "Ada", message: "Ada muted you" },
    { type: "moderation", action: "ask-unmute", byName: "Ada" },
    { type: "moderation", action: "chat-unblocked", byName: "Ada", message: "Ada unblocked your chat" },
    { type: "removed", reason: "kicked", byId: "p1", byName: "Ada" },
    { type: "removed", reason: "meeting-ended", byId: "p1", byName: "Ada" },
    { type: "removed", reason: "waiting-rejected", byId: "p1", byName: "Ada" },
    { type: "error", code: "room-locked", message: "Meeting is locked" },
  ];

  it.each(valid.map((message) => [message.type, message] as const))(
    "accepts a valid %s frame",
    (_type, message) => {
      expect(parseServerMessage(message)).toEqual(message);
    },
  );

  it("strips unknown keys from nested and top-level fields", () => {
    const parsed = parseServerMessage({
      type: "joined",
      roomId: "room-1",
      self: { ...SELF, extra: "x", hostToken: "leak" },
      participants: [
        { ...SELF_PEER, extra: "s" },
        { ...PEER, extra: 1, mediaState: { ...PEER.mediaState, extra: true } },
      ],
      settings: { ...SETTINGS, extra: "y" },
      waiting: [{ id: "w1", name: "Linus", extra: "z" }],
      hostToken: "secret",
      extra: "nope",
    });
    expect(parsed).toEqual({ type: "joined", roomId: "room-1", ...snapshot() });
    expect(parsed).not.toHaveProperty("hostToken");
    expect(parsed).not.toHaveProperty("extra");
  });

  it("strips unknown keys from moderation, removed, chat, ice, and error frames", () => {
    expect(
      parseServerMessage({
        type: "moderation",
        action: "camera-off",
        byName: "Ada",
        message: "Ada turned off your camera",
        extra: 1,
      }),
    ).toEqual({ type: "moderation", action: "camera-off", byName: "Ada", message: "Ada turned off your camera" });

    expect(
      parseServerMessage({ type: "removed", reason: "kicked", byId: "p1", byName: "Ada", extra: 1 }),
    ).toEqual({ type: "removed", reason: "kicked", byId: "p1", byName: "Ada" });

    expect(
      parseServerMessage({
        type: "chat",
        message: { id: "m1", from: "p1", name: "Ada", text: "hi", sentAt: 1, extra: true },
        extra: 2,
      }),
    ).toEqual({ type: "chat", message: { id: "m1", from: "p1", name: "Ada", text: "hi", sentAt: 1 } });

    const ice = parseServerMessage({
      type: "ice-candidate",
      from: "p1",
      candidate: {
        candidate: "c",
        sdpMid: null,
        sdpMLineIndex: null,
        usernameFragment: undefined,
        extra: 1,
      },
      extra: 2,
    });
    expect(ice).toEqual({
      type: "ice-candidate",
      from: "p1",
      candidate: { candidate: "c", sdpMid: null, sdpMLineIndex: null },
    });

    expect(
      parseServerMessage({ type: "error", code: "chat-disabled", message: "Chat is disabled", extra: 1 }),
    ).toEqual({ type: "error", code: "chat-disabled", message: "Chat is disabled" });
  });

  it("keeps an explicit null usernameFragment and drops unknown candidate fields", () => {
    expect(
      parseServerMessage({
        type: "ice-candidate",
        from: "p1",
        candidate: { candidate: "c", sdpMid: "0", sdpMLineIndex: 0, usernameFragment: null, extra: 1 },
      }),
    ).toEqual({
      type: "ice-candidate",
      from: "p1",
      candidate: { candidate: "c", sdpMid: "0", sdpMLineIndex: 0, usernameFragment: null },
    });
  });

  it("never reports obsolete two-party message types or fields", () => {
    for (const message of [
      { type: "peer-joined", peer: PEER },
      { type: "peer-left", peerId: "p2" },
      { type: "media-state", from: "p1", audioEnabled: true, videoEnabled: true },
    ]) {
      expect(parseServerMessage(message)).toBeNull();
    }
  });
});

describe("parseServerMessage: invalid frames", () => {
  it.each([
    ["non-object", "hello"],
    ["null", null],
    ["array", []],
    ["unknown type", { type: "hello" }],
    ["joined without roomId", { type: "joined", ...snapshot() }],
    ["joined with bad self role", { type: "joined", roomId: "r", ...snapshot(), self: { id: "p", name: "A", role: "admin" } }],
    ["joined with missing participants", { type: "joined", roomId: "r", self: SELF, settings: SETTINGS, waiting: [] }],
    ["joined with bad participant", { type: "joined", roomId: "r", self: SELF, participants: [{ id: "p2", name: "B", role: "participant" }], settings: SETTINGS, waiting: [] }],
    ["joined with bad media state", { type: "joined", roomId: "r", self: SELF, participants: [{ ...PEER, mediaState: { audioEnabled: "yes", videoEnabled: true } }], settings: SETTINGS, waiting: [] }],
    ["joined with missing lock flags", { type: "joined", roomId: "r", self: SELF, participants: [{ id: "p2", name: "B", role: "participant", mediaState: { audioEnabled: true, videoEnabled: true }, chatBlocked: false }], settings: SETTINGS, waiting: [] }],
    ["joined with settings missing chatEnabled", { type: "joined", roomId: "r", self: SELF, participants: [], settings: { locked: false, waitingRoomEnabled: false }, waiting: [] }],
    ["joined with bad waiter", { type: "joined", roomId: "r", self: SELF, participants: [], settings: SETTINGS, waiting: [{ id: "w1" }] }],
    ["room-state missing settings", { type: "room-state", self: SELF, participants: [], waiting: [] }],
    ["waiting without self", { type: "waiting", roomId: "r" }],
    ["waiting with bad self", { type: "waiting", roomId: "r", self: { id: "w1" } }],
    ["offer from non-string", { type: "offer", from: 1, sdp: "v=0" }],
    ["answer missing sdp", { type: "answer", from: "p1" }],
    ["candidate with fractional index", { type: "ice-candidate", from: "p", candidate: { candidate: "c", sdpMid: "0", sdpMLineIndex: 0.5 } }],
    ["candidate with negative index", { type: "ice-candidate", from: "p", candidate: { candidate: "c", sdpMid: "0", sdpMLineIndex: -1 } }],
    ["candidate with missing sdpMid", { type: "ice-candidate", from: "p", candidate: { candidate: "c", sdpMLineIndex: 0 } }],
    ["candidate with numeric usernameFragment", { type: "ice-candidate", from: "p", candidate: { candidate: "c", sdpMid: "0", sdpMLineIndex: 0, usernameFragment: 5 } }],
    ["restart-request without from", { type: "restart-request" }],
    ["chat without message", { type: "chat" }],
    ["chat with non-string text", { type: "chat", message: { id: "m", from: "p", name: "A", text: 1, sentAt: 1 } }],
    ["chat with non-finite sentAt", { type: "chat", message: { id: "m", from: "p", name: "A", text: "x", sentAt: "soon" } }],
    ["moderation with unknown action", { type: "moderation", action: "kick", byName: "Ada" }],
    ["moderation without byName", { type: "moderation", action: "mute" }],
    ["moderation with non-string message", { type: "moderation", action: "mute", byName: "Ada", message: 5 }],
    ["removed with unknown reason", { type: "removed", reason: "left", byId: "p1", byName: "Ada" }],
    ["removed without byId", { type: "removed", reason: "kicked", byName: "Ada" }],
    ["error with unknown code", { type: "error", code: "unknown-code", message: "x" }],
    ["error with non-string message", { type: "error", code: "room-full", message: 1 }],
  ])("rejects %s", (_label, value) => {
    expect(parseServerMessage(value)).toBeNull();
  });
});
