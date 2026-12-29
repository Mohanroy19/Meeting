import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HOST_TOKEN_STORAGE_PREFIX,
  clearHostToken,
  hostTokenKey,
  loadHostToken,
  saveHostToken,
} from "../src/lib/hostToken";

const ROOM_ID = "AbCdEfGhIjKlMnOpQrStUv";

beforeEach(() => {
  window.sessionStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("hostToken storage", () => {
  it("uses the meeting:hostToken:<roomId> sessionStorage key", () => {
    expect(hostTokenKey(ROOM_ID)).toBe(`${HOST_TOKEN_STORAGE_PREFIX}${ROOM_ID}`);
    expect(hostTokenKey(ROOM_ID)).toBe(`meeting:hostToken:${ROOM_ID}`);
  });

  it("saves, reads, and clears a token for the room", () => {
    expect(loadHostToken(ROOM_ID)).toBeNull();

    saveHostToken(ROOM_ID, "secret-token");
    expect(window.sessionStorage.getItem(`meeting:hostToken:${ROOM_ID}`)).toBe("secret-token");
    expect(loadHostToken(ROOM_ID)).toBe("secret-token");

    // Tokens are scoped per room.
    expect(loadHostToken("OtherRoom0000000000000000")).toBeNull();

    clearHostToken(ROOM_ID);
    expect(loadHostToken(ROOM_ID)).toBeNull();
    expect(window.sessionStorage.getItem(`meeting:hostToken:${ROOM_ID}`)).toBeNull();
  });

  it("ignores empty tokens and empty stored values", () => {
    saveHostToken(ROOM_ID, "");
    expect(window.sessionStorage.getItem(hostTokenKey(ROOM_ID))).toBeNull();

    window.sessionStorage.setItem(hostTokenKey(ROOM_ID), "");
    expect(loadHostToken(ROOM_ID)).toBeNull();
  });

  it("tolerates setItem throwing (quota exceeded)", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("QuotaExceededError");
    });
    expect(() => saveHostToken(ROOM_ID, "secret")).not.toThrow();
    expect(loadHostToken(ROOM_ID)).toBeNull();
  });

  it("tolerates getItem/removeItem throwing", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("SecurityError");
    });
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new DOMException("SecurityError");
    });
    expect(loadHostToken(ROOM_ID)).toBeNull();
    expect(() => clearHostToken(ROOM_ID)).not.toThrow();
  });

  it("tolerates an unavailable sessionStorage getter", () => {
    const spy = vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => {
      throw new DOMException("SecurityError");
    });
    expect(loadHostToken(ROOM_ID)).toBeNull();
    expect(() => saveHostToken(ROOM_ID, "secret")).not.toThrow();
    expect(() => clearHostToken(ROOM_ID)).not.toThrow();
    spy.mockRestore();
  });
});
