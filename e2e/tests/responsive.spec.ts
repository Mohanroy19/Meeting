import { expect, test, type Page } from "../fixtures";
import {
  expectLandingPage,
  expectLobbyWithLivePreview,
  expectTwoPartyCall,
  expectWaitingRoom,
  openRoomLobby,
  startNewMeeting,
  submitLobby,
} from "../helpers";
import { GUEST_NAME, HOST_NAME } from "../constants";

const VISUAL_OUT = process.env.VISUAL_OUT ?? "";

async function snap(page: Page, name: string): Promise<void> {
  if (VISUAL_OUT === "") return;
  await page.screenshot({ path: `${VISUAL_OUT}/${name}.png`, fullPage: true });
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    )
    .toBeLessThanOrEqual(1);
}

/**
 * Keyboard-Tab from the top of the document until `target` is focused, then
 * assert the browser paints a visible focus indicator (outline or ring).
 */
async function expectVisibleFocusOnTab(page: Page, target: ReturnType<Page["locator"]>): Promise<void> {
  let reached = false;
  for (let i = 0; i < 12; i += 1) {
    await page.keyboard.press("Tab");
    if (await target.evaluate((el) => el === document.activeElement)) {
      reached = true;
      break;
    }
  }
  expect(reached).toBe(true);
  const indicators = await target.evaluate((el) => {
    const style = getComputedStyle(el);
    return {
      outlineStyle: style.outlineStyle,
      outlineWidth: Number.parseFloat(style.outlineWidth),
      boxShadow: style.boxShadow,
      borderColor: style.borderColor,
    };
  });
  const hasOutline = indicators.outlineStyle !== "none" && indicators.outlineWidth > 0;
  const hasRing = indicators.boxShadow !== "none" && indicators.boxShadow !== "";
  expect(hasOutline || hasRing).toBe(true);
}

async function expectControlsWithinViewport(page: Page, width: number): Promise<void> {
  for (const name of ["Mute microphone", "Turn off camera", "Leave"]) {
    const button = page.getByRole("button", { name, exact: true });
    await expect(button).toBeVisible();
    const box = await button.boundingBox();
    expect(box, `${name} should have a layout box`).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1);
    expect(box!.height).toBeGreaterThanOrEqual(38);
    const fontSize = await button.evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize));
    expect(fontSize).toBeGreaterThanOrEqual(12);
  }
}

const VIEWPORTS = [
  { name: "mobile-375x667", width: 375, height: 667, stacked: true },
  { name: "desktop-1440x900", width: 1440, height: 900, stacked: false },
] as const;

for (const viewport of VIEWPORTS) {
  test(`layout at ${viewport.width}x${viewport.height}: no overflow, visible focus, readable controls`, async ({
    page: host,
    openParticipant,
  }) => {
    await host.setViewportSize({ width: viewport.width, height: viewport.height });

    // --- Landing ----------------------------------------------------------
    await host.goto("/");
    await expectLandingPage(host);
    await expectNoHorizontalOverflow(host);
    await expectVisibleFocusOnTab(host, host.getByRole("button", { name: "New meeting" }));
    await snap(host, `${viewport.name}-landing`);

    // --- Lobby ------------------------------------------------------------
    const roomId = await startNewMeeting(host);
    await expectLobbyWithLivePreview(host);
    await expectNoHorizontalOverflow(host);
    // Reload the lobby view so focus starts at the top of the document.
    await host.reload();
    await expectLobbyWithLivePreview(host);
    await expectVisibleFocusOnTab(host, host.getByLabel("Display name"));
    await snap(host, `${viewport.name}-lobby`);

    // --- Waiting room -----------------------------------------------------
    await submitLobby(host, HOST_NAME);
    await expectWaitingRoom(host);
    await expectNoHorizontalOverflow(host);
    await expectControlsWithinViewport(host, viewport.width);
    await snap(host, `${viewport.name}-waiting`);

    // --- Two-party call ---------------------------------------------------
    const { page: guest } = await openParticipant({
      viewport: { width: viewport.width, height: viewport.height },
    });
    await openRoomLobby(guest, roomId);
    await expectNoHorizontalOverflow(guest);
    await snap(guest, `${viewport.name}-guest-lobby`);
    await submitLobby(guest, GUEST_NAME);
    await expectTwoPartyCall(host, guest);

    for (const page of [host, guest]) {
      await expectNoHorizontalOverflow(page);
      await expectControlsWithinViewport(page, viewport.width);
      await snap(page, `${viewport.name}-${page === host ? "host" : "guest"}-call`);
    }

    // Tile layout: side by side on desktop/landscape, stacked in portrait.
    const remoteBox = await host.getByTestId("tile-remote").boundingBox();
    const localBox = await host.getByTestId("tile-local").boundingBox();
    expect(remoteBox).not.toBeNull();
    expect(localBox).not.toBeNull();
    if (viewport.stacked) {
      expect(localBox!.y).toBeGreaterThanOrEqual(remoteBox!.y + remoteBox!.height - 1);
      expect(Math.abs(localBox!.x - remoteBox!.x)).toBeLessThanOrEqual(1);
    } else {
      expect(localBox!.x).toBeGreaterThanOrEqual(remoteBox!.x + remoteBox!.width - 1);
      expect(Math.abs(localBox!.y - remoteBox!.y)).toBeLessThanOrEqual(1);
    }

    // --- Focus ring on call controls -------------------------------------
    // Blur the last clicked control, then Tab from the brand link to the status
    // pill's neighbours until we reach a call control.
    await host.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await expectVisibleFocusOnTab(host, host.getByRole("button", { name: "Mute microphone", exact: true }));
  });
}
