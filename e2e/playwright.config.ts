import { defineConfig, devices } from "@playwright/test";
import {
  CAP_CLIENT_URL,
  CAP_MAX_PARTICIPANTS,
  CAP_SERVER_URL,
  CLIENT_URL,
  SERVER_URL,
} from "./constants";

const env = process.env as Record<string, string>;

const CHROMIUM_ARGS = [
  "--use-fake-device-for-media-stream",
  "--use-fake-ui-for-media-stream",
  "--autoplay-policy=no-user-gesture-required",
];

/**
 * End-to-end configuration.
 *
 * Playwright starts two complete client/server pairs:
 *
 * 1. Default pair (project `chromium`):
 *    - signaling server on :3001 with NO participant cap (MAX_PARTICIPANTS
 *      explicitly empty, i.e. unlimited) and ALLOWED_ORIGINS=:5173;
 *    - Vite dev server on :5173 whose /api and /ws proxies forward to :3001.
 *
 * 2. Optional-cap pair (project `chromium-cap`, only capacity-cap.spec.ts):
 *    - signaling server on :3002 built into dist/cap (so it never races the
 *      default build) with MAX_PARTICIPANTS=3 and ALLOWED_ORIGINS=:5174;
 *    - a second Vite dev server on :5174 with VITE_SERVER_URL=http://localhost:3002
 *      so the browser talks to the capped server directly (CORS + WS origin
 *      are allowed through ALLOWED_ORIGINS).
 *
 * Chromium runs with fake media devices and auto-accepting permissions so real
 * WebRTC calls can be exercised headlessly without a camera or microphone.
 */
export default defineConfig({
  testDir: "./tests",
  outputDir: "./test-results",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  // Each test drives two to four Chromium pages with real WebRTC video; cap
  // concurrency so fake-device encoding never starves the peers' ICE/DTLS.
  workers: process.env.CI ? 1 : 3,
  timeout: 60_000,
  expect: {
    timeout: 15_000,
  },
  reporter: [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  use: {
    baseURL: CLIENT_URL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    permissions: ["camera", "microphone"],
  },
  projects: [
    {
      name: "chromium",
      testIgnore: /capacity-cap\.spec\.ts/,
      use: {
        ...devices["Desktop Chrome"],
        baseURL: CLIENT_URL,
        launchOptions: { args: CHROMIUM_ARGS },
      },
    },
    {
      name: "chromium-cap",
      testMatch: /capacity-cap\.spec\.ts/,
      timeout: 90_000,
      use: {
        ...devices["Desktop Chrome"],
        baseURL: CAP_CLIENT_URL,
        launchOptions: { args: CHROMIUM_ARGS },
      },
    },
  ],
  webServer: [
    {
      command: "npm --prefix ../server run build && npm --prefix ../server run start",
      url: `${SERVER_URL}/health`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      env: {
        ...env,
        PORT: "3001",
        ALLOWED_ORIGINS: CLIENT_URL,
        // Unlimited default: unset/empty/0 all mean "no fixed participant cap".
        MAX_PARTICIPANTS: "",
      },
    },
    {
      command: "npm --prefix ../client run dev",
      url: CLIENT_URL,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      env: {
        ...env,
        VITE_APP_NAME: "Meeting",
        VITE_SERVER_URL: "",
      },
    },
    {
      // Separate output directory (server/dist/cap) avoids racing the default
      // server build that Playwright starts at the same time.
      command: "npm run build -- --outDir dist/cap && node dist/cap/index.js",
      cwd: "../server",
      url: `${CAP_SERVER_URL}/health`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      env: {
        ...env,
        PORT: "3002",
        ALLOWED_ORIGINS: CAP_CLIENT_URL,
        MAX_PARTICIPANTS: String(CAP_MAX_PARTICIPANTS),
      },
    },
    {
      // Vite 8 locks one dev server per project by default; this second server
      // serves the same client with VITE_SERVER_URL pointing at the capped API.
      command: "npm --prefix ../client run dev -- --port 5174 --strictPort --bypass-lock",
      url: CAP_CLIENT_URL,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      env: {
        ...env,
        VITE_APP_NAME: "Meeting",
        VITE_SERVER_URL: CAP_SERVER_URL,
      },
    },
  ],
});
