import { FOURTH_NAME, GUEST_NAME, HOST_NAME, THIRD_NAME } from "../constants";
import { expect, test } from "../fixtures";
import {
  expectConnected,
  expectInCallWith,
  expectInCallWithNames,
  expectWaitingApproval,
  joinRoom,
  localTile,
  noticeBanner,
  participantRow,
  settingsPanel,
  startMeeting,
  waitingListPanel,
} from "../helpers";

test.describe("waiting room", () => {
  test("host enables the waiting room, admits one waiting visitor, and rejects another", async ({
    page: host,
    openParticipant,
  }) => {
    const { page: grace } = await openParticipant();
    const { page: linus } = await openParticipant();

    const roomId = await startMeeting(host, HOST_NAME);

    const waitingToggle = settingsPanel(host).getByRole("button", {
      name: "Waiting room",
      exact: true,
    });
    await expect(waitingToggle).toHaveAttribute("aria-pressed", "false");
    await waitingToggle.click();
    await expect(waitingToggle).toHaveAttribute("aria-pressed", "true");
    await expect(noticeBanner(host)).toContainText("Waiting room enabled");
    await expect(waitingListPanel(host)).toBeVisible();
    await expect(waitingListPanel(host)).toContainText("No one is waiting right now.");

    // First guest lands on the waiting-approval screen: preview and Leave only.
    await joinRoom(grace, roomId, GUEST_NAME);
    await expectWaitingApproval(grace);
    await expect(grace.getByTestId("local-video")).toBeVisible();
    await expect(grace.getByRole("button", { name: "Leave", exact: true })).toBeVisible();
    await expect(grace.getByRole("button", { name: "Mute microphone", exact: true })).toHaveCount(0);
    await expect(grace.getByRole("region", { name: "Chat" })).toHaveCount(0);
    await expect(grace.getByRole("region", { name: "Participants" })).toHaveCount(0);
    await expect(grace.getByLabel("Invite link")).toHaveCount(0);

    // Host sees the waiter and admits them.
    const list = waitingListPanel(host);
    await expect(list.getByRole("listitem").filter({ hasText: GUEST_NAME })).toHaveCount(1);
    await list.getByRole("button", { name: `Admit ${GUEST_NAME}`, exact: true }).click();

    await expectInCallWith(grace, HOST_NAME);
    await expectInCallWith(host, GUEST_NAME);
    await expect(list).toContainText("No one is waiting right now.");

    // Second guest waits; the host rejects them.
    await joinRoom(linus, roomId, THIRD_NAME);
    await expectWaitingApproval(linus);
    await expect(list.getByRole("listitem").filter({ hasText: THIRD_NAME })).toHaveCount(1);
    await list.getByRole("button", { name: `Reject ${THIRD_NAME}`, exact: true }).click();

    await expect(
      linus.getByRole("heading", { level: 1, name: "Your join request was declined" }),
    ).toBeVisible();
    await expect(linus.getByText(`${HOST_NAME} declined your request to join`)).toBeVisible();
    await expect(linus.getByRole("button", { name: "Rejoin", exact: true })).toHaveCount(0);
    await expect(linus.getByRole("link", { name: "Home", exact: true })).toHaveAttribute("href", "/");

    // Existing call is unaffected and the waiting list is empty again.
    await expectInCallWith(host, GUEST_NAME);
    await expectInCallWith(grace, HOST_NAME);
    await expect(list).toContainText("No one is waiting right now.");
    await expect(participantRow(host, THIRD_NAME)).toHaveCount(0);
  });

  test("a co-host can admit one waiting visitor and reject another", async ({
    page: host,
    openParticipant,
  }) => {
    const { page: grace } = await openParticipant();
    const { page: linus } = await openParticipant();
    const { page: margaret } = await openParticipant();

    const roomId = await startMeeting(host, HOST_NAME);

    // Grace joins, is promoted to co-host, and the waiting room is switched on.
    await joinRoom(grace, roomId, GUEST_NAME);
    await expectInCallWith(host, GUEST_NAME);
    await participantRow(host, GUEST_NAME)
      .getByRole("button", { name: `Make ${GUEST_NAME} a co-host`, exact: true })
      .click();
    await expect(noticeBanner(grace)).toContainText("You are now a co-host");
    await settingsPanel(grace).getByRole("button", { name: "Waiting room", exact: true }).click();
    await expect(noticeBanner(grace)).toContainText("Waiting room enabled");
    await expect(noticeBanner(host)).toContainText("Waiting room enabled");

    // Linus waits; the co-host sees him in the waiting list and admits him.
    await joinRoom(linus, roomId, THIRD_NAME);
    await expectWaitingApproval(linus);
    const graceWaiting = waitingListPanel(grace);
    await expect(
      graceWaiting.getByRole("listitem").filter({ hasText: THIRD_NAME }),
    ).toHaveCount(1);
    await graceWaiting.getByRole("button", { name: `Admit ${THIRD_NAME}`, exact: true }).click();
    await expectInCallWithNames(linus, [HOST_NAME, GUEST_NAME]);
    await expectInCallWithNames(grace, [HOST_NAME, THIRD_NAME]);
    await expectInCallWithNames(host, [GUEST_NAME, THIRD_NAME]);
    await expect(graceWaiting).toContainText("No one is waiting right now.");

    // Margaret waits; the co-host rejects her and she sees the declined screen.
    await joinRoom(margaret, roomId, FOURTH_NAME);
    await expectWaitingApproval(margaret);
    await expect(
      graceWaiting.getByRole("listitem").filter({ hasText: FOURTH_NAME }),
    ).toHaveCount(1);
    await graceWaiting.getByRole("button", { name: `Reject ${FOURTH_NAME}`, exact: true }).click();

    await expect(
      margaret.getByRole("heading", { level: 1, name: "Your join request was declined" }),
    ).toBeVisible();
    await expect(margaret.getByText(`${GUEST_NAME} declined your request to join`)).toBeVisible();
    await expect(margaret.getByRole("button", { name: "Rejoin", exact: true })).toHaveCount(0);
    await expect(graceWaiting).toContainText("No one is waiting right now.");

    // The three admitted participants remain connected.
    await expectConnected(host);
    await expectConnected(grace);
    await expectConnected(linus);
  });

  test("disabling the waiting room auto-admits waiting visitors", async ({
    page: host,
    openParticipant,
  }) => {
    const { page: grace } = await openParticipant();
    const roomId = await startMeeting(host, HOST_NAME);

    const waitingToggle = settingsPanel(host).getByRole("button", {
      name: "Waiting room",
      exact: true,
    });
    await waitingToggle.click();
    await expect(waitingToggle).toHaveAttribute("aria-pressed", "true");

    await joinRoom(grace, roomId, GUEST_NAME);
    await expectWaitingApproval(grace);
    await expect(
      waitingListPanel(host).getByRole("button", { name: `Admit ${GUEST_NAME}`, exact: true }),
    ).toBeVisible();

    // Turning the waiting room off admits everyone waiting without a click.
    await waitingToggle.click();
    await expect(waitingToggle).toHaveAttribute("aria-pressed", "false");
    await expect(noticeBanner(host)).toContainText("Waiting room disabled");

    await expectInCallWith(grace, HOST_NAME);
    await expectInCallWith(host, GUEST_NAME);
    await expect(waitingListPanel(host)).toHaveCount(0);
    await expect(localTile(grace)).toBeVisible();
    await expectConnected(host);
    await expectConnected(grace);
  });
});
