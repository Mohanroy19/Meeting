import { GUEST_NAME, HOST_NAME } from "../constants";
import { expect, test } from "../fixtures";
import {
  expectConnected,
  expectTwoPartyCall,
  expectVideoPlaying,
  remoteVideo,
  startTwoPartyCall,
} from "../helpers";

test.describe("call controls", () => {
  test("guest mutes, unmutes, and toggles the camera while the host sees every change", async ({
    page: host,
    openParticipant,
  }) => {
    const { page: guest } = await openParticipant();
    await startTwoPartyCall(host, guest);

    const hostRemote = host.getByTestId("tile-remote");
    const guestLocal = guest.getByTestId("tile-local");

    // --- Mute -------------------------------------------------------------
    const muteButton = guest.getByRole("button", { name: "Mute microphone" });
    await expect(muteButton).toHaveAttribute("aria-pressed", "false");
    await muteButton.click();

    const unmuteButton = guest.getByRole("button", { name: "Unmute microphone" });
    await expect(unmuteButton).toHaveAttribute("aria-pressed", "true");
    await expect(
      guest.getByRole("button", { name: "Mute microphone", exact: true }),
    ).toHaveCount(0);
    await expect(hostRemote.getByTestId("muted-indicator")).toHaveAccessibleName(
      `${GUEST_NAME} is muted`,
    );
    await expect(guestLocal.getByTestId("muted-indicator")).toHaveAccessibleName(
      `${GUEST_NAME} is muted`,
    );
    // Video keeps playing and the call stays connected while muted.
    await expectVideoPlaying(remoteVideo(host));
    await expectConnected(host);
    await expectConnected(guest);

    // --- Unmute -----------------------------------------------------------
    await unmuteButton.click();
    await expect(
      guest.getByRole("button", { name: "Mute microphone", exact: true }),
    ).toHaveAttribute("aria-pressed", "false");
    await expect(hostRemote.getByTestId("muted-indicator")).toHaveCount(0);
    await expect(guestLocal.getByTestId("muted-indicator")).toHaveCount(0);
    await expectConnected(host);

    // --- Camera off -------------------------------------------------------
    const cameraOffButton = guest.getByRole("button", { name: "Turn off camera" });
    await expect(cameraOffButton).toHaveAttribute("aria-pressed", "false");
    await cameraOffButton.click();

    const cameraOnButton = guest.getByRole("button", { name: "Turn on camera" });
    await expect(cameraOnButton).toHaveAttribute("aria-pressed", "true");
    await expect(hostRemote.getByTestId("camera-off-placeholder")).toBeVisible();
    await expect(hostRemote.getByTestId("camera-off-placeholder")).toHaveAccessibleName(
      `${GUEST_NAME}'s camera is off`,
    );
    await expect(hostRemote.getByTestId("camera-off-placeholder")).toContainText("Camera off");
    await expect(hostRemote.getByTestId("remote-video")).toHaveCount(0);
    await expect(guestLocal.getByTestId("camera-off-placeholder")).toBeVisible();
    await expect(guest.getByTestId("local-video")).toHaveCount(0);
    // The host's own camera is unaffected, and both sides stay connected.
    await expect(host.getByTestId("local-video")).toBeVisible();
    await expectConnected(host);
    await expectConnected(guest);
    // Audio keeps flowing: the status pill still reads Connected after the
    // media-state exchange and no reconnect overlay is shown.
    await expect(host.getByRole("alert")).toHaveCount(0);
    await expect(guest.getByRole("alert")).toHaveCount(0);

    // --- Camera on --------------------------------------------------------
    await cameraOnButton.click();
    await expect(guest.getByRole("button", { name: "Turn off camera" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await expect(hostRemote.getByTestId("camera-off-placeholder")).toHaveCount(0);
    await expectVideoPlaying(remoteVideo(host));
    await expect(guest.getByTestId("local-video")).toBeVisible();
    await expectConnected(host);
    await expectConnected(guest);
  });

  test("host mute and camera toggles are reflected on the guest's screen too", async ({
    page: host,
    openParticipant,
  }) => {
    const { page: guest } = await openParticipant();
    await startTwoPartyCall(host, guest);

    const guestRemote = guest.getByTestId("tile-remote");

    await host.getByRole("button", { name: "Mute microphone" }).click();
    await expect(host.getByRole("button", { name: "Unmute microphone" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(guestRemote.getByTestId("muted-indicator")).toHaveAccessibleName(
      `${HOST_NAME} is muted`,
    );

    await host.getByRole("button", { name: "Unmute microphone" }).click();
    await expect(guestRemote.getByTestId("muted-indicator")).toHaveCount(0);

    await host.getByRole("button", { name: "Turn off camera" }).click();
    await expect(guestRemote.getByTestId("camera-off-placeholder")).toBeVisible();
    await expect(guestRemote.getByTestId("remote-video")).toHaveCount(0);

    await host.getByRole("button", { name: "Turn on camera" }).click();
    await expect(guestRemote.getByTestId("camera-off-placeholder")).toHaveCount(0);
    await expectVideoPlaying(remoteVideo(guest));

    await expectTwoPartyCall(host, guest);
  });
});
