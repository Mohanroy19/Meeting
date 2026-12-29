import { expect, type Locator, type Page } from "@playwright/test";
import { GUEST_NAME, HOST_NAME } from "./constants";

/** `/room/<id>` pathname, 16–64 URL-safe characters. */
export const ROOM_PATH_PATTERN = /^\/room\/([A-Za-z0-9_-]{16,64})$/;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Heading inside CallView: "You're with <name>". */
export function withPeerHeading(peerName: string): RegExp {
  return new RegExp(`You.{0,2}re with ${escapeRegExp(peerName)}`);
}

/** Heading inside CallView for a group: "You're with <name>, <name>…" in admission order. */
export function withPeersHeading(peerNames: string[]): RegExp {
  return new RegExp(`You.{0,2}re with ${peerNames.map(escapeRegExp).join(", ")}`);
}

// ---------------------------------------------------------------------------
// Scoped locators
// ---------------------------------------------------------------------------

/** Aggregate connection-status pill in the call header. */
export function statusPill(page: Page): Locator {
  return page.locator(".status-pill");
}

/** Dismissible transient notice banner (role=status, class notice). */
export function noticeBanner(page: Page): Locator {
  return page.locator(".notice[role='status']");
}

/** All remote tiles in the call grid (one per admitted peer). */
export function remoteTiles(page: Page): Locator {
  return page.locator('.video-tile[data-participant="remote"]');
}

/** The local preview tile. */
export function localTile(page: Page): Locator {
  return page.getByTestId("tile-local");
}

/** A tile by its accessible name: "<name>'s tile". */
export function tileFor(page: Page, name: string): Locator {
  return page.getByRole("group", { name: `${name}'s tile`, exact: true });
}

/** The <video> inside a named remote tile. */
export function remoteVideoFor(page: Page, name: string): Locator {
  return tileFor(page, name).locator("video");
}

/** The first remote <video> (two-party shorthand). */
export function remoteVideo(page: Page): Locator {
  return remoteTiles(page).first().locator("video");
}

export function participantsPanel(page: Page): Locator {
  return page.getByRole("region", { name: "Participants" });
}

/** A roster row by accessible name: "Grace" for peers, "Ada (you)" for self. */
export function participantRow(page: Page, name: string, self = false): Locator {
  return participantsPanel(page).getByRole("listitem", {
    name: self ? `${name} (you)` : name,
    exact: true,
  });
}

export function chatPanel(page: Page): Locator {
  return page.getByRole("region", { name: "Chat" });
}

export function settingsPanel(page: Page): Locator {
  return page.getByRole("region", { name: "Meeting settings" });
}

export function waitingListPanel(page: Page): Locator {
  return page.getByRole("region", { name: "Waiting to join" });
}

/** Targeted ask-to-unmute / ask-camera-on prompt. */
export function moderationPrompt(page: Page): Locator {
  return page.getByRole("alertdialog");
}

// ---------------------------------------------------------------------------
// Landing, lobby, and joining
// ---------------------------------------------------------------------------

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

/** Wait for the solo admitted view ("Waiting for someone to join"). */
export async function expectWaitingRoom(page: Page): Promise<void> {
  await expect(page.getByRole("heading", { name: "Waiting for someone to join" })).toBeVisible();
}

/** Wait for the visitor waiting-approval screen (waiting room on, not yet admitted). */
export async function expectWaitingApproval(page: Page): Promise<void> {
  await expect(page.getByTestId("waiting-approval")).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Waiting for the host to let you in" }),
  ).toBeVisible();
}

// ---------------------------------------------------------------------------
// Call assertions
// ---------------------------------------------------------------------------

/** Assert a remote media link is up and the aggregate status reports Connected. */
export async function expectConnected(page: Page): Promise<void> {
  await expect(remoteTiles(page).first()).toBeVisible();
  await expect(statusPill(page)).toHaveText("Connected");
}

