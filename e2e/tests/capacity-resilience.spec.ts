import { GUEST_NAME } from "../constants";
import { expect, test } from "../fixtures";
import {
  expectConnected,
  expectLandingPage,
  expectLobbyWithLivePreview,
  expectTwoPartyCall,
  expectVideoPlaying,
  expectWaitingRoom,
  remoteVideo,
  startTwoPartyCall,
  submitLobby,
} from "../helpers";

test.describe("capacity, reconnect, and leave", () => {
  test("a third visitor sees Meeting is full while the pair stays connected", async ({
    page: host,
    openParticipant,
  }) => {
    const { page: guest } = await openParticipant();
    const { page: third } = await openParticipant();
    const roomId = await startTwoPartyCall(host, guest);

    await third.goto(`/room/${roomId}`);
    await expect(third.getByRole("heading", { name: "Meeting is full" })).toBeVisible();
    await expect(third.getByRole("link", { name: "Home", exact: true })).toHaveAttribute("href", "/");
    await expect(third.getByRole("button", { name: "New meeting" })).toBeEnabled();
    // The third visitor never reaches a lobby, camera preview, or call controls.
    await expect(third.getByRole("heading", { name: "Ready to join?" })).toHaveCount(0);
    await expect(third.getByTestId("lobby-preview-video")).toHaveCount(0);
    await expect(third.getByTestId("tile-local")).toHaveCount(0);

    // The two participants already in the room are unaffected.
    await expectConnected(host);
    await expectConnected(guest);
    await expectVideoPlaying(remoteVideo(host));
    await expectVideoPlaying(remoteVideo(guest));
  });

  test("a reloaded guest returns to the lobby, notifies the host, and rejoins successfully", async ({
    page: host,
    openParticipant,
  }) => {
    const { page: guest } = await openParticipant();
    const roomId = await startTwoPartyCall(host, guest);

    // Reloading drops the guest's signaling socket and media; the host is
    // returned to the waiting room with a notice.
    await guest.reload();
    await expectLobbyWithLivePreview(guest);
    await expectWaitingRoom(host);
    await expect(host.getByRole("status")).toContainText(`${GUEST_NAME} left the meeting`);
    await expect(host.getByTestId("local-video")).toBeVisible();
    await expect(host.getByTestId("tile-remote")).toHaveCount(0);
    // The same origin and tab keep the saved display name across the reload.
    await expect(guest.getByLabel("Display name")).toHaveValue(GUEST_NAME);

    await submitLobby(guest, GUEST_NAME);
    await expectTwoPartyCall(host, guest);
    // The full room is restored: a third visitor is turned away again.
    const { page: third } = await openParticipant();
    await third.goto(`/room/${roomId}`);
    await expect(third.getByRole("heading", { name: "Meeting is full" })).toBeVisible();
  });

  test("leaving ends the call for the guest, notifies the host, and Rejoin reconnects", async ({
    page: host,
    openParticipant,
  }) => {
    const { page: guest } = await openParticipant();
    await startTwoPartyCall(host, guest);

    await guest.getByRole("button", { name: "Leave", exact: true }).click();

    // Guest: ended screen with Rejoin and Home.
    await expect(guest.getByRole("heading", { name: "You left" })).toBeVisible();
    await expect(guest.getByRole("button", { name: "Rejoin" })).toBeEnabled();
    await expect(guest.getByRole("link", { name: "Home", exact: true })).toHaveAttribute("href", "/");
    await expect(guest.getByTestId("tile-remote")).toHaveCount(0);

    // Host: back to the waiting room with the invite link and a left notice.
    await expectWaitingRoom(host);
    await expect(host.getByRole("status")).toContainText(`${GUEST_NAME} left the meeting`);
    await expect(host.getByRole("button", { name: "Dismiss notification" })).toBeVisible();
    await expect(host.getByLabel("Invite link")).toHaveValue(new RegExp(`/room/[A-Za-z0-9_-]{16,64}$`));
    await expect(host.getByTestId("local-video")).toBeVisible();

    // Rejoin re-checks the room, returns to the lobby with the saved name, and
    // rejoining restores a live two-party call.
    await guest.getByRole("button", { name: "Rejoin" }).click();
    await expectLobbyWithLivePreview(guest);
    await expect(guest.getByLabel("Display name")).toHaveValue(GUEST_NAME);
    await submitLobby(guest, GUEST_NAME);
    await expectTwoPartyCall(host, guest);
  });

  test("an unknown room URL shows Meeting not found with Home and New meeting actions", async ({
    page,
  }) => {
    await page.goto("/room/UnknownRoomId12345678");

    await expect(page.getByRole("heading", { name: "Meeting not found" })).toBeVisible();
    await expect(page.getByRole("button", { name: "New meeting" })).toBeEnabled();
    const home = page.getByRole("link", { name: "Home", exact: true });
    await expect(home).toHaveAttribute("href", "/");

    await home.click();
    await expectLandingPage(page);
  });

  test("pasting an unknown meeting link on the landing page shows Meeting not found", async ({
    page,
  }) => {
    await page.goto("/");
    await expectLandingPage(page);

    await page
      .getByLabel("Meeting link or room code")
      .fill("http://localhost:5173/room/UnknownRoomId12345678");
    await page.getByRole("button", { name: "Join", exact: true }).click();

    await expect(page).toHaveURL(/\/room\/UnknownRoomId12345678$/);
    await expect(page.getByRole("heading", { name: "Meeting not found" })).toBeVisible();
    await expect(page.getByRole("button", { name: "New meeting" })).toBeEnabled();
  });
});
