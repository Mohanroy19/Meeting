import { SERVER_URL } from "../constants";
import { expect, test } from "../fixtures";
import { expectLandingPage } from "../helpers";

test.describe("smoke", () => {
  test("landing page loads with start and join actions", async ({ page }) => {
    await page.goto("/");
    await expectLandingPage(page);

    // Responsive sanity: the landing page must not scroll horizontally.
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test("signaling server health endpoint answers through the app origin", async ({ page }) => {
    const response = await page.request.get(`${SERVER_URL}/health`);
    expect(response.status()).toBe(200);
    expect(await response.json()).toEqual({ status: "ok" });
  });
});
