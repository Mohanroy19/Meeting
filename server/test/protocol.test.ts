import { describe, expect, it } from "vitest";
import {
  CLOSE_CODES,
  ERROR_CODES,
  MAX_MESSAGE_BYTES,
  MAX_NAME_LENGTH,
  WS_MAX_PAYLOAD_BYTES,
  isMessageTooLarge,
  parseClientMessage,
  parseServerMessage,
  type ClientMessage,
  type ServerMessage,
} from "../src/protocol.js";

const validClientMessages: ClientMessage[] = [
  { type: "join", roomId: "AAAAAAAAAAAAAAAAAAAAAA", name: "Ada" },
  { type: "leave" },
  { type: "offer", sdp: "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n" },
  { type: "answer", sdp: "v=0\r\no=- 3 4 IN IP4 127.0.0.1\r\n" },
  { type: "ice-candidate", candidate: { candidate: "candidate:1 1 udp 1 192.0.2.1 5000 typ host", sdpMid: "0", sdpMLineIndex: 0 } },
  { type: "ice-candidate", candidate: { candidate: "candidate:2 1 udp 1 192.0.2.1 5001 typ host", sdpMid: null, sdpMLineIndex: null, usernameFragment: null } },
  { type: "media-state", audioEnabled: true, videoEnabled: false },
  { type: "restart-request" },
];

const validServerMessages: ServerMessage[] = [
  {
    type: "joined",
    roomId: "AAAAAAAAAAAAAAAAAAAAAA",
    self: { id: "p1", name: "Ada" },
    peer: null,
  },
  {
    type: "joined",
    roomId: "AAAAAAAAAAAAAAAAAAAAAA",
    self: { id: "p2", name: "Grace" },
    peer: { id: "p1", name: "Ada", mediaState: { audioEnabled: true, videoEnabled: false } },
  },
  {
    type: "peer-joined",
    peer: { id: "p2", name: "Grace", mediaState: { audioEnabled: true, videoEnabled: true } },
  },
  { type: "peer-left", peerId: "p2" },
  { type: "offer", from: "p1", sdp: "v=0 offer" },
  { type: "answer", from: "p2", sdp: "v=0 answer" },
  {
    type: "ice-candidate",
    from: "p1",
    candidate: { candidate: "candidate:1", sdpMid: "0", sdpMLineIndex: 0, usernameFragment: "abcd" },
  },
  { type: "media-state", from: "p2", audioEnabled: false, videoEnabled: true },
  { type: "restart-request", from: "p2" },
  { type: "error", code: "room-full", message: "Meeting is full" },
];

function expectClientRejected(value: unknown): void {
  expect(parseClientMessage(value)).toEqual({ ok: false });
}

function expectServerRejected(value: unknown): void {
  expect(parseServerMessage(value)).toEqual({ ok: false });
}

