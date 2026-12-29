import { describe, expect, it } from "vitest";
import {
  CLOSE_CODES,
  ERROR_CODES,
  MAX_CHAT_LENGTH,
  MAX_MESSAGE_BYTES,
  MAX_NAME_LENGTH,
  MODERATION_ACTIONS,
  REMOVED_REASONS,
  ROLES,
  WS_MAX_PAYLOAD_BYTES,
  isMessageTooLarge,
  parseClientMessage,
  parseServerMessage,
  type ClientMessage,
  type ServerMessage,
} from "../src/protocol.js";

const ROOM_ID = "AAAAAAAAAAAAAAAAAAAAAA";

const settings = { locked: false, waitingRoomEnabled: false, chatEnabled: true };
const peerAda = {
  id: "p1",
  name: "Ada",
  role: "host",
  mediaState: { audioEnabled: true, videoEnabled: true },
  audioLocked: false,
  videoLocked: false,
  chatBlocked: false,
};
const peerGrace = {
  id: "p2",
  name: "Grace",
  role: "co-host",
  mediaState: { audioEnabled: false, videoEnabled: true },
  audioLocked: true,
  videoLocked: false,
  chatBlocked: false,
};
const candidate = { candidate: "candidate:1", sdpMid: "0", sdpMLineIndex: 0 };
const chatMessage = {
  id: "m1",
  from: "p1",
  name: "Ada",
  text: "Hello everyone",
  sentAt: 1_700_000_000_000,
};

const validClientMessages: ClientMessage[] = [
  { type: "join", roomId: ROOM_ID, name: "Ada" },
  { type: "join", roomId: ROOM_ID, name: "Ada", hostToken: "secret-token" },
  { type: "leave" },
  { type: "offer", to: "p2", sdp: "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n" },
  { type: "answer", to: "p1", sdp: "v=0\r\no=- 3 4 IN IP4 127.0.0.1\r\n" },
  { type: "ice-candidate", to: "p2", candidate },
  {
    type: "ice-candidate",
    to: "p2",
    candidate: { candidate: "candidate:2", sdpMid: null, sdpMLineIndex: null, usernameFragment: null },
  },
  { type: "restart-request", to: "p2" },
  { type: "media-state", audioEnabled: true, videoEnabled: false },
  { type: "chat", text: "Hello" },
  { type: "participant-mute", participantId: "p2" },
  { type: "participant-ask-unmute", participantId: "p2" },
  { type: "participant-camera-off", participantId: "p2" },
  { type: "participant-ask-camera-on", participantId: "p2" },
  { type: "mute-all" },
  { type: "set-cohost", participantId: "p2", enabled: true },
  { type: "set-cohost", participantId: "p2", enabled: false },
  { type: "participant-chat-block", participantId: "p2", blocked: true },
  { type: "participant-chat-block", participantId: "p2", blocked: false },
  { type: "kick", participantId: "p2" },
  { type: "lock", locked: true },
  { type: "lock", locked: false },
  { type: "waiting-room", enabled: true },
  { type: "waiting-room", enabled: false },
  { type: "admit", waitingId: "w1" },
  { type: "reject", waitingId: "w1" },
  { type: "chat-enabled", enabled: false },
  { type: "chat-enabled", enabled: true },
  { type: "end-meeting" },
];

const validServerMessages: ServerMessage[] = [
  {
    type: "joined",
    roomId: ROOM_ID,
    self: { id: "p1", name: "Ada", role: "host" },
    participants: [peerAda],
    settings,
    waiting: [],
  },
  {
    type: "joined",
    roomId: ROOM_ID,
    self: { id: "p2", name: "Grace", role: "participant" },
    participants: [peerAda, peerGrace],
    settings: { locked: true, waitingRoomEnabled: true, chatEnabled: false },
    waiting: [{ id: "w1", name: "Linus" }],
  },
  {
    type: "room-state",
    self: { id: "p1", name: "Ada", role: "co-host" },
    participants: [peerAda, peerGrace],
    settings,
    waiting: [{ id: "w1", name: "Linus" }],
  },
  { type: "waiting", roomId: ROOM_ID, self: { id: "w1", name: "Linus" } },
  { type: "offer", from: "p1", sdp: "v=0 offer" },
  { type: "answer", from: "p2", sdp: "v=0 answer" },
  { type: "ice-candidate", from: "p1", candidate: { ...candidate, usernameFragment: "abcd" } },
  { type: "restart-request", from: "p2" },
  { type: "chat", message: chatMessage },
  { type: "moderation", action: "mute", byName: "Ada" },
  { type: "moderation", action: "ask-unmute", byName: "Ada", message: "Ada asked you to unmute" },
  { type: "moderation", action: "camera-off", byName: "Ada" },
  { type: "moderation", action: "ask-camera-on", byName: "Ada" },
  { type: "moderation", action: "chat-blocked", byName: "Ada" },
  { type: "moderation", action: "chat-unblocked", byName: "Ada" },
  { type: "removed", reason: "kicked", byId: "p1", byName: "Ada" },
  { type: "removed", reason: "meeting-ended", byId: "p1", byName: "Ada" },
  { type: "removed", reason: "waiting-rejected", byId: "p1", byName: "Ada" },
  { type: "error", code: "room-locked", message: "Meeting is locked" },
  { type: "error", code: "permission-denied", message: "No" },
];

