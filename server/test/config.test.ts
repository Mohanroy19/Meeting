import { describe, expect, it } from "vitest";
import {
  ConfigError,
  isOriginAllowed,
  loadConfig,
  staticauthIceServer,
  toIceServers,
} from "../src/config.js";

describe("loadConfig", () => {
  it("uses documented defaults when the environment is empty", () => {
    expect(loadConfig({})).toEqual({
      port: 3001,
      allowedOrigins: ["http://localhost:5173"],
      roomGraceMs: 600_000,
      maxRooms: 5000,
      roomCreateLimitPerMinute: 60,
      maxParticipants: null,
      stunUrls: ["stun:stun.l.google.com:19302"],
      turn: null,
      meteredTurn: null,
      publicTurnFallback: true,
      heartbeatIntervalMs: 10_000,
    });
  });

  it("parses overrides, normalizes origins, and enables TURN when fully configured", () => {
    const config = loadConfig({
      PORT: "8080",
      ALLOWED_ORIGINS: "https://meet.example.com/, https://admin.example.com",
      ROOM_GRACE_MS: "120000",
      MAX_ROOMS: "50",
      ROOM_CREATE_LIMIT_PER_MINUTE: "10",
      MAX_PARTICIPANTS: "8",
      STUN_URLS: "stun:a.example.com:3478, stuns:b.example.com:5349",
      TURN_URLS: "turn:turn.example.com:3478, turns:turn.example.com:5349",
      TURN_USERNAME: "alice",
      TURN_CREDENTIAL: "s3cret",
    });

    expect(config).toEqual({
      port: 8080,
      allowedOrigins: ["https://meet.example.com", "https://admin.example.com"],
      roomGraceMs: 120000,
      maxRooms: 50,
      roomCreateLimitPerMinute: 10,
      maxParticipants: 8,
      stunUrls: ["stun:a.example.com:3478", "stuns:b.example.com:5349"],
      turn: {
        urls: ["turn:turn.example.com:3478", "turns:turn.example.com:5349"],
        username: "alice",
        credential: "s3cret",
      },
      meteredTurn: null,
      publicTurnFallback: true,
      heartbeatIntervalMs: 10_000,
    });
  });

  it("treats empty strings as unset and deduplicates origins", () => {
    const config = loadConfig({
      PORT: "  ",
      ALLOWED_ORIGINS: "http://localhost:5173, http://localhost:5173/",
      TURN_URLS: "",
      TURN_USERNAME: "",
      TURN_CREDENTIAL: "",
      MAX_ROOMS: "1",
    });
    expect(config.port).toBe(3001);
    expect(config.allowedOrigins).toEqual(["http://localhost:5173"]);
    expect(config.turn).toBeNull();
    expect(config.maxRooms).toBe(1);
  });

  it("allows port 0 for ephemeral listeners", () => {
    expect(loadConfig({ PORT: "0" }).port).toBe(0);
  });

  describe("optional MAX_PARTICIPANTS cap", () => {
    it.each([
      ["unset", {}, null],
      ["empty", { MAX_PARTICIPANTS: "" }, null],
      ["whitespace only", { MAX_PARTICIPANTS: "   " }, null],
      ["zero", { MAX_PARTICIPANTS: "0" }, null],
      ["padded zero", { MAX_PARTICIPANTS: " 0 " }, null],
      ["minimum cap", { MAX_PARTICIPANTS: "2" }, 2],
      ["typical cap", { MAX_PARTICIPANTS: "12" }, 12],
      ["padded cap", { MAX_PARTICIPANTS: " 25 " }, 25],
      ["maximum cap", { MAX_PARTICIPANTS: "10000" }, 10000],
    ])("parses %s", (_label, env, expected) => {
      expect(loadConfig(env).maxParticipants).toBe(expected);
    });

    it.each([
      ["one", { MAX_PARTICIPANTS: "1" }, /MAX_PARTICIPANTS must be 0 \(unlimited\) or an integer between 2 and 10000/],
      ["negative", { MAX_PARTICIPANTS: "-3" }, /MAX_PARTICIPANTS must be an integer/],
      ["negative zero-like", { MAX_PARTICIPANTS: "-0" }, /MAX_PARTICIPANTS must be an integer/],
      ["non-numeric", { MAX_PARTICIPANTS: "lots" }, /MAX_PARTICIPANTS must be an integer/],
      ["float", { MAX_PARTICIPANTS: "2.5" }, /MAX_PARTICIPANTS must be an integer/],
      ["too large", { MAX_PARTICIPANTS: "10001" }, /MAX_PARTICIPANTS must be 0 \(unlimited\) or an integer between 2 and 10000/],
    ])("rejects invalid input: %s", (_label, env, pattern) => {
      expect(() => loadConfig(env)).toThrow(ConfigError);
      expect(() => loadConfig(env)).toThrow(pattern);
    });
  });

  describe("TURN configuration", () => {
    it.each([
      ["TURN_URLS only", { TURN_URLS: "turn:turn.example.com:3478" }],
      ["TURN_URLS and username without credential", { TURN_URLS: "turn:t:3478", TURN_USERNAME: "u" }],
      ["username and credential without URLs", { TURN_USERNAME: "u", TURN_CREDENTIAL: "c" }],
      ["credential only", { TURN_CREDENTIAL: "c" }],
    ])("rejects partial configuration: %s", (_label, env) => {
      expect(() => loadConfig(env)).toThrow(ConfigError);
      expect(() => loadConfig(env)).toThrow(/TURN is partially configured/);
    });

    it("rejects TURN URLs with a non-TURN scheme", () => {
      expect(() =>
        loadConfig({
          TURN_URLS: "http://turn.example.com",
          TURN_USERNAME: "u",
          TURN_CREDENTIAL: "c",
        }),
      ).toThrow(/TURN_URLS entry/);
    });
  });

  describe("Metered TURN configuration", () => {
    it("parses API key and app name when both are set", () => {
      const config = loadConfig({
        METERED_TURN_API_KEY: "key-123",
        METERED_TURN_APP_NAME: "my-meeting-app",
      });
      expect(config.meteredTurn).toEqual({ apiKey: "key-123", appName: "my-meeting-app" });
    });

    it.each([
      ["api key only", { METERED_TURN_API_KEY: "key-123" }],
      ["app name only", { METERED_TURN_APP_NAME: "my-meeting-app" }],
    ])("rejects partial configuration: %s", (_label, env) => {
      expect(() => loadConfig(env)).toThrow(ConfigError);
      expect(() => loadConfig(env)).toThrow(/Metered TURN is partially configured/);
    });

    it("rejects an app name that is not a subdomain", () => {
      expect(() =>
        loadConfig({ METERED_TURN_API_KEY: "k", METERED_TURN_APP_NAME: "bad.name/x" }),
      ).toThrow(/METERED_TURN_APP_NAME/);
    });
  });

  it.each([
    ["PORT non-numeric", { PORT: "abc" }, /PORT must be an integer/],
    ["PORT negative", { PORT: "-1" }, /PORT must be an integer/],
    ["PORT out of range", { PORT: "70000" }, /PORT must be between/],
    ["ROOM_GRACE_MS zero", { ROOM_GRACE_MS: "0" }, /ROOM_GRACE_MS must be between/],
    ["ROOM_GRACE_MS non-numeric", { ROOM_GRACE_MS: "soon" }, /ROOM_GRACE_MS must be an integer/],
    ["ROOM_GRACE_MS above timer max", { ROOM_GRACE_MS: "3000000000" }, /ROOM_GRACE_MS must be between/],
    ["MAX_ROOMS zero", { MAX_ROOMS: "0" }, /MAX_ROOMS must be between/],
    ["MAX_ROOMS float", { MAX_ROOMS: "1.5" }, /MAX_ROOMS must be an integer/],
    [
      "ROOM_CREATE_LIMIT_PER_MINUTE zero",
      { ROOM_CREATE_LIMIT_PER_MINUTE: "0" },
      /ROOM_CREATE_LIMIT_PER_MINUTE must be between/,
    ],
    ["ALLOWED_ORIGINS invalid URL", { ALLOWED_ORIGINS: "not a url" }, /is not a valid origin/],
    [
      "ALLOWED_ORIGINS with a path",
      { ALLOWED_ORIGINS: "https://example.com/meeting" },
      /must be an origin/,
    ],
    ["ALLOWED_ORIGINS only commas", { ALLOWED_ORIGINS: " , , " }, /ALLOWED_ORIGINS/],
    ["STUN_URLS wrong scheme", { STUN_URLS: "http://stun.example.com" }, /STUN_URLS entry/],
    ["STUN_URLS empty entries", { STUN_URLS: "," }, /STUN_URLS/],
  ])("fails fast on invalid input: %s", (_label, env, pattern) => {
    expect(() => loadConfig(env)).toThrow(ConfigError);
    expect(() => loadConfig(env)).toThrow(pattern);
  });
});

