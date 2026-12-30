import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_APP_NAME,
  apiUrl,
  getAppName,
  getServerUrl,
  getWsServerUrl,
  wsUrl,
  type LocationLike,
} from "../src/lib/config";

const httpLocation: LocationLike = { protocol: "http:", host: "localhost:5173" };
const httpsLocation: LocationLike = { protocol: "https:", host: "meet.example.com" };

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("getServerUrl", () => {
  it("treats unset, empty, and whitespace values as same-origin", () => {
    expect(getServerUrl(undefined)).toBe("");
    expect(getServerUrl("")).toBe("");
    expect(getServerUrl("   ")).toBe("");
  });

  it("keeps an absolute origin and strips trailing slashes", () => {
    expect(getServerUrl("http://localhost:3001")).toBe("http://localhost:3001");
    expect(getServerUrl("https://signal.example.com/")).toBe("https://signal.example.com");
    expect(getServerUrl("  https://signal.example.com/base///  ")).toBe(
      "https://signal.example.com/base",
    );
    expect(getServerUrl("https://signal.example.com:8443")).toBe("https://signal.example.com:8443");
  });

  it("reads VITE_SERVER_URL by default", () => {
    vi.stubEnv("VITE_SERVER_URL", "https://env.example.com/");
    expect(getServerUrl()).toBe("https://env.example.com");
    expect(apiUrl("/api/rooms")).toBe("https://env.example.com/api/rooms");
  });
});

describe("getAppName", () => {
  it("falls back to the neutral default name", () => {
    expect(DEFAULT_APP_NAME).toBe("Meeting");
    expect(getAppName(undefined)).toBe("Meeting");
    expect(getAppName("")).toBe("Meeting");
    expect(getAppName("   ")).toBe("Meeting");
  });

  it("uses a configured name and trims it", () => {
    expect(getAppName("  Meetly  ")).toBe("Meetly");
    vi.stubEnv("VITE_APP_NAME", "Team Huddle");
    expect(getAppName()).toBe("Team Huddle");
  });
});

describe("apiUrl", () => {
  it("produces same-origin paths when no server URL is configured", () => {
    expect(apiUrl("/health")).toBe("/health");
    expect(apiUrl("/api/rooms")).toBe("/api/rooms");
    expect(apiUrl("/api/ice-servers")).toBe("/api/ice-servers");
  });

  it("prefixes the configured server origin", () => {
    expect(apiUrl("/api/rooms", "https://signal.example.com")).toBe(
      "https://signal.example.com/api/rooms",
    );
    expect(apiUrl("/health", "http://localhost:3001")).toBe("http://localhost:3001/health");
  });
});

describe("wsUrl", () => {
  it("derives ws or wss from the page when same-origin", () => {
    expect(wsUrl("", httpLocation)).toBe("ws://localhost:5173/ws");
    expect(wsUrl("", httpsLocation)).toBe("wss://meet.example.com/ws");
  });

  it("maps http to ws and https to wss for an absolute server URL", () => {
    expect(wsUrl("http://localhost:3001", httpsLocation)).toBe("ws://localhost:3001/ws");
    expect(wsUrl("https://signal.example.com", httpLocation)).toBe(
      "wss://signal.example.com/ws",
    );
    expect(wsUrl("https://signal.example.com:8443", httpLocation)).toBe(
      "wss://signal.example.com:8443/ws",
    );
  });

  it("always uses the /ws path and drops any query or hash", () => {
    expect(wsUrl("https://signal.example.com/base?x=1#frag", httpLocation)).toBe(
      "wss://signal.example.com/ws",
    );
    expect(wsUrl(getServerUrl("https://signal.example.com/"), httpLocation)).toBe(
      "wss://signal.example.com/ws",
    );
  });

  it("defaults to the configured server URL and window.location", () => {
    vi.stubEnv("VITE_SERVER_URL", "https://signal.example.com/");
    expect(wsUrl()).toBe("wss://signal.example.com/ws");
  });

  it("prefers VITE_WS_SERVER_URL over VITE_SERVER_URL (Vercel split-origin setup)", () => {
    vi.stubEnv("VITE_SERVER_URL", "");
    vi.stubEnv("VITE_WS_SERVER_URL", "https://signal.example.com/");
    expect(getWsServerUrl()).toBe("https://signal.example.com");
    expect(wsUrl()).toBe("wss://signal.example.com/ws");
    // REST stays same-origin so the /api proxy function handles it.
    expect(apiUrl("/api/rooms")).toBe("/api/rooms");
  });

  it("falls back to VITE_SERVER_URL when no WS-specific URL is set", () => {
    vi.stubEnv("VITE_WS_SERVER_URL", "");
    vi.stubEnv("VITE_SERVER_URL", "https://signal.example.com");
    expect(getWsServerUrl()).toBe("https://signal.example.com");
    expect(getWsServerUrl("", "https://signal.example.com/")).toBe("https://signal.example.com");
    expect(getWsServerUrl("https://ws.example.com/", "https://api.example.com")).toBe(
      "https://ws.example.com",
    );
  });
});
