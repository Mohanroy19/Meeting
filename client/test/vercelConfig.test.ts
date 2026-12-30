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

  it("root vercel.json builds the client package", () => {
    const config = readVercelConfig("../vercel.json");
    expect(config.framework).toBe("vite");
    expect(config.buildCommand).toContain("client");
    expect(config.outputDirectory).toBe("client/dist");
  });
});
