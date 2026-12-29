import { GUEST_NAME, HOST_NAME } from "../constants";
import { expect, test } from "../fixtures";
import {
  chatPanel,
  noticeBanner,
  participantRow,
  sendChat,
  settingsPanel,
  startTwoPartyCall,
} from "../helpers";

test.describe("in-call chat", () => {
  test("participants exchange messages and the host can disable and re-enable chat for everyone", async ({
    page: host,
    openParticipant,
  }) => {
    const { page: guest } = await openParticipant();
    await startTwoPartyCall(host, guest);

    const hostChat = chatPanel(host);
    const guestChat = chatPanel(guest);
    await expect(hostChat.getByText("No messages yet. Say hello!")).toBeVisible();

    // Host sends: both sender and guest see the plain-text message.
    await sendChat(host, "Hello Grace");
    await expect(hostChat.getByText("Hello Grace", { exact: true })).toBeVisible();
    const ownMessage = hostChat.getByTestId("chat-message").filter({ hasText: "Hello Grace" });
    await expect(ownMessage.locator(".chat-message__name")).toHaveText(HOST_NAME);
    await expect(ownMessage.locator(".chat-message__you")).toHaveText("You");

    await expect(guestChat.getByText("Hello Grace", { exact: true })).toBeVisible();
    const receivedMessage = guestChat.getByTestId("chat-message").filter({ hasText: "Hello Grace" });
    await expect(receivedMessage.locator(".chat-message__name")).toHaveText(HOST_NAME);
    await expect(receivedMessage.locator(".chat-message__you")).toHaveCount(0);

    // Guest replies: the host receives it in order after their own message.
    await sendChat(guest, "Hi Ada");
    await expect(hostChat.getByText("Hi Ada", { exact: true })).toBeVisible();
    await expect(guestChat.getByText("Hi Ada", { exact: true })).toBeVisible();
    await expect(hostChat.getByTestId("chat-message")).toHaveCount(2);

    // Host disables chat globally: both composers lock with an explanation.
    const settings = settingsPanel(host);
    await settings.getByRole("button", { name: "Disable chat", exact: true }).click();

    const enableChat = settings.getByRole("button", { name: "Enable chat", exact: true });
    await expect(enableChat).toHaveAttribute("aria-pressed", "true");
    await expect(noticeBanner(host)).toContainText("Chat disabled");
    await expect(noticeBanner(guest)).toContainText("Chat disabled");

    for (const chat of [hostChat, guestChat]) {
      await expect(chat.getByRole("textbox", { name: "Message", exact: true })).toBeDisabled();
      await expect(chat.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
      await expect(chat.getByTestId("chat-explanation")).toHaveText(
        "Chat is disabled by a host or co-host.",
      );
      // Existing messages stay readable while chat is disabled.
      await expect(chat.getByText("Hello Grace", { exact: true })).toBeVisible();
      await expect(chat.getByText("Hi Ada", { exact: true })).toBeVisible();
    }

    // Host re-enables chat: both composers work again.
    await enableChat.click();
    await expect(
      settings.getByRole("button", { name: "Disable chat", exact: true }),
    ).toHaveAttribute("aria-pressed", "false");
    await expect(noticeBanner(host)).toContainText("Chat enabled");
    for (const chat of [hostChat, guestChat]) {
      await expect(chat.getByRole("textbox", { name: "Message", exact: true })).toBeEnabled();
      await expect(chat.getByTestId("chat-explanation")).toHaveCount(0);
    }

    await sendChat(guest, "Back online");
    await expect(hostChat.getByText("Back online", { exact: true })).toBeVisible();
  });

  test("host blocks a guest's chat: the guest is read-only, still receives messages, and is unblocked", async ({
    page: host,
    openParticipant,
  }) => {
    const { page: guest } = await openParticipant();
    await startTwoPartyCall(host, guest);

    const hostChat = chatPanel(host);
    const guestChat = chatPanel(guest);
    const graceRowOnHost = participantRow(host, GUEST_NAME);

    await graceRowOnHost
      .getByRole("button", { name: `Block ${GUEST_NAME}'s chat`, exact: true })
      .click();

    // Guest: notice, "Chat blocked" indicators, disabled composer with read-only explanation.
    await expect(noticeBanner(guest)).toContainText(`${HOST_NAME} blocked your chat`);
    await expect(guestChat.getByRole("textbox", { name: "Message", exact: true })).toBeDisabled();
    await expect(guestChat.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
    await expect(guestChat.getByTestId("chat-explanation")).toHaveText(
      "Your chat is blocked by a moderator. You can still read messages (read-only).",
    );
    await expect(participantRow(guest, GUEST_NAME, true).getByTestId("participant-chat-blocked")).toHaveText(
      "Chat blocked",
    );

    // Host: row shows the indicator and flips to Unblock.
    await expect(graceRowOnHost.getByTestId("participant-chat-blocked")).toHaveText("Chat blocked");
    await expect(
      graceRowOnHost.getByRole("button", { name: `Unblock ${GUEST_NAME}'s chat`, exact: true }),
    ).toBeVisible();

    // Messages from others still arrive for the blocked guest (read-only).
    await sendChat(host, "Still here");
    await expect(guestChat.getByText("Still here", { exact: true })).toBeVisible();
    await expect(hostChat.getByRole("textbox", { name: "Message", exact: true })).toBeEnabled();

    // Unblock: the guest can send again and the explanation disappears.
    await graceRowOnHost
      .getByRole("button", { name: `Unblock ${GUEST_NAME}'s chat`, exact: true })
      .click();
    await expect(noticeBanner(guest)).toContainText(`${HOST_NAME} unblocked your chat`);
    await expect(guestChat.getByRole("textbox", { name: "Message", exact: true })).toBeEnabled();
    await expect(guestChat.getByTestId("chat-explanation")).toHaveCount(0);
    await expect(graceRowOnHost.getByTestId("participant-chat-blocked")).toHaveCount(0);

    await sendChat(guest, "Back again");
    await expect(hostChat.getByText("Back again", { exact: true })).toBeVisible();
  });
});