function expectClientRejected(value: unknown): void {
  expect(parseClientMessage(value)).toEqual({ ok: false });
}

function expectServerRejected(value: unknown): void {
  expect(parseServerMessage(value)).toEqual({ ok: false });
}

describe("protocol constants", () => {
  it("exposes the documented limits, roles, actions, and reasons", () => {
    expect(MAX_NAME_LENGTH).toBe(40);
    expect(MAX_CHAT_LENGTH).toBe(2000);
    expect(MAX_MESSAGE_BYTES).toBe(64 * 1024);
    expect(WS_MAX_PAYLOAD_BYTES).toBe(256 * 1024);
    expect(ROLES).toEqual(["host", "co-host", "participant"]);
    expect(MODERATION_ACTIONS).toEqual([
      "mute",
      "ask-unmute",
      "camera-off",
      "ask-camera-on",
      "chat-blocked",
      "chat-unblocked",
    ]);
    expect(REMOVED_REASONS).toEqual(["kicked", "meeting-ended", "waiting-rejected"]);
  });

  it("exposes the documented close codes", () => {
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

  it("exposes the documented error codes", () => {
    expect(ERROR_CODES).toEqual([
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
  });

  it("checks the 64 KiB application message limit at the boundary", () => {
    expect(isMessageTooLarge(0)).toBe(false);
    expect(isMessageTooLarge(1024)).toBe(false);
    expect(isMessageTooLarge(MAX_MESSAGE_BYTES)).toBe(false);
    expect(isMessageTooLarge(MAX_MESSAGE_BYTES + 1)).toBe(true);
  });
});

describe("client -> server messages", () => {
  it.each(validClientMessages)("accepts valid $type", (message) => {
    const result = parseClientMessage(message);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.message).toEqual(message);
  });

  const invalidClientMessages: Array<[string, unknown]> = [
    ["null", null],
    ["string", "join"],
    ["array", []],
    ["unknown type", { type: "dance" }],
    ["obsolete peer-joined", { type: "peer-joined" }],
    ["missing type", { roomId: "x", name: "Ada" }],
    ["join without roomId", { type: "join", name: "Ada" }],
    ["join without name", { type: "join", roomId: "x" }],
    ["join with empty roomId", { type: "join", roomId: "", name: "Ada" }],
    ["join with non-string roomId", { type: "join", roomId: 5, name: "Ada" }],
    ["join with non-string name", { type: "join", roomId: "x", name: 42 }],
    ["join with empty hostToken", { type: "join", roomId: "x", name: "Ada", hostToken: "" }],
    ["join with numeric hostToken", { type: "join", roomId: "x", name: "Ada", hostToken: 7 }],
    ["offer without to", { type: "offer", sdp: "v=0" }],
    ["offer with empty to", { type: "offer", to: "", sdp: "v=0" }],
    ["offer without sdp", { type: "offer", to: "p2" }],
    ["offer with non-string sdp", { type: "offer", to: "p2", sdp: { type: "offer" } }],
    ["answer without to", { type: "answer", sdp: "v=0" }],
    ["answer without sdp", { type: "answer", to: "p1" }],
    ["answer with numeric sdp", { type: "answer", to: "p1", sdp: 1 }],
    ["restart-request without to", { type: "restart-request" }],
    ["restart-request with numeric to", { type: "restart-request", to: 2 }],
    ["ice-candidate without to", { type: "ice-candidate", candidate }],
    ["ice-candidate without candidate", { type: "ice-candidate", to: "p2" }],
    ["ice-candidate with string payload", { type: "ice-candidate", to: "p2", candidate: "candidate:1" }],
    ["ice-candidate without sdpMid", { type: "ice-candidate", to: "p2", candidate: { candidate: "c", sdpMLineIndex: 0 } }],
    ["ice-candidate without sdpMLineIndex", { type: "ice-candidate", to: "p2", candidate: { candidate: "c", sdpMid: "0" } }],
    ["ice-candidate with fractional sdpMLineIndex", { type: "ice-candidate", to: "p2", candidate: { candidate: "c", sdpMid: "0", sdpMLineIndex: 0.5 } }],
    ["ice-candidate with negative sdpMLineIndex", { type: "ice-candidate", to: "p2", candidate: { candidate: "c", sdpMid: "0", sdpMLineIndex: -1 } }],
    ["ice-candidate without candidate text", { type: "ice-candidate", to: "p2", candidate: { sdpMid: "0", sdpMLineIndex: 0 } }],
    ["ice-candidate with numeric usernameFragment", { type: "ice-candidate", to: "p2", candidate: { candidate: "c", sdpMid: "0", sdpMLineIndex: 0, usernameFragment: 7 } }],
    ["media-state without audioEnabled", { type: "media-state", videoEnabled: true }],
    ["media-state without videoEnabled", { type: "media-state", audioEnabled: true }],
    ["media-state with string flag", { type: "media-state", audioEnabled: "yes", videoEnabled: true }],
    ["chat without text", { type: "chat" }],
    ["chat with numeric text", { type: "chat", text: 5 }],
    ["participant-mute without target", { type: "participant-mute" }],
    ["participant-mute with empty target", { type: "participant-mute", participantId: "" }],
    ["participant-ask-unmute without target", { type: "participant-ask-unmute" }],
    ["participant-camera-off without target", { type: "participant-camera-off" }],
    ["participant-ask-camera-on without target", { type: "participant-ask-camera-on" }],
    ["set-cohost without target", { type: "set-cohost", enabled: true }],
    ["set-cohost without enabled", { type: "set-cohost", participantId: "p2" }],
    ["set-cohost with string enabled", { type: "set-cohost", participantId: "p2", enabled: "yes" }],
    ["participant-chat-block without target", { type: "participant-chat-block", blocked: true }],
    ["participant-chat-block without blocked", { type: "participant-chat-block", participantId: "p2" }],
    ["participant-chat-block with numeric blocked", { type: "participant-chat-block", participantId: "p2", blocked: 1 }],
    ["kick without target", { type: "kick" }],
    ["kick with numeric target", { type: "kick", participantId: 2 }],
    ["lock without locked", { type: "lock" }],
    ["lock with string locked", { type: "lock", locked: "true" }],
    ["waiting-room without enabled", { type: "waiting-room" }],
    ["waiting-room with numeric enabled", { type: "waiting-room", enabled: 1 }],
    ["admit without waitingId", { type: "admit" }],
    ["admit with empty waitingId", { type: "admit", waitingId: "" }],
    ["reject without waitingId", { type: "reject" }],
    ["reject with numeric waitingId", { type: "reject", waitingId: 7 }],
    ["chat-enabled without enabled", { type: "chat-enabled" }],
    ["chat-enabled with string enabled", { type: "chat-enabled", enabled: "off" }],
    ["leave with wrong type value", { type: "left" }],
    ["restart-request with wrong literal", { type: "restart", to: "p2" }],
  ];

  it.each(invalidClientMessages)("rejects invalid payload: %s", (_label, value) => {
    expectClientRejected(value);
  });

  it("strips unknown keys instead of rejecting them", () => {
    const result = parseClientMessage({ type: "leave", extra: "ignored", nested: { a: 1 } });
    expect(result).toEqual({ ok: true, message: { type: "leave" } });
  });

  it("ignores client-supplied role and host fields", () => {
    const result = parseClientMessage({
      type: "join",
      roomId: ROOM_ID,
      name: "Ada",
      role: "host",
      isHost: true,
      host: true,
    });
    expect(result).toEqual({
      ok: true,
      message: { type: "join", roomId: ROOM_ID, name: "Ada" },
    });
  });

  it("strips unknown keys from moderation commands too", () => {
    const result = parseClientMessage({
      type: "kick",
      participantId: "p2",
      role: "host",
      extra: true,
    });
    expect(result).toEqual({ ok: true, message: { type: "kick", participantId: "p2" } });
  });
});

describe("server -> client messages", () => {
  it.each(validServerMessages)("accepts valid $type", (message) => {
    const result = parseServerMessage(message);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.message).toEqual(message);
  });

  const validPeer = {
    id: "p1",
    name: "Ada",
    role: "host",
    mediaState: { audioEnabled: true, videoEnabled: true },
    audioLocked: false,
    videoLocked: false,
    chatBlocked: false,
  };
  const validSelf = { id: "p1", name: "Ada", role: "host" };

  const invalidServerMessages: Array<[string, unknown]> = [
    ["unknown type", { type: "hello" }],
    ["obsolete peer-joined", { type: "peer-joined", peer: validPeer }],
    ["obsolete peer-left", { type: "peer-left", peerId: "p2" }],
    ["obsolete media-state relay", { type: "media-state", from: "p1", audioEnabled: true, videoEnabled: true }],
    ["joined without self", { type: "joined", roomId: "r", participants: [], settings, waiting: [] }],
    ["joined without participants", { type: "joined", roomId: "r", self: validSelf, settings, waiting: [] }],
    ["joined without settings", { type: "joined", roomId: "r", self: validSelf, participants: [], waiting: [] }],
    ["joined without waiting", { type: "joined", roomId: "r", self: validSelf, participants: [], settings }],
    ["joined with unknown self role", { type: "joined", roomId: "r", self: { ...validSelf, role: "admin" }, participants: [], settings, waiting: [] }],
    ["joined with legacy self without role", { type: "joined", roomId: "r", self: { id: "p1", name: "Ada" }, participants: [], settings, waiting: [] }],
    ["joined with malformed participant", { type: "joined", roomId: "r", self: validSelf, participants: [{ id: "p1", name: "Ada", role: "host", mediaState: { audioEnabled: true, videoEnabled: true } }], settings, waiting: [] }],
    ["joined with participant missing lock flag", { type: "joined", roomId: "r", self: validSelf, participants: [{ ...validPeer, audioLocked: undefined }], settings, waiting: [] }],
    ["joined with unknown participant role", { type: "joined", roomId: "r", self: validSelf, participants: [{ ...validPeer, role: "owner" }], settings, waiting: [] }],
    ["joined with malformed settings", { type: "joined", roomId: "r", self: validSelf, participants: [], settings: { locked: false }, waiting: [] }],
    ["joined with malformed waiting entry", { type: "joined", roomId: "r", self: validSelf, participants: [], settings, waiting: [{ id: "w1" }] }],
    ["room-state without self", { type: "room-state", participants: [], settings, waiting: [] }],
    ["room-state without settings", { type: "room-state", self: validSelf, participants: [], waiting: [] }],
    ["room-state with malformed participant", { type: "room-state", self: validSelf, participants: [{ id: "p1", name: "Ada" }], settings, waiting: [] }],
    ["waiting without roomId", { type: "waiting", self: { id: "w1", name: "Linus" } }],
    ["waiting without self", { type: "waiting", roomId: "r" }],
    ["waiting with malformed self", { type: "waiting", roomId: "r", self: { id: "w1" } }],
    ["offer without from", { type: "offer", sdp: "v=0" }],
    ["offer without sdp", { type: "offer", from: "p1" }],
    ["answer with numeric sdp", { type: "answer", from: "p1", sdp: 0 }],
    ["ice-candidate without from", { type: "ice-candidate", candidate }],
    ["ice-candidate with malformed candidate", { type: "ice-candidate", from: "p1", candidate: { candidate: "c" } }],
    ["restart-request without from", { type: "restart-request" }],
    ["chat without message", { type: "chat" }],
    ["chat with string message", { type: "chat", message: "hi" }],
    ["chat without id", { type: "chat", message: { ...chatMessage, id: undefined } }],
    ["chat without from", { type: "chat", message: { ...chatMessage, from: undefined } }],
    ["chat without name", { type: "chat", message: { ...chatMessage, name: undefined } }],
    ["chat without text", { type: "chat", message: { ...chatMessage, text: undefined } }],
    ["chat with string sentAt", { type: "chat", message: { ...chatMessage, sentAt: "now" } }],
    ["moderation with unknown action", { type: "moderation", action: "explode", byName: "Ada" }],
    ["moderation with obsolete action", { type: "moderation", action: "camera-on", byName: "Ada" }],
    ["moderation without action", { type: "moderation", byName: "Ada" }],
    ["moderation without byName", { type: "moderation", action: "mute" }],
    ["moderation with numeric message", { type: "moderation", action: "mute", byName: "Ada", message: 5 }],
    ["removed with unknown reason", { type: "removed", reason: "banned", byId: "p1", byName: "Ada" }],
    ["removed without reason", { type: "removed", byId: "p1", byName: "Ada" }],
    ["removed without byId", { type: "removed", reason: "kicked", byName: "Ada" }],
    ["removed without byName", { type: "removed", reason: "kicked", byId: "p1" }],
    ["error with obsolete no-peer code", { type: "error", code: "no-peer", message: "nope" }],
    ["error with unknown code", { type: "error", code: "too-many-requests", message: "nope" }],
    ["error without message", { type: "error", code: "room-full" }],
    ["error without code", { type: "error", message: "nope" }],
  ];

  it.each(invalidServerMessages)("rejects invalid payload: %s", (_label, value) => {
    expectServerRejected(value);
  });

  it("strips unknown keys from server messages", () => {
    const result = parseServerMessage({
      type: "offer",
      from: "p1",
      to: "p2",
      sdp: "v=0",
      extra: true,
    });
    expect(result).toEqual({ ok: true, message: { type: "offer", from: "p1", sdp: "v=0" } });
  });
});
