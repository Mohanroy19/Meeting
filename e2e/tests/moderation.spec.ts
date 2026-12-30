import { GUEST_NAME, HOST_NAME, THIRD_NAME } from "../constants";
import { expect, test } from "../fixtures";
import {
  chatPanel,
  expectConnected,
  expectInCallWith,
  expectInCallWithNames,
  expectVideoPlaying,
  joinRoom,
  localTile,
  moderationPrompt,
  noticeBanner,
  participantRow,
  remoteVideoFor,
  settingsPanel,
  startMeeting,
  startTwoPartyCall,
  tileFor,
} from "../helpers";

test.describe("regular participant permissions", () => {
  test("a regular participant sees no moderation actions or moderator settings", async ({
    page: host,
    openParticipant,
  }) => {
    const { page: guest } = await openParticipant();
    await startTwoPartyCall(host, guest);

    // Settings panel (lock, waiting room, chat, Mute all, End) is moderator-only.
    await expect(settingsPanel(guest)).toHaveCount(0);

    // Neither the host's row nor the participant's own row exposes any action.
    const guestPanel = guest.getByRole("region", { name: "Participants" });
    await expect(guestPanel.getByRole("listitem")).toHaveCount(2);
    await expect(guestPanel.locator(".participant button")).toHaveCount(0);
    await expect(guest.getByRole("button", { name: "Mute all", exact: true })).toHaveCount(0);
    await expect(
      guest.getByRole("button", { name: "End meeting for everyone", exact: true }),
    ).toHaveCount(0);
  });
});

