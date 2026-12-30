import { describe, expect, it } from "vitest";
import {
  EMPTY_ROOM_INPUT_MESSAGE,
  FOREIGN_LINK_MESSAGE,
  INVALID_ROOM_CODE_MESSAGE,
  isValidRoomId,
  parseRoomInput,
  roomPath,
  roomShareUrl,
} from "../src/lib/roomLink";

const ROOM_ID = "AbCdEfGhIjKlMnOpQrStUv"; // 22 URL-safe characters, like a server-issued ID
const OTHER_ROOM_ID = "ZyXwVuTsRqPoNmLkJiHgFe";

describe("room ID validation", () => {
  it("accepts 16–64 URL-safe characters and nothing else", () => {
    expect(isValidRoomId("a".repeat(16))).toBe(true);
    expect(isValidRoomId("a".repeat(64))).toBe(true);
    expect(isValidRoomId("a".repeat(15))).toBe(false);
    expect(isValidRoomId("a".repeat(65))).toBe(false);
    expect(isValidRoomId(ROOM_ID)).toBe(true);
    expect(isValidRoomId("_-Az09")).toBe(false); // too short
    expect(isValidRoomId("AbCdEfGhIjKlMnOpQrStU.")).toBe(false);
    expect(isValidRoomId("AbCdEfGhIjKlMnOpQrStU ")).toBe(false);
    expect(isValidRoomId("")).toBe(false);
  });
});

describe("parseRoomInput", () => {
  it("accepts a full room link", () => {
    expect(parseRoomInput(`https://meet.example.com/room/${ROOM_ID}`)).toEqual({
      ok: true,
      roomId: ROOM_ID,
    });
    expect(parseRoomInput(`http://localhost:5173/room/${ROOM_ID}`)).toEqual({
      ok: true,
      roomId: ROOM_ID,
    });
    expect(parseRoomInput(`  https://meet.example.com/room/${ROOM_ID}  `)).toEqual({
      ok: true,
      roomId: ROOM_ID,
    });
  });

  it("accepts a full link with a trailing slash, query string, or hash", () => {
    expect(parseRoomInput(`https://meet.example.com/room/${ROOM_ID}/`)).toEqual({
      ok: true,
      roomId: ROOM_ID,
    });
    expect(parseRoomInput(`https://meet.example.com/room/${ROOM_ID}?utm_source=chat`)).toEqual({
      ok: true,
      roomId: ROOM_ID,
    });
    expect(parseRoomInput(`https://meet.example.com/room/${ROOM_ID}/?a=1#top`)).toEqual({
      ok: true,
      roomId: ROOM_ID,
    });
  });

  it("decodes a percent-encoded room segment", () => {
    expect(parseRoomInput("https://meet.example.com/room/%41bCdEfGhIjKlMnOpQrStUv")).toEqual({
      ok: true,
      roomId: ROOM_ID,
    });
  });

  it("accepts a root-relative room path", () => {
    expect(parseRoomInput(`/room/${ROOM_ID}`)).toEqual({ ok: true, roomId: ROOM_ID });
    expect(parseRoomInput(`/room/${ROOM_ID}/?x=1#y`)).toEqual({ ok: true, roomId: ROOM_ID });
    expect(parseRoomInput(`/room/${ROOM_ID}/extra`)).toEqual({
      ok: false,
      message: FOREIGN_LINK_MESSAGE,
    });
    expect(parseRoomInput("/other/path")).toEqual({ ok: false, message: FOREIGN_LINK_MESSAGE });
  });

  it("accepts a bare room code", () => {
    expect(parseRoomInput(ROOM_ID)).toEqual({ ok: true, roomId: ROOM_ID });
    expect(parseRoomInput(`  ${ROOM_ID}  `)).toEqual({ ok: true, roomId: ROOM_ID });
    expect(parseRoomInput(OTHER_ROOM_ID)).toEqual({ ok: true, roomId: OTHER_ROOM_ID });
    expect(parseRoomInput("a".repeat(16))).toEqual({ ok: true, roomId: "a".repeat(16) });
    expect(parseRoomInput("a".repeat(64))).toEqual({ ok: true, roomId: "a".repeat(64) });
  });

  it("rejects empty input with a prompt message", () => {
    expect(parseRoomInput("")).toEqual({ ok: false, message: EMPTY_ROOM_INPUT_MESSAGE });
    expect(parseRoomInput("   \t\n ")).toEqual({ ok: false, message: EMPTY_ROOM_INPUT_MESSAGE });
  });

  it.each([
    ["a foreign meeting URL", "https://zoom.us/j/12345678901"],
    ["a room link on a different path", `https://meet.example.com/meeting/${ROOM_ID}`],
    ["a room link with extra path segments", `https://meet.example.com/room/${ROOM_ID}/extra`],
    ["a room link without an ID", "https://meet.example.com/room/"],
    ["a non-http scheme", `ftp://meet.example.com/room/${ROOM_ID}`],
    ["a javascript URL", "javascript:alert(1)"],
    ["a mailto address", `mailto:${ROOM_ID}@example.com`],
    ["a malformed URL", "https://exa mple.com/room/x"],
  ])("rejects %s as a foreign link", (_label, input) => {
    expect(parseRoomInput(input)).toEqual({ ok: false, message: FOREIGN_LINK_MESSAGE });
  });

  it.each([
    ["a short bare code", "abc123"],
    ["a 15-character code", "a".repeat(15)],
    ["a 65-character code", "a".repeat(65)],
    ["a code with dots", "AbCdEf.GhIjKl.MnOpQr"],
    ["a phrase", "join my meeting please"],
    ["a URL with a too-short code", "https://meet.example.com/room/short-code"],
    ["a URL with invalid characters in the code", "https://meet.example.com/room/abc%20defghijklmnopqrstuv"],
    ["a URL with malformed percent-encoding", "https://meet.example.com/room/%E0%A4%A"],
    ["a bare code with invalid percent-encoding", "AbCdEfGhIjKlMnOpQrSt%ZZ"],
  ])("rejects %s as an invalid room code", (_label, input) => {
    expect(parseRoomInput(input)).toEqual({ ok: false, message: INVALID_ROOM_CODE_MESSAGE });
  });
});

describe("room link helpers", () => {
  it("builds the app path for a room", () => {
    expect(roomPath(ROOM_ID)).toBe(`/room/${ROOM_ID}`);
    expect(roomPath("a/b")).toBe("/room/a%2Fb");
  });

  it("builds an absolute share link ending in /room/<roomId>", () => {
    expect(roomShareUrl(ROOM_ID, "https://meet.example.com")).toBe(
      `https://meet.example.com/room/${ROOM_ID}`,
    );
    expect(roomShareUrl(ROOM_ID, "https://meet.example.com///")).toBe(
      `https://meet.example.com/room/${ROOM_ID}`,
    );
    expect(roomShareUrl(ROOM_ID, "http://localhost:5173")).toBe(
      `http://localhost:5173/room/${ROOM_ID}`,
    );
    expect(roomShareUrl(ROOM_ID)).toBe(`${window.location.origin}/room/${ROOM_ID}`);
  });

  it("builds the share link from a non-default deployed origin (no localhost)", () => {
    const deployed = roomShareUrl(ROOM_ID, "https://meeting.example.com:8443");
    expect(deployed).toBe(`https://meeting.example.com:8443/room/${ROOM_ID}`);
    expect(deployed).not.toContain("localhost");
    expect(deployed.endsWith(`/room/${ROOM_ID}`)).toBe(true);
  });
});
