import { GUEST_NAME, HOST_NAME, THIRD_NAME } from "../constants";
import { expect, test } from "../fixtures";
import {
  expectInCallWith,
  expectInCallWithNames,
  expectLobbyWithLivePreview,
  expectParticipantCount,
  expectVideoPlaying,
  joinRoom,
  noticeBanner,
  participantRow,
  remoteVideoFor,
  startMeeting,
  submitLobby,
} from "../helpers";

test.describe("kick participant", () => {
  test("host removes a participant; the removed screen has no Rejoin while the others stay connected", async ({
    page: host,
    openParticipant,
  }) => {
    const { page: grace } = await openParticipant();
    const { page: linus } = await openParticipant();

    const roomId = await startMeeting(host, HOST_NAME);
    await joinRoom(grace, roomId, GUEST_NAME);
    await expectInCallWith(host, GUEST_NAME);
    await joinRoom(linus, roomId, THIRD_NAME);
    await expectInCallWithNames(host, [GUEST_NAME, THIRD_NAME]);
    await expectInCallWithNames(grace, [HOST_NAME, THIRD_NAME]);
    await expectInCallWithNames(linus, [HOST_NAME, GUEST_NAME]);

    await participantRow(host, GUEST_NAME)
      .getByRole("button", { name: `Remove ${GUEST_NAME} from the meeting`, exact: true })
      .click();

    // Removed guest: dedicated screen with the moderator's name and no Rejoin.
    await expect(
      grace.getByRole("heading", { level: 1, name: "You were removed from the meeting" }),
    ).toBeVisible();
    await expect(grace.getByText(`${HOST_NAME} removed you from the meeting`)).toBeVisible();
    await expect(grace.getByRole("button", { name: "Rejoin", exact: true })).toHaveCount(0);
    await expect(grace.getByRole("link", { name: "Home", exact: true })).toHaveAttribute("href", "/");
    await expect(grace.getByTestId("tile-local")).toHaveCount(0);
    await expect(grace.getByRole("button", { name: "Mute microphone", exact: true })).toHaveCount(0);

    // Host and the remaining participant stay connected to each other.
    await expectInCallWith(host, THIRD_NAME);
    await expectInCallWith(linus, HOST_NAME);
    await expectParticipantCount(host, 2);
    await expectParticipantCount(linus, 2);
    await expect(participantRow(host, GUEST_NAME)).toHaveCount(0);
    await expect(noticeBanner(host)).toContainText(`${GUEST_NAME} left the meeting`);
    await expectVideoPlaying(remoteVideoFor(host, THIRD_NAME));
    await expectVideoPlaying(remoteVideoFor(linus, HOST_NAME));

    // A kick is not a ban: the removed guest can open the room link and join
    // again under the room's normal rules.
    await grace.goto(`/room/${roomId}`);
    await expectLobbyWithLivePreview(grace);
    await submitLobby(grace, GUEST_NAME);
    await expectInCallWithNames(host, [THIRD_NAME, GUEST_NAME]);
    await expectInCallWithNames(grace, [HOST_NAME, THIRD_NAME]);
    await expectInCallWithNames(linus, [HOST_NAME, GUEST_NAME]);
  });
});