test.describe("host moderation: microphone", () => {
  test("force mute locks the guest; ask-to-unmute accept restores audio and dismiss stays muted", async ({
    page: host,
    openParticipant,
  }) => {
    const { page: guest } = await openParticipant();
    await startTwoPartyCall(host, guest);

    const graceRow = participantRow(host, GUEST_NAME);
    await graceRow.getByRole("button", { name: `Mute ${GUEST_NAME}`, exact: true }).click();

    // Guest: force-muted, locked toggle, notice, and indicators on both sides.
    await expect(noticeBanner(guest)).toContainText(`${HOST_NAME} muted you`);
    await expect(guest.getByRole("button", { name: "Unmute microphone", exact: true })).toBeDisabled();
    await expect(guest.getByRole("button", { name: "Unmute microphone", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(guest.getByTestId("control-locks")).toContainText("Muted by host");
    await expect(localTile(guest).getByTestId("muted-indicator")).toBeVisible();
    await expect(tileFor(host, GUEST_NAME).getByTestId("muted-indicator")).toBeVisible();

    // Host: the row offers "Ask Grace to unmute" while the lock holds.
    await expect(
      graceRow.getByRole("button", { name: `Ask ${GUEST_NAME} to unmute`, exact: true }),
    ).toBeVisible();

    // --- Ask → accept -----------------------------------------------------
    await graceRow.getByRole("button", { name: `Ask ${GUEST_NAME} to unmute`, exact: true }).click();

    const prompt = moderationPrompt(guest);
    await expect(prompt).toContainText(`${HOST_NAME} asked you to unmute`);
    // The ask clears the lock but does not enable the microphone.
    await expect(tileFor(host, GUEST_NAME).getByTestId("muted-indicator")).toBeVisible();
    const guestUnmute = guest.getByRole("button", { name: "Unmute microphone", exact: true });
    await expect(guestUnmute).toBeEnabled();
    await expect(guest.getByTestId("control-locks")).toHaveCount(0);

    await prompt.getByRole("button", { name: "Unmute", exact: true }).click();
    await expect(moderationPrompt(guest)).toHaveCount(0);
    await expect(guest.getByRole("button", { name: "Mute microphone", exact: true })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await expect(tileFor(host, GUEST_NAME).getByTestId("muted-indicator")).toHaveCount(0);
    await expect(localTile(guest).getByTestId("muted-indicator")).toHaveCount(0);

    // --- Ask → dismiss ----------------------------------------------------
    await graceRow.getByRole("button", { name: `Mute ${GUEST_NAME}`, exact: true }).click();
    await expect(tileFor(host, GUEST_NAME).getByTestId("muted-indicator")).toBeVisible();
    await expect(guest.getByRole("button", { name: "Unmute microphone", exact: true })).toBeDisabled();

    await graceRow.getByRole("button", { name: `Ask ${GUEST_NAME} to unmute`, exact: true }).click();
    const secondPrompt = moderationPrompt(guest);
    await expect(secondPrompt).toContainText(`${HOST_NAME} asked you to unmute`);
    await secondPrompt.getByRole("button", { name: "Dismiss", exact: true }).click();
    await expect(moderationPrompt(guest)).toHaveCount(0);

    // Dismissing keeps the microphone off; the lock is gone so the guest can
    // still unmute themselves.
    await expect(tileFor(host, GUEST_NAME).getByTestId("muted-indicator")).toBeVisible();
    const unlockedUnmute = guest.getByRole("button", { name: "Unmute microphone", exact: true });
    await expect(unlockedUnmute).toBeEnabled();
    await unlockedUnmute.click();
    await expect(tileFor(host, GUEST_NAME).getByTestId("muted-indicator")).toHaveCount(0);

    await expectConnected(host);
    await expectConnected(guest);
  });
});

test.describe("host moderation: camera", () => {
  test("force camera-off turns the guest camera off without locking it; ask accept restores video and dismiss keeps it off until the guest turns it on", async ({
    page: host,
    openParticipant,
  }) => {
    const { page: guest } = await openParticipant();
    await startTwoPartyCall(host, guest);

    const graceRow = participantRow(host, GUEST_NAME);
    const graceTileOnHost = tileFor(host, GUEST_NAME);

    await graceRow
      .getByRole("button", { name: `Turn off ${GUEST_NAME}'s camera`, exact: true })
      .click();

    await expect(noticeBanner(guest)).toContainText(`${HOST_NAME} turned off your camera`);
    // Not locked: only the guest turns their camera back on, whenever they choose.
    await expect(guest.getByRole("button", { name: "Turn on camera", exact: true })).toBeEnabled();
    await expect(guest.getByTestId("control-locks")).toHaveCount(0);
    await expect(localTile(guest).getByTestId("camera-off-placeholder")).toBeVisible();
    await expect(graceTileOnHost.getByTestId("camera-off-placeholder")).toBeVisible();
    await expect(graceTileOnHost.locator("video")).toHaveCount(0);

    // --- Ask → accept -----------------------------------------------------
    await graceRow
      .getByRole("button", { name: `Ask ${GUEST_NAME} to turn on camera`, exact: true })
      .click();

    const prompt = moderationPrompt(guest);
    await expect(prompt).toContainText(`${HOST_NAME} asked you to turn on your camera`);
    await expect(graceTileOnHost.getByTestId("camera-off-placeholder")).toBeVisible();

    await prompt.getByRole("button", { name: "Turn on camera", exact: true }).click();
    await expect(moderationPrompt(guest)).toHaveCount(0);
    await expect(
      guest.getByRole("button", { name: "Turn off camera", exact: true }),
    ).toHaveAttribute("aria-pressed", "false");
    await expect(graceTileOnHost.getByTestId("camera-off-placeholder")).toHaveCount(0);
    await expectVideoPlaying(remoteVideoFor(host, GUEST_NAME));

    // --- Ask → dismiss ----------------------------------------------------
    await graceRow
      .getByRole("button", { name: `Turn off ${GUEST_NAME}'s camera`, exact: true })
      .click();
    await expect(graceTileOnHost.getByTestId("camera-off-placeholder")).toBeVisible();
    await expect(guest.getByRole("button", { name: "Turn on camera", exact: true })).toBeEnabled();

    await graceRow
      .getByRole("button", { name: `Ask ${GUEST_NAME} to turn on camera`, exact: true })
      .click();
    const secondPrompt = moderationPrompt(guest);
    await expect(secondPrompt).toContainText(`${HOST_NAME} asked you to turn on your camera`);
    await secondPrompt.getByRole("button", { name: "Dismiss", exact: true }).click();
    await expect(moderationPrompt(guest)).toHaveCount(0);

    // Dismissing keeps the camera off; the guest may turn it back on themselves.
    await expect(graceTileOnHost.getByTestId("camera-off-placeholder")).toBeVisible();
    await expect(guest.getByTestId("control-locks")).toHaveCount(0);
    const guestCameraOn = guest.getByRole("button", { name: "Turn on camera", exact: true });
    await expect(guestCameraOn).toBeEnabled();
    await guestCameraOn.click();
    await expect(graceTileOnHost.getByTestId("camera-off-placeholder")).toHaveCount(0);
    await expectVideoPlaying(remoteVideoFor(host, GUEST_NAME));

    await expectConnected(host);
    await expectConnected(guest);
  });
});

test.describe("host moderation: Mute all", () => {
  test("Mute all mutes and locks every other participant including co-hosts while the host stays unmuted", async ({
    page: host,
    openParticipant,
  }) => {
    const { page: grace } = await openParticipant();
    const { page: linus } = await openParticipant();

    const roomId = await startMeeting(host, HOST_NAME);

    await joinRoom(grace, roomId, GUEST_NAME);
    await expectInCallWith(host, GUEST_NAME);
    await expectInCallWith(grace, HOST_NAME);

    // Promote Grace to co-host, then admit Linus as a regular participant.
    await participantRow(host, GUEST_NAME)
      .getByRole("button", { name: `Make ${GUEST_NAME} a co-host`, exact: true })
      .click();
    await expect(settingsPanel(grace)).toBeVisible();
    await joinRoom(linus, roomId, THIRD_NAME);
    await expectInCallWithNames(host, [GUEST_NAME, THIRD_NAME]);
    await expectInCallWithNames(grace, [HOST_NAME, THIRD_NAME]);
    await expectInCallWithNames(linus, [HOST_NAME, GUEST_NAME]);

    // Host-only control, present on the host's settings panel.
    await settingsPanel(host).getByRole("button", { name: "Mute all", exact: true }).click();

    // The co-host is force-muted and locked just like the regular participant.
    for (const [page, name] of [
      [grace, GUEST_NAME],
      [linus, THIRD_NAME],
    ] as const) {
      await expect(noticeBanner(page)).toContainText(`${HOST_NAME} muted you`);
      await expect(
        page.getByRole("button", { name: "Unmute microphone", exact: true }),
      ).toBeDisabled();
      await expect(page.getByTestId("control-locks")).toContainText("Muted by host");
      await expect(localTile(page).getByTestId("muted-indicator")).toBeVisible();
      await expect(
        participantRow(page, name, true).getByTestId("participant-muted"),
      ).toBeVisible();
      // The host row in each target's view shows the host is still unmuted.
      await expect(
        participantRow(page, HOST_NAME).getByTestId("participant-muted"),
      ).toHaveCount(0);
    }

    // Host tile indicators for both muted participants, and the host is untouched.
    await expect(tileFor(host, GUEST_NAME).getByTestId("muted-indicator")).toBeVisible();
    await expect(tileFor(host, THIRD_NAME).getByTestId("muted-indicator")).toBeVisible();
    await expect(localTile(host).getByTestId("muted-indicator")).toHaveCount(0);
    const hostMute = host.getByRole("button", { name: "Mute microphone", exact: true });
    await expect(hostMute).toBeEnabled();
    await expect(hostMute).toHaveAttribute("aria-pressed", "false");
    await expect(host.getByTestId("control-locks")).toHaveCount(0);

    // Mute all does not kick anyone: all three links stay connected.
    await expectConnected(host);
    await expectConnected(grace);
    await expectConnected(linus);
  });
});

test.describe("roles: co-host grant and revoke", () => {
  test("host promotes a guest to co-host and demotes them; badges and control visibility follow", async ({
    page: host,
    openParticipant,
  }) => {
    const { page: guest } = await openParticipant();
    await startTwoPartyCall(host, guest);

    const graceRowOnHost = participantRow(host, GUEST_NAME);
    await graceRowOnHost
      .getByRole("button", { name: `Make ${GUEST_NAME} a co-host`, exact: true })
      .click();

    // Host view: notice, role badges on tile and roster, demote action.
    await expect(noticeBanner(host)).toContainText(`${GUEST_NAME} is now a co-host`);
    await expect(tileFor(host, GUEST_NAME)).toContainText("Co-host");
    await expect(graceRowOnHost).toContainText("Co-host");
    await expect(
      graceRowOnHost.getByRole("button", { name: `Remove ${GUEST_NAME} as co-host`, exact: true }),
    ).toBeVisible();

    // Guest view: co-host role, moderator settings without host-only controls.
    await expect(noticeBanner(guest)).toContainText("You are now a co-host");
    await expect(localTile(guest)).toContainText("Co-host");
    await expect(settingsPanel(guest)).toBeVisible();
    await expect(settingsPanel(guest).getByRole("button", { name: "Lock meeting", exact: true })).toBeVisible();
    await expect(settingsPanel(guest).getByRole("button", { name: "Disable chat", exact: true })).toBeVisible();
    await expect(settingsPanel(guest).getByRole("button", { name: "Mute all", exact: true })).toHaveCount(0);
    await expect(
      settingsPanel(guest).getByRole("button", { name: "End meeting for everyone", exact: true }),
    ).toHaveCount(0);

    // A co-host can never target the host or themselves.
    const hostRowOnGuest = participantRow(guest, HOST_NAME);
    const selfRowOnGuest = participantRow(guest, GUEST_NAME, true);
    await expect(hostRowOnGuest.locator("button")).toHaveCount(0);
    await expect(selfRowOnGuest.locator("button")).toHaveCount(0);

    // Demote: the guest loses moderator settings and badges disappear.
    await graceRowOnHost
      .getByRole("button", { name: `Remove ${GUEST_NAME} as co-host`, exact: true })
      .click();
    await expect(noticeBanner(host)).toContainText(`${GUEST_NAME} is no longer a co-host`);
    await expect(noticeBanner(guest)).toContainText("You are no longer a co-host");
    await expect(settingsPanel(guest)).toHaveCount(0);
    await expect(localTile(guest)).not.toContainText("Co-host");
    await expect(tileFor(host, GUEST_NAME)).not.toContainText("Co-host");
    await expect(
      graceRowOnHost.getByRole("button", { name: `Make ${GUEST_NAME} a co-host`, exact: true }),
    ).toBeVisible();
  });

  test("co-host moderates a regular participant but cannot target the host or use host-only controls", async ({
    page: host,
    openParticipant,
  }) => {
    const { page: grace } = await openParticipant();
    const { page: linus } = await openParticipant();

    const roomId = await startMeeting(host, HOST_NAME);

    await joinRoom(grace, roomId, GUEST_NAME);
    await expectInCallWith(host, GUEST_NAME);
    await expectInCallWith(grace, HOST_NAME);

    await participantRow(host, GUEST_NAME)
      .getByRole("button", { name: `Make ${GUEST_NAME} a co-host`, exact: true })
      .click();
    await expect(noticeBanner(grace)).toContainText("You are now a co-host");
    await expect(settingsPanel(grace)).toBeVisible();

    await joinRoom(linus, roomId, THIRD_NAME);
    await expectInCallWithNames(host, [GUEST_NAME, THIRD_NAME]);
    await expectInCallWithNames(grace, [HOST_NAME, THIRD_NAME]);
    await expectInCallWithNames(linus, [HOST_NAME, GUEST_NAME]);

    // Co-host settings: room toggles only, never Mute all / End meeting.
    await expect(settingsPanel(grace).getByRole("button", { name: "Lock meeting", exact: true })).toBeVisible();
    await expect(settingsPanel(grace).getByRole("button", { name: "Waiting room", exact: true })).toBeVisible();
    await expect(settingsPanel(grace).getByRole("button", { name: "Disable chat", exact: true })).toBeVisible();
    await expect(settingsPanel(grace).getByRole("button", { name: "Mute all", exact: true })).toHaveCount(0);
    await expect(
      settingsPanel(grace).getByRole("button", { name: "End meeting for everyone", exact: true }),
    ).toHaveCount(0);

    // Co-host roster: nothing on the host or self; full participant moderation
    // (but no co-host management) on the regular participant.
    await expect(participantRow(grace, HOST_NAME).locator("button")).toHaveCount(0);
    await expect(participantRow(grace, GUEST_NAME, true).locator("button")).toHaveCount(0);
    const linusRow = participantRow(grace, THIRD_NAME);
    await expect(linusRow.getByRole("button", { name: `Mute ${THIRD_NAME}`, exact: true })).toBeVisible();
    await expect(
      linusRow.getByRole("button", { name: `Turn off ${THIRD_NAME}'s camera`, exact: true }),
    ).toBeVisible();
    await expect(
      linusRow.getByRole("button", { name: `Block ${THIRD_NAME}'s chat`, exact: true }),
    ).toBeVisible();
    await expect(
      linusRow.getByRole("button", { name: `Remove ${THIRD_NAME} from the meeting`, exact: true }),
    ).toBeVisible();
    await expect(linusRow.getByRole("button", { name: /co-host/i })).toHaveCount(0);

    // Co-host blocks the regular participant's chat (read-only), then unblocks.
    await linusRow.getByRole("button", { name: `Block ${THIRD_NAME}'s chat`, exact: true }).click();
    await expect(noticeBanner(linus)).toContainText(`${GUEST_NAME} blocked your chat`);
    await expect(
      chatPanel(linus).getByRole("textbox", { name: "Message", exact: true }),
    ).toBeDisabled();
    await expect(linusRow.getByRole("button", { name: `Unblock ${THIRD_NAME}'s chat`, exact: true })).toBeVisible();
    await linusRow.getByRole("button", { name: `Unblock ${THIRD_NAME}'s chat`, exact: true }).click();
    await expect(noticeBanner(linus)).toContainText(`${GUEST_NAME} unblocked your chat`);
    await expect(
      chatPanel(linus).getByRole("textbox", { name: "Message", exact: true }),
    ).toBeEnabled();
    await expect(linusRow.getByRole("button", { name: `Block ${THIRD_NAME}'s chat`, exact: true })).toBeVisible();

    // Co-host force-mutes the regular participant.
    await linusRow.getByRole("button", { name: `Mute ${THIRD_NAME}`, exact: true }).click();
    await expect(noticeBanner(linus)).toContainText(`${GUEST_NAME} muted you`);
    await expect(linus.getByRole("button", { name: "Unmute microphone", exact: true })).toBeDisabled();
    await expect(tileFor(host, THIRD_NAME).getByTestId("muted-indicator")).toBeVisible();

    // Co-host removes the regular participant; the host and co-host stay connected.
    await linusRow
      .getByRole("button", { name: `Remove ${THIRD_NAME} from the meeting`, exact: true })
      .click();
    await expect(
      linus.getByRole("heading", { level: 1, name: "You were removed from the meeting" }),
    ).toBeVisible();
    await expect(linus.getByText(`${GUEST_NAME} removed you from the meeting`)).toBeVisible();
    await expect(linus.getByRole("button", { name: "Rejoin", exact: true })).toHaveCount(0);

    await expectInCallWith(host, GUEST_NAME);
    await expectInCallWith(grace, HOST_NAME);
    await expect(participantRow(host, THIRD_NAME)).toHaveCount(0);
    await expectVideoPlaying(remoteVideoFor(host, GUEST_NAME));
  });
});
