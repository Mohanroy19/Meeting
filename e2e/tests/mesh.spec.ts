import { GUEST_NAME, HOST_NAME, THIRD_NAME } from "../constants";
import { expect, test } from "../fixtures";
import {
  expectInCallWith,
  expectInCallWithNames,
  expectParticipantCount,
  expectVideoPlaying,
  joinRoom,
  participantsPanel,
  remoteVideoFor,
  startMeeting,
} from "../helpers";

test.describe("unlimited full-mesh meetings", () => {
  test("three admitted participants form a full mesh with no fixed cap", async ({
    page: host,
    openParticipant,
  }) => {
    const { page: grace } = await openParticipant();
    const { page: linus } = await openParticipant();

    const roomId = await startMeeting(host, HOST_NAME);

    await joinRoom(grace, roomId, GUEST_NAME);
    await expectInCallWith(host, GUEST_NAME);
    await expectInCallWith(grace, HOST_NAME);

    // No cap is configured: the second guest is admitted straight into the call.
    await joinRoom(linus, roomId, THIRD_NAME);

    await expectInCallWithNames(host, [GUEST_NAME, THIRD_NAME]);
    await expectInCallWithNames(grace, [HOST_NAME, THIRD_NAME]);
    await expectInCallWithNames(linus, [HOST_NAME, GUEST_NAME]);

    // Each side shows all three admitted participants: self first, then peers in
    // admission order. Nobody sees "Meeting is full".
    const expectedRosters: Array<[typeof host, string[]]> = [
      [host, [HOST_NAME, GUEST_NAME, THIRD_NAME]],
      [grace, [GUEST_NAME, HOST_NAME, THIRD_NAME]],
      [linus, [THIRD_NAME, HOST_NAME, GUEST_NAME]],
    ];
    for (const [participant, expectedNames] of expectedRosters) {
      await expectParticipantCount(participant, 3);
      expect(
        await participantsPanel(participant).locator(".participant__name").allTextContents(),
      ).toEqual(expectedNames);
      await expect(participant.getByRole("heading", { name: "Meeting is full" })).toHaveCount(0);
      await expect(participant.getByTestId("lobby-preview-video")).toHaveCount(0);
    }

    // Every remote link carries live, advancing video in both directions.
    await Promise.all([
      expectVideoPlaying(remoteVideoFor(host, GUEST_NAME)),
      expectVideoPlaying(remoteVideoFor(host, THIRD_NAME)),
      expectVideoPlaying(remoteVideoFor(grace, HOST_NAME)),
      expectVideoPlaying(remoteVideoFor(grace, THIRD_NAME)),
      expectVideoPlaying(remoteVideoFor(linus, HOST_NAME)),
      expectVideoPlaying(remoteVideoFor(linus, GUEST_NAME)),
    ]);
  });
});
