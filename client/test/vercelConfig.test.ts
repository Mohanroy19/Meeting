import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

interface VercelConfig {
  rewrites?: Array<{ source: string; destination: string }>;
  [key: string]: unknown;
}

function readVercelConfig(relativePath: string): VercelConfig {
  return JSON.parse(readFileSync(resolve(process.cwd(), relativePath), "utf8")) as VercelConfig;
}

/**
 * Both Vercel configurations (repo root and `client/`) must keep the SPA
 * fallback so direct visits to `/room/<roomId>` serve the app instead of a
 * hosting 404, while backend/asset paths stay excluded.
 */
describe("Vercel SPA rewrites", () => {
  it.each([
    ["root vercel.json", "../vercel.json"],
    ["client vercel.json", "vercel.json"],
  ])("%s rewrites app routes to /index.html excluding backend paths", (_label, path) => {
    const config = readVercelConfig(path);
    const rewrites = config.rewrites ?? [];
    const spa = rewrites.find((r) => r.destination === "/index.html");
    expect(spa, `${path} must contain a rewrite to /index.html`).toBeDefined();
    // Catch-all path parameter covers /room/<roomId> and future SPA routes.
    expect(spa!.source).toContain(":path(");
    // Backend/asset prefixes stay reachable instead of being swallowed.
    for (const excluded of ["api/", "assets/", "health", "ws"]) {
      expect(spa!.source, `${path} rewrite must exclude ${excluded}`).toContain(excluded);
    }
  });

  // Note: no /ws rewrite — Vercel external rewrites do not proxy WebSocket
  // upgrades (verified live: handshake 404), so browsers connect directly
  // to the signaling server via VITE_WS_SERVER_URL / VITE_SERVER_URL.
  it.each([
    ["root vercel.json", "../vercel.json"],
    ["client vercel.json", "vercel.json"],
  ])("%s has no dead /ws rewrite (WS connects via env-configured origin)", (_label, path) => {
    const config = readVercelConfig(path);
    const rewrites = config.rewrites ?? [];
    expect(rewrites.find((r) => r.source === "/ws")).toBeUndefined();
  });

  it("root vercel.json builds the client package", () => {
    const config = readVercelConfig("../vercel.json");
    expect(config.framework).toBe("vite");
    expect(config.buildCommand).toContain("client");
    expect(config.outputDirectory).toBe("client/dist");
  });
});

/**
 * Same-origin `/api/*` on Vercel is served by a catch-all proxy function
 * (repo-root and client-root deployments) that forwards to the deployed
 * signaling server named by `SIGNALING_SERVER_URL`, so `POST /api/rooms`
 * returns backend JSON instead of the static host's HTML 404.
 */
describe("Vercel API proxy functions", () => {
  it.each([
    ["root api/[...path].ts", "../api/[...path].ts"],
    ["client api/[...path].ts", "api/[...path].ts"],
  ])("%s proxies /api/* to SIGNALING_SERVER_URL", (_label, path) => {
    const source = readFileSync(resolve(process.cwd(), path), "utf8");
    expect(source).toContain("SIGNALING_SERVER_URL");
    expect(source).toContain("fetch(");
    // Misconfiguration must surface as JSON, never fall through to HTML.
    expect(source).toContain("api-proxy-not-configured");
    expect(source).toContain("api-proxy-unreachable");
  });

  it("keeps both proxy copies in sync", () => {
    const root = readFileSync(resolve(process.cwd(), "../api/[...path].ts"), "utf8");
    const client = readFileSync(resolve(process.cwd(), "api/[...path].ts"), "utf8");
    expect(client).toBe(root);
  });

  // The catch-all above only matches one segment on non-Next Vercel projects
  // (verified against a live deployment), so GET /api/rooms/:roomId needs its
  // own dynamic route in both deployment roots. Each function is compiled
  // separately by Vercel (a re-export fails with "Cannot find module"), so
  // the [id] files must be full self-contained copies of the handler.
  it.each([
    ["root api/rooms/[id].ts", "../api/rooms/[id].ts"],
    ["client api/rooms/[id].ts", "api/rooms/[id].ts"],
  ])("%s is a self-contained copy of the proxy handler", (_label, path) => {
    const source = readFileSync(resolve(process.cwd(), path), "utf8");
    const handler = readFileSync(resolve(process.cwd(), "../api/[...path].ts"), "utf8");
    expect(source).toBe(handler);
    expect(source).toContain("SIGNALING_SERVER_URL");
  });
});
