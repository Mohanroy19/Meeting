import { GUEST_NAME, HOST_NAME, THIRD_NAME } from "../constants";
import { SERVER_URL } from "../constants";
import { expect, test } from "../fixtures";
import {
  expectInCallWith,
  expectWaitingApproval,
  joinRoom,
  noticeBanner,
  remoteTiles,
  settingsPanel,
  startMeeting,
  waitingListPanel,
} from "../helpers";

test.describe("end meeting for everyone", () => {
  test("host ends the meeting after confirming; every admitted participant and waiter is disconnected and the room is gone", async ({
    page: host,
    openParticipant,
  }) => {
    const { page: grace } = await openParticipant();
    const { page: linus } = await openParticipant();
    const { page: margaret } = await openParticipant();

    const roomId = await startMeeting(host, HOST_NAME);

    // Waiting room on so one guest can be waiting (not admitted) when the host ends it.
    await settingsPanel(host).getByRole("button", { name: "Waiting room", exact: true }).click();
    await expect(noticeBanner(host)).toContainText("Waiting room enabled");

    await joinRoom(grace, roomId, GUEST_NAME);
    await expectWaitingApproval(grace);
    await waitingListPanel(host)
      .getByRole("button", { name: `Admit ${GUEST_NAME}`, exact: true })
      .click();
    await expectInCallWith(host, GUEST_NAME);
    await expectInCallWith(grace, HOST_NAME);

    await joinRoom(linus, roomId, THIRD_NAME);
    await expectWaitingApproval(linus);
    await expect(
      waitingListPanel(host).getByRole("button", { name: `Admit ${THIRD_NAME}`, exact: true }),
    ).toBeVisible();

    // First click opens the confirmation step; nothing is ended yet.
    const settings = settingsPanel(host);
    await settings.getByRole("button", { name: "End meeting for everyone", exact: true }).click();
    const confirm = settings.getByRole("group", { name: "Confirm ending the meeting" });
    await expect(confirm).toBeVisible();
    await expect(confirm).toContainText("Everyone will be disconnected");
    await expect(grace.getByRole("heading", { name: "You're with Ada" })).toBeVisible();
    await expect(linus.getByTestId("waiting-approval")).toBeVisible();

    await confirm.getByRole("button", { name: "End for everyone", exact: true }).click();

    // Host's own view names them as the one who ended it.
    await expect(
      host.getByRole("heading", { level: 1, name: "You ended the meeting for everyone" }),
    ).toBeVisible();
    await expect(host.getByRole("button", { name: "Rejoin", exact: true })).toHaveCount(0);
    await expect(host.getByRole("link", { name: "Home", exact: true })).toHaveAttribute("href", "/");
    await expect(remoteTiles(host)).toHaveCount(0);
    await expect(host.getByRole("button", { name: "Mute microphone", exact: true })).toHaveCount(0);
    // The dead host token is cleared from sessionStorage.
    expect(
      await host.evaluate((id) => window.sessionStorage.getItem(`meeting:hostToken:${id}`), roomId),
    ).toBeNull();

    // Admitted guest and waiting guest both see the host-attributed ended screen.
    for (const page of [grace, linus]) {
      await expect(
        page.getByRole("heading", { level: 1, name: `${HOST_NAME} ended the meeting for everyone` }),
      ).toBeVisible();
      await expect(page.getByRole("button", { name: "Rejoin", exact: true })).toHaveCount(0);
      await expect(page.getByRole("link", { name: "Home", exact: true })).toHaveAttribute("href", "/");
    }
    await expect(grace.getByTestId("tile-local")).toHaveCount(0);
    await expect(linus.getByTestId("waiting-approval")).toHaveCount(0);

    // The room is deleted: REST lookup is 404 and a later visit is "Meeting not found".
    const lookup = await host.request.get(`${SERVER_URL}/api/rooms/${roomId}`);
    expect(lookup.status()).toBe(404);
    expect(await lookup.json()).toMatchObject({ error: "room-not-found" });

    await margaret.goto(`/room/${roomId}`);
    await expect(margaret.getByRole("heading", { name: "Meeting not found" })).toBeVisible();
    await expect(margaret.getByTestId("lobby-preview-video")).toHaveCount(0);
  });
});
