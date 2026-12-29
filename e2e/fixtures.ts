import { test as base, expect, type BrowserContext, type Page } from "@playwright/test";
import { CLIENT_URL } from "./constants";

export interface Participant {
  context: BrowserContext;
  page: Page;
}

export interface Fixtures {
  /**
   * Opens a fresh, isolated browser context (its own storage, permissions, and
   * fake camera/microphone) with a page ready to use. The context uses the
   * active project's `baseURL`, so the optional-cap project can point at its
   * own client/server pair.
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
  context: async ({ context, baseURL }, use) => {
    await context.grantPermissions(["camera", "microphone"], {
      origin: baseURL ?? CLIENT_URL,
    });
    await use(context);
  },
  openParticipant: async ({ browser, baseURL }, use) => {
    const contexts: BrowserContext[] = [];
    const origin = baseURL ?? CLIENT_URL;
    await use(async (options) => {
      const context = await browser.newContext({
        baseURL: origin,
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
