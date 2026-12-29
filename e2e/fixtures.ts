import { test as base, expect, type BrowserContext, type Page } from "@playwright/test";
import { CLIENT_URL } from "./constants";

export interface Participant {
  context: BrowserContext;
  page: Page;
}

export interface Fixtures {
  /**
   * Opens a fresh, isolated browser context (its own storage, permissions, and
   * fake camera/microphone) with a page ready to use.
   */
  openParticipant: (options?: { viewport?: { width: number; height: number } }) => Promise<Participant>;
}

/**
 * Base test with camera/microphone permissions granted to the app origin.
 *
 * The default `context`/`page` fixtures are already isolated per test and have
 * permissions granted through `use` in playwright.config.ts; `openParticipant`
 * creates additional isolated contexts for multi-party scenarios.
 */
export const test = base.extend<Fixtures>({
  context: async ({ context }, use) => {
    await context.grantPermissions(["camera", "microphone"], { origin: CLIENT_URL });
    await use(context);
  },
  openParticipant: async ({ browser }, use) => {
    const contexts: BrowserContext[] = [];
    await use(async (options) => {
      const context = await browser.newContext({
        baseURL: CLIENT_URL,
        permissions: ["camera", "microphone"],
        ...(options?.viewport ? { viewport: options.viewport } : {}),
      });
      contexts.push(context);
      const page = await context.newPage();
      return { context, page };
    });
    await Promise.all(
      contexts.map((context) => context.close().catch(() => undefined)),
    );
  },
});

export { expect };
