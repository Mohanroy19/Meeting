import { expect, type Locator, type Page } from "@playwright/test";
import { GUEST_NAME, HOST_NAME } from "./constants";

/** `/room/<id>` pathname, 16–64 URL-safe characters. */
export const ROOM_PATH_PATTERN = /^\/room\/([A-Za-z0-9_-]{16,64})$/;

/** Heading inside CallView: "You’re with <name>" (curly apostrophe). */
export function withPeerHeading(peerName: string): RegExp {
  return new RegExp(`You.{0,2}re with ${escapeRegExp(peerName)}`);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Assert the landing page rendered with its primary actions. */
export async function expectLandingPage(page: Page): Promise<void> {
  await expect(page).toHaveTitle("Meeting");
  await expect(page.getByRole("link", { name: "Meeting home" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Meet face to face");
  await expect(page.getByRole("button", { name: "New meeting" })).toBeEnabled();
  await expect(page.getByLabel("Meeting link or room code")).toBeVisible();
  await expect(page.getByRole("button", { name: "Join", exact: true })).toBeEnabled();
}

/**
 * Start a new meeting from the landing page and wait for its lobby to open.
 * Returns the room id from the URL.
 */
export async function startNewMeeting(page: Page): Promise<string> {
  await page.goto("/");
  await expectLandingPage(page);
  await page.getByRole("button", { name: "New meeting" }).click();
  await page.waitForURL((url) => ROOM_PATH_PATTERN.test(url.pathname));
  const match = ROOM_PATH_PATTERN.exec(new URL(page.url()).pathname);
  if (match === null) throw new Error(`Unexpected room URL: ${page.url()}`);
  await expect(page.getByRole("heading", { name: "Ready to join?" })).toBeVisible();
  return match[1];
}

/** Wait for the lobby and its live, muted local preview to be ready. */
export async function expectLobbyWithLivePreview(page: Page): Promise<void> {
  await expect(page.getByRole("heading", { name: "Ready to join?" })).toBeVisible();
  const preview = page.getByTestId("lobby-preview-video");
  await expect(preview).toBeVisible();
  await expect
    .poll(() => preview.evaluate((el: HTMLVideoElement) => el.videoWidth))
    .toBeGreaterThan(0);
  await expect
    .poll(() => preview.evaluate((el: HTMLVideoElement) => el.readyState))
    .toBeGreaterThanOrEqual(2);
  expect(await preview.evaluate((el: HTMLVideoElement) => el.muted)).toBe(true);
}

/** Open a room URL in the lobby and wait until the preview is live. */
export async function openRoomLobby(page: Page, roomId: string): Promise<void> {
  await page.goto(`/room/${roomId}`);
  await expectLobbyWithLivePreview(page);
}

/**
 * Fill the display name in the lobby and click Join meeting.
 * Does not wait for a particular post-join screen; callers assert that.
 */
export async function submitLobby(page: Page, name: string): Promise<void> {
  const nameInput = page.getByLabel("Display name");
  await expect(nameInput).toBeVisible();
  await nameInput.fill(name);
  const joinButton = page.getByRole("button", { name: "Join meeting" });
  await expect(joinButton).toBeEnabled();
  await joinButton.click();
}

/** Wait for the waiting room shown to a lone admitted participant. */
export async function expectWaitingRoom(page: Page): Promise<void> {
  await expect(page.getByRole("heading", { name: "Waiting for someone to join" })).toBeVisible();
}

/** Assert the status pill reports a healthy peer connection. */
export async function expectConnected(page: Page): Promise<void> {
  await expect(page.getByTestId("tile-remote")).toBeVisible();
  await expect(page.getByRole("status")).toContainText("Connected");
}

/** Assert the participant is in a call with `peerName` and connected. */
export async function expectInCallWith(page: Page, peerName: string): Promise<void> {
  await expect(page.getByRole("heading", { name: withPeerHeading(peerName) })).toBeVisible();
  await expect(page.getByTestId("tile-local")).toBeVisible();
  await expectConnected(page);
}

/** Locate the remote <video> element inside the remote tile. */
export function remoteVideo(page: Page): Locator {
  return page.getByTestId("tile-remote").getByTestId("remote-video");
}

/** Wait until a playing video has decoded frames and its currentTime advances. */
export async function expectVideoPlaying(video: Locator, timeout = 25_000): Promise<void> {
  await expect(video).toBeVisible();
  await expect
    .poll(() => video.evaluate((el: HTMLVideoElement) => el.videoWidth), { timeout })
    .toBeGreaterThan(0);
  await expect
    .poll(
      () =>
        video.evaluate((el: HTMLVideoElement) => ({
          paused: el.paused,
          readyState: el.readyState,
          time: el.currentTime,
        })),
      { timeout },
    )
    .toMatchObject({ paused: false });
  const first = await video.evaluate((el: HTMLVideoElement) => el.currentTime);
  await expect
    .poll(() => video.evaluate((el: HTMLVideoElement) => el.currentTime), { timeout: 15_000 })
    .toBeGreaterThan(first);
}

/**
 * Assert a fully established two-party call: both pages show the other's name,
 * "Connected", both tiles, and live remote video with advancing frames.
 */
export async function expectTwoPartyCall(host: Page, guest: Page): Promise<void> {
  await expectInCallWith(host, GUEST_NAME);
  await expectInCallWith(guest, HOST_NAME);

  await expect(host.getByTestId("tile-remote")).toHaveAccessibleName(`${GUEST_NAME}'s tile`);
  await expect(host.getByTestId("tile-local")).toHaveAccessibleName(`${HOST_NAME}'s tile`);
  await expect(guest.getByTestId("tile-remote")).toHaveAccessibleName(`${HOST_NAME}'s tile`);
  await expect(guest.getByTestId("tile-local")).toHaveAccessibleName(`${GUEST_NAME}'s tile`);

  await Promise.all([expectVideoPlaying(remoteVideo(host)), expectVideoPlaying(remoteVideo(guest))]);
}

/**
 * Set up a two-party call between the default `host` page and `guest` page:
 * host creates the meeting and joins from the lobby first, then the guest
 * opens the room URL and joins. Leaves the pair in a connected call.
 */
export async function startTwoPartyCall(host: Page, guest: Page): Promise<string> {
  const roomId = await startNewMeeting(host);
  await expectLobbyWithLivePreview(host);
  await submitLobby(host, HOST_NAME);
  await expectWaitingRoom(host);

  await openRoomLobby(guest, roomId);
  await submitLobby(guest, GUEST_NAME);
  await expectTwoPartyCall(host, guest);
  return roomId;
}