describe("wildcard origin patterns", () => {
  it("parses wildcard-subdomain patterns alongside exact origins", () => {
    const config = loadConfig({
      ALLOWED_ORIGINS: "https://*.vercel.app, http://localhost:5173",
    });
    expect(config.allowedOrigins).toEqual(["https://*.vercel.app", "http://localhost:5173"]);
  });

  it.each([
    ["empty suffix", "https://*."],
    ["single-label suffix", "https://*.com"],
    ["missing dot after asterisk", "https://*vercel.app"],
  ])("rejects invalid wildcard pattern: %s", (_label, value) => {
    expect(() => loadConfig({ ALLOWED_ORIGINS: value })).toThrow(ConfigError);
    expect(() => loadConfig({ ALLOWED_ORIGINS: value })).toThrow(/wildcard pattern/);
  });

  it("matches proper subdomains only, with scheme and port checks", () => {
    const allowed = ["https://*.vercel.app", "http://localhost:5173"];
    expect(isOriginAllowed("http://localhost:5173", allowed)).toBe(true);
    expect(isOriginAllowed("https://meeting-git-feature.vercel.app", allowed)).toBe(true);
    expect(isOriginAllowed("https://vercel.app", allowed)).toBe(false);
    expect(isOriginAllowed("http://meeting.vercel.app", allowed)).toBe(false);
    expect(isOriginAllowed("https://evil-vercel.app", allowed)).toBe(false);
    expect(isOriginAllowed("https://vercel.app.evil.com", allowed)).toBe(false);
    expect(isOriginAllowed("not a url", allowed)).toBe(false);
  });

  it("requires the pattern port when one is configured", () => {
    const allowed = ["https://*.example.com:8443"];
    expect(isOriginAllowed("https://a.example.com:8443", allowed)).toBe(true);
    expect(isOriginAllowed("https://a.example.com", allowed)).toBe(false);
  });
});