/** Assert the participant is in a call with `peerName` and connected. */
export async function expectInCallWith(page: Page, peerName: string): Promise<void> {
  await expect(page.getByRole("heading", { name: withPeerHeading(peerName) })).toBeVisible();
  await expect(localTile(page)).toBeVisible();
  await expect(tileFor(page, peerName)).toBeVisible();
  await expectConnected(page);
}

/**
 * Assert the participant sees exactly `peerNames` as remote peers (in admission
 * order in the heading), one remote tile each, and an aggregate Connected.
 */
export async function expectInCallWithNames(page: Page, peerNames: string[]): Promise<void> {
  await expect(page.getByRole("heading", { name: withPeersHeading(peerNames) })).toBeVisible();
  await expect(localTile(page)).toBeVisible();
  await expect(remoteTiles(page)).toHaveCount(peerNames.length);
  for (const name of peerNames) {
    await expect(tileFor(page, name)).toBeVisible();
  }
  await expectConnected(page);
}

/** Number badge in the Participants panel header. */
export async function expectParticipantCount(page: Page, count: number): Promise<void> {
  await expect(participantsPanel(page).locator(".panel__count")).toHaveText(String(count));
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

  await expect(tileFor(host, GUEST_NAME)).toHaveAccessibleName(`${GUEST_NAME}'s tile`);
  await expect(localTile(host)).toHaveAccessibleName(`${HOST_NAME}'s tile`);
  await expect(tileFor(guest, HOST_NAME)).toHaveAccessibleName(`${HOST_NAME}'s tile`);
  await expect(localTile(guest)).toHaveAccessibleName(`${GUEST_NAME}'s tile`);

  await Promise.all([
    expectVideoPlaying(remoteVideoFor(host, GUEST_NAME)),
    expectVideoPlaying(remoteVideoFor(guest, HOST_NAME)),
  ]);
}

/**
 * Host creates a meeting and joins from the lobby first; waits for the solo
 * "Waiting for someone to join" view. Returns the room id.
 */
export async function startMeeting(host: Page, hostName: string = HOST_NAME): Promise<string> {
  const roomId = await startNewMeeting(host);
  await expectLobbyWithLivePreview(host);
  await submitLobby(host, hostName);
  await expectWaitingRoom(host);
  return roomId;
}

/** Open the room link in a visitor's lobby and join under `name`. */
export async function joinRoom(page: Page, roomId: string, name: string): Promise<void> {
  await openRoomLobby(page, roomId);
  await submitLobby(page, name);
}

/**
 * Set up a two-party call between the default `host` page and `guest` page:
 * host creates the meeting and joins from the lobby first, then the guest
 * opens the room URL and joins. Leaves the pair in a connected call.
 */
export async function startTwoPartyCall(host: Page, guest: Page): Promise<string> {
  const roomId = await startMeeting(host, HOST_NAME);
  await joinRoom(guest, roomId, GUEST_NAME);
  await expectTwoPartyCall(host, guest);
  return roomId;
}

// ---------------------------------------------------------------------------
// Chat and layout helpers
// ---------------------------------------------------------------------------

/** The chat composer textarea (exact name avoids the "<n> messages" count badge). */
export function chatInput(page: Page): Locator {
  return chatPanel(page).getByRole("textbox", { name: "Message", exact: true });
}

/** Fill the chat composer and click Send. */
export async function sendChat(page: Page, text: string): Promise<void> {
  const chat = chatPanel(page);
  const input = chatInput(page);
  await expect(input).toBeEnabled();
  await input.fill(text);
  await chat.getByRole("button", { name: "Send", exact: true }).click();
}

/** Assert the page does not scroll horizontally. */
export async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    )
    .toBeLessThanOrEqual(1);
}

/** Assert every side panel sits inside the viewport horizontally. */
export async function expectPanelsWithinViewport(page: Page, width: number): Promise<void> {
  const panels = page.locator(".meeting-panels .panel");
  await expect(panels.first()).toBeVisible();
  const count = await panels.count();
  expect(count).toBeGreaterThanOrEqual(2);
  for (let index = 0; index < count; index += 1) {
    const box = await panels.nth(index).boundingBox();
    expect(box, `panel ${index} should have a layout box`).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(-1);
    expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1);
  }
}
