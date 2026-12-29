import { GUEST_NAME, HOST_NAME, THIRD_NAME } from "../constants";
import { expect, test } from "../fixtures";
import {
  expectInCallWith,
  expectInCallWithNames,
  expectLobbyWithLivePreview,
  expectVideoPlaying,
  noticeBanner,
  openRoomLobby,
  remoteVideoFor,
  settingsPanel,
  startTwoPartyCall,
  submitLobby,
} from "../helpers";

test.describe("lock meeting", () => {
  test("locked room turns away new visitors and lobby joins, keeps the call connected, and unlocks", async ({
    page: host,
    openParticipant,
  }) => {
    const { page: grace } = await openParticipant();
    const { page: linus } = await openParticipant();
    const { page: margaret } = await openParticipant();

    const roomId = await startTwoPartyCall(host, grace);

    // Linus opens the lobby while the room is still open, then waits there.
    await openRoomLobby(linus, roomId);

    const lockToggle = settingsPanel(host).getByRole("button", {
      name: "Lock meeting",
      exact: true,
    });
    await expect(lockToggle).toHaveAttribute("aria-pressed", "false");
    await lockToggle.click();

    const unlockToggle = settingsPanel(host).getByRole("button", {
      name: "Unlock meeting",
      exact: true,
    });
    await expect(unlockToggle).toHaveAttribute("aria-pressed", "true");
    await expect(noticeBanner(host)).toContainText("Meeting locked");
    await expect(noticeBanner(grace)).toContainText("Meeting locked");

    // The existing call stays connected while the room is locked.
    await expectInCallWith(host, GUEST_NAME);
    await expectInCallWith(grace, HOST_NAME);
    await expectVideoPlaying(remoteVideoFor(host, GUEST_NAME));
    await expectVideoPlaying(remoteVideoFor(grace, HOST_NAME));

    // A new visitor is stopped at the room check with "Meeting is locked".
    await margaret.goto(`/room/${roomId}`);
    await expect(margaret.getByRole("heading", { name: "Meeting is locked" })).toBeVisible();
    await expect(margaret.getByText(/locked, so new guests can.t join right now/i)).toBeVisible();
    await expect(margaret.getByRole("heading", { name: "Ready to join?" })).toHaveCount(0);
    await expect(margaret.getByTestId("lobby-preview-video")).toHaveCount(0);
    await expect(margaret.getByRole("link", { name: "Home", exact: true })).toHaveAttribute("href", "/");
    await expect(margaret.getByRole("button", { name: "New meeting", exact: true })).toBeEnabled();

    // A visitor already sitting in the lobby is rejected by the server on join.
    await submitLobby(linus, THIRD_NAME);
    await expect(linus.getByRole("heading", { name: "Meeting is locked" })).toBeVisible();
    await expect(linus.getByTestId("lobby-preview-video")).toHaveCount(0);

    // The locked room did not disturb the existing pair.
    await expectInCallWith(host, GUEST_NAME);
    await expectInCallWith(grace, HOST_NAME);

    // Unlock and let Linus join normally.
    await unlockToggle.click();
    await expect(
      settingsPanel(host).getByRole("button", { name: "Lock meeting", exact: true }),
    ).toHaveAttribute("aria-pressed", "false");
    await expect(noticeBanner(host)).toContainText("Meeting unlocked");

    await openRoomLobby(linus, roomId);
    await expectLobbyWithLivePreview(linus);
    await submitLobby(linus, THIRD_NAME);
    await expectInCallWithNames(host, [GUEST_NAME, THIRD_NAME]);
    await expectInCallWithNames(grace, [HOST_NAME, THIRD_NAME]);
    await expectInCallWithNames(linus, [HOST_NAME, GUEST_NAME]);
  });
});
