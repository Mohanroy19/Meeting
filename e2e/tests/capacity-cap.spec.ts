import {
  CAP_MAX_PARTICIPANTS,
  CAP_SERVER_URL,
  FOURTH_NAME,
  GUEST_NAME,
  HOST_NAME,
  THIRD_NAME,
} from "../constants";
import { expect, test } from "../fixtures";
import {
  expectConnected,
  expectInCallWith,
  expectInCallWithNames,
  expectLobbyWithLivePreview,
  expectVideoPlaying,
  joinRoom,
  openRoomLobby,
  remoteVideoFor,
  startMeeting,
  submitLobby,
} from "../helpers";

/**
 * Optional capacity suite: started against a second server with
 * MAX_PARTICIPANTS=3 (see playwright.cap.config.ts). The default suite runs
 * with no cap, so these are the only specs that expect "Meeting is full".
 */
test.describe("optional MAX_PARTICIPANTS cap", () => {
  test("a visitor beyond the cap sees Meeting is full while the three admitted participants stay connected", async ({
    page: host,
    openParticipant,
  }) => {
    const { page: grace } = await openParticipant();
    const { page: linus } = await openParticipant();
    const { page: margaret } = await openParticipant();

    const roomId = await startMeeting(host, HOST_NAME);

    await joinRoom(grace, roomId, GUEST_NAME);
    await expectInCallWith(host, GUEST_NAME);
    await joinRoom(linus, roomId, THIRD_NAME);
    await expectInCallWithNames(host, [GUEST_NAME, THIRD_NAME]);
    await expectInCallWithNames(grace, [HOST_NAME, THIRD_NAME]);
    await expectInCallWithNames(linus, [HOST_NAME, GUEST_NAME]);

    // Fourth visitor hits the REST advisory before any lobby or media.
    await margaret.goto(`/room/${roomId}`);
    await expect(margaret.getByRole("heading", { name: "Meeting is full" })).toBeVisible();
    await expect(margaret.getByText(`limit of ${CAP_MAX_PARTICIPANTS} participants`)).toBeVisible();
    await expect(margaret.getByRole("heading", { name: "Ready to join?" })).toHaveCount(0);
    await expect(margaret.getByTestId("lobby-preview-video")).toHaveCount(0);
    await expect(margaret.getByRole("link", { name: "Home", exact: true })).toHaveAttribute("href", "/");

    // The three admitted participants are unaffected.
    await expectConnected(host);
    await expectConnected(grace);
    await expectConnected(linus);
    await Promise.all([
      expectVideoPlaying(remoteVideoFor(host, GUEST_NAME)),
      expectVideoPlaying(remoteVideoFor(host, THIRD_NAME)),
      expectVideoPlaying(remoteVideoFor(grace, HOST_NAME)),
      expectVideoPlaying(remoteVideoFor(linus, HOST_NAME)),
    ]);

    const lookup = await host.request.get(`${CAP_SERVER_URL}/api/rooms/${roomId}`);
    expect(lookup.status()).toBe(200);
    expect(await lookup.json()).toMatchObject({
      roomId,
      participantCount: 3,
      maxParticipants: CAP_MAX_PARTICIPANTS,
      full: true,
    });
  });

  test("a lobby join that loses the race for the last seat is rejected by the server with Meeting is full", async ({
    page: host,
    openParticipant,
  }) => {
    const { page: grace } = await openParticipant();
    const { page: linus } = await openParticipant();
    const { page: margaret } = await openParticipant();

    const roomId = await startMeeting(host, HOST_NAME);
    await joinRoom(grace, roomId, GUEST_NAME);
    await expectInCallWith(host, GUEST_NAME);

    // Margaret reaches the lobby while a seat is still open (2 of 3).
    await openRoomLobby(margaret, roomId);
    await expectLobbyWithLivePreview(margaret);

    // Linus takes the last seat before Margaret submits.
    await joinRoom(linus, roomId, THIRD_NAME);
    await expectInCallWithNames(host, [GUEST_NAME, THIRD_NAME]);

    await submitLobby(margaret, FOURTH_NAME);

    await expect(margaret.getByRole("heading", { name: "Meeting is full" })).toBeVisible();
    await expect(margaret.getByText(/reached its participant limit/i)).toBeVisible();
    await expect(margaret.getByRole("heading", { name: "Ready to join?" })).toHaveCount(0);
    await expect(margaret.getByTestId("lobby-preview-video")).toHaveCount(0);
    await expect(margaret.getByRole("button", { name: "New meeting", exact: true })).toBeEnabled();

    // The full room's participants stay connected and see no fourth tile.
    await expectInCallWithNames(host, [GUEST_NAME, THIRD_NAME]);
    await expectInCallWithNames(grace, [HOST_NAME, THIRD_NAME]);
    await expectInCallWithNames(linus, [HOST_NAME, GUEST_NAME]);
    await expectVideoPlaying(remoteVideoFor(host, GUEST_NAME));
    await expectVideoPlaying(remoteVideoFor(host, THIRD_NAME));
  });
});
