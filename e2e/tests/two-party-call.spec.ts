import { GUEST_NAME, HOST_NAME } from "../constants";
import { expect, test } from "../fixtures";
import {
  expectLobbyWithLivePreview,
  expectTwoPartyCall,
  expectWaitingRoom,
  openRoomLobby,
  remoteVideo,
  startNewMeeting,
  startTwoPartyCall,
  submitLobby,
  tileFor,
} from "../helpers";

test.describe("two-party call", () => {
  test("guest joins from the invite link and both see each other's live video", async ({
    page: host,
    openParticipant,
  }) => {
    const roomId = await startNewMeeting(host);
    await expectLobbyWithLivePreview(host);
    // The host has not joined yet: no call UI, only the lobby preview.
    await expect(host.getByTestId("lobby-preview-video")).toBeVisible();
    expect(await host.getByTestId("lobby-preview-video").evaluate((el: HTMLVideoElement) => el.muted)).toBe(true);

    const { page: guest } = await openParticipant();
    await openRoomLobby(guest, roomId);
    await submitLobby(guest, GUEST_NAME);
    await expectWaitingRoom(guest);

    await submitLobby(host, HOST_NAME);

    await expectTwoPartyCall(host, guest);

    // Each remote tile shows the other participant's name and a decoded,
    // advancing video stream (fake camera device, real WebRTC).
    await expect(tileFor(host, GUEST_NAME)).toContainText(GUEST_NAME);
    await expect(tileFor(guest, HOST_NAME)).toContainText(HOST_NAME);
    for (const page of [host, guest]) {
      const video = remoteVideo(page);
      const stats = await video.evaluate((el: HTMLVideoElement) => ({
        width: el.videoWidth,
        height: el.videoHeight,
        muted: el.muted,
        time: el.currentTime,
      }));
      expect(stats.width).toBeGreaterThan(0);
      expect(stats.height).toBeGreaterThan(0);
      expect(stats.muted).toBe(false);
      await expect
        .poll(() => video.evaluate((el: HTMLVideoElement) => el.currentTime))
        .toBeGreaterThan(stats.time);
    }
  });

  test("host joins first and the guest negotiates as the newcomer", async ({
    page: host,
    openParticipant,
  }) => {
    const { page: guest } = await openParticipant();
    await startTwoPartyCall(host, guest);

    // Both tiles remain visible and the connection pill stays healthy.
    for (const page of [host, guest]) {
      await expect(page.getByTestId("tile-local")).toBeVisible();
      await expect(page.locator('.video-tile[data-participant="remote"]')).toHaveCount(1);
    }
    await expect(host.locator(".status-pill")).toHaveText("Connected");
    await expect(guest.locator(".status-pill")).toHaveText("Connected");
  });
});
