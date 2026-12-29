import { defineConfig, devices } from "@playwright/test";
import { CLIENT_URL, SERVER_URL } from "./constants";

const env = process.env as Record<string, string>;

/**
 * End-to-end configuration.
 *
 * Playwright starts both halves of the app:
 *  - the signaling server on :3001 (built first, then started from dist),
 *    with ALLOWED_ORIGINS matching the Vite dev server origin;
 *  - the Vite dev server on :5173, whose /api and /ws proxies forward to :3001.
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
  workers: process.env.CI ? 1 : undefined,
  timeout: 60_000,
  expect: {
    timeout: 15_000,
  },
  reporter: process.env.CI
    ? [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]]
    : [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  use: {
    baseURL: CLIENT_URL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    permissions: ["camera", "microphone"],
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        launchOptions: {
          args: [
            "--use-fake-device-for-media-stream",
            "--use-fake-ui-for-media-stream",
            "--autoplay-policy=no-user-gesture-required",
          ],
        },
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
      },
    },
  ],
});