describe("protocol constants", () => {
  it("exposes the documented limits, close codes, and error codes", () => {
    expect(MAX_NAME_LENGTH).toBe(40);
    expect(MAX_MESSAGE_BYTES).toBe(64 * 1024);
    expect(WS_MAX_PAYLOAD_BYTES).toBe(256 * 1024);
    expect(CLOSE_CODES).toEqual({
      INVALID_FIRST_MESSAGE: 4000,
      ROOM_NOT_FOUND: 4001,
      ROOM_FULL: 4002,
      INVALID_NAME: 4003,
    });
    expect(ERROR_CODES).toEqual([
      "room-not-found",
      "room-full",
      "invalid-name",
      "not-joined",
      "no-peer",
      "invalid-message",
      "message-too-large",
    ]);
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
    ["missing type", { roomId: "x", name: "Ada" }],
    ["join without roomId", { type: "join", name: "Ada" }],
    ["join without name", { type: "join", roomId: "x" }],
    ["join with empty roomId", { type: "join", roomId: "", name: "Ada" }],
    ["join with non-string roomId", { type: "join", roomId: 5, name: "Ada" }],
    ["join with non-string name", { type: "join", roomId: "x", name: 42 }],
    ["offer without sdp", { type: "offer" }],
    ["offer with non-string sdp", { type: "offer", sdp: { type: "offer" } }],
    ["answer without sdp", { type: "answer" }],
    ["answer with numeric sdp", { type: "answer", sdp: 1 }],
    ["ice-candidate without candidate", { type: "ice-candidate" }],
    ["ice-candidate with string payload", { type: "ice-candidate", candidate: "candidate:1" }],
    ["ice-candidate without sdpMid", { type: "ice-candidate", candidate: { candidate: "c", sdpMLineIndex: 0 } }],
    ["ice-candidate without sdpMLineIndex", { type: "ice-candidate", candidate: { candidate: "c", sdpMid: "0" } }],
    ["ice-candidate with fractional sdpMLineIndex", { type: "ice-candidate", candidate: { candidate: "c", sdpMid: "0", sdpMLineIndex: 0.5 } }],
    ["ice-candidate with negative sdpMLineIndex", { type: "ice-candidate", candidate: { candidate: "c", sdpMid: "0", sdpMLineIndex: -1 } }],
    ["ice-candidate without candidate text", { type: "ice-candidate", candidate: { sdpMid: "0", sdpMLineIndex: 0 } }],
    ["ice-candidate with numeric usernameFragment", { type: "ice-candidate", candidate: { candidate: "c", sdpMid: "0", sdpMLineIndex: 0, usernameFragment: 7 } }],
    ["media-state without audioEnabled", { type: "media-state", videoEnabled: true }],
    ["media-state without videoEnabled", { type: "media-state", audioEnabled: true }],
    ["media-state with string flag", { type: "media-state", audioEnabled: "yes", videoEnabled: true }],
    ["leave with wrong type value", { type: "left" }],
    ["restart-request with wrong literal", { type: "restart" }],
  ];

  it.each(invalidClientMessages)("rejects invalid payload: %s", (_label, value) => {
    expectClientRejected(value);
  });

  it("strips unknown keys instead of rejecting them", () => {
    const result = parseClientMessage({ type: "leave", extra: "ignored", nested: { a: 1 } });
    expect(result).toEqual({ ok: true, message: { type: "leave" } });
  });
});

describe("server -> client messages", () => {
  it.each(validServerMessages)("accepts valid $type", (message) => {
    const result = parseServerMessage(message);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.message).toEqual(message);
  });

  const invalidServerMessages: Array<[string, unknown]> = [
    ["unknown type", { type: "hello" }],
    ["joined without self", { type: "joined", roomId: "r", peer: null }],
    ["joined without peer field", { type: "joined", roomId: "r", self: { id: "p1", name: "Ada" } }],
    ["joined with malformed peer", { type: "joined", roomId: "r", self: { id: "p1", name: "Ada" }, peer: { id: "p2", name: "Grace" } }],
    ["joined with peer state missing flag", { type: "joined", roomId: "r", self: { id: "p1", name: "Ada" }, peer: { id: "p2", name: "Grace", mediaState: { audioEnabled: true } } }],
    ["peer-joined without peer", { type: "peer-joined" }],
    ["peer-joined with peer missing mediaState", { type: "peer-joined", peer: { id: "p2", name: "Grace" } }],
    ["peer-left without peerId", { type: "peer-left" }],
    ["peer-left with numeric peerId", { type: "peer-left", peerId: 2 }],
    ["offer without from", { type: "offer", sdp: "v=0" }],
    ["offer without sdp", { type: "offer", from: "p1" }],
    ["answer with numeric sdp", { type: "answer", from: "p1", sdp: 0 }],
    ["ice-candidate without from", { type: "ice-candidate", candidate: { candidate: "c", sdpMid: "0", sdpMLineIndex: 0 } }],
    ["ice-candidate with malformed candidate", { type: "ice-candidate", from: "p1", candidate: { candidate: "c" } }],
    ["media-state without from", { type: "media-state", audioEnabled: true, videoEnabled: true }],
    ["media-state without videoEnabled", { type: "media-state", from: "p1", audioEnabled: true }],
    ["restart-request without from", { type: "restart-request" }],
    ["error with unknown code", { type: "error", code: "too-many-requests", message: "nope" }],
    ["error without message", { type: "error", code: "room-full" }],
    ["error without code", { type: "error", message: "nope" }],
  ];

  it.each(invalidServerMessages)("rejects invalid payload: %s", (_label, value) => {
    expectServerRejected(value);
  });
});