describe("toIceServers", () => {
  it("returns only the STUN server when TURN is not configured and the fallback is off", () => {
    const servers = toIceServers({
      stunUrls: ["stun:stun.example.com:3478"],
      turn: null,
      publicTurnFallback: false,
    });
    expect(servers).toEqual([{ urls: ["stun:stun.example.com:3478"] }]);
  });

  it("advertises the public TURN fallback when TURN is not configured", () => {
    const now = 1_700_000_000;
    const servers = toIceServers(
      {
        stunUrls: ["stun:stun.example.com:3478"],
        turn: null,
        publicTurnFallback: true,
      },
      now,
    );
    expect(servers).toEqual([
      { urls: ["stun:stun.example.com:3478"] },
      {
        urls: [
          "turn:openrelay.metered.ca:80",
          "turn:openrelay.metered.ca:443",
          "turns:openrelay.metered.ca:443",
          "turn:openrelay.metered.ca:3478",
        ],
        username: "openrelayproject",
        credential: "openrelayproject",
      },
      staticauthIceServer(now),
    ]);
    // Static-auth entry: expiry username + HMAC credential, staticauth host.
    expect(servers[2].username).toBe(String(now + 3600));
    expect(servers[2].urls).toContain("turns:staticauth.openrelay.metered.ca:443");
  });

  it("accepts TURN_URL as an alias for TURN_URLS", () => {
    const config = loadConfig({
      TURN_URL: "turn:turn.example.com:3478",
      TURN_USERNAME: "alice",
      TURN_CREDENTIAL: "s3cret",
    });
    expect(config.turn).toEqual({
      urls: ["turn:turn.example.com:3478"],
      username: "alice",
      credential: "s3cret",
    });
    expect(() =>
      loadConfig({ TURN_URL: "turn:turn.example.com:3478" }),
    ).toThrow(/TURN is partially configured/);
  });

  it("includes TURN credentials when configured (operator relay wins over the fallback)", () => {
    const servers = toIceServers({
      stunUrls: ["stun:stun.example.com:3478"],
      turn: {
        urls: ["turn:turn.example.com:3478", "turns:turn.example.com:5349"],
        username: "alice",
        credential: "s3cret",
      },
      publicTurnFallback: true,
    });
    expect(servers).toEqual([
      { urls: ["stun:stun.example.com:3478"] },
      {
        urls: ["turn:turn.example.com:3478", "turns:turn.example.com:5349"],
        username: "alice",
        credential: "s3cret",
      },
    ]);
  });

  it("does not expose mutable internal arrays", () => {
    const stunUrls = ["stun:stun.example.com:3478"];
    const servers = toIceServers({ stunUrls, turn: null, publicTurnFallback: true });
    servers[0].urls.push("stun:evil.example.com");
    expect(stunUrls).toEqual(["stun:stun.example.com:3478"]);
  });
});
