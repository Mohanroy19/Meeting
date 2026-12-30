import { WebSocket } from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { CLOSE_CODES, type ClientMessage } from "../src/protocol.js";
import {
  closeServers,
  connect,
  createRoomWithHost,
  joinGuest,
  joinRoom,
  participantEntry,
  roomResponse,
  roomStatus,
  settle,
  startServer,
  TestClient,
  type MessageOf,
} from "./helpers/signaling.js";

afterEach(async () => {
  await closeServers();
});

type Snapshot = MessageOf<"room-state"> | MessageOf<"joined">;

function entry(snapshot: Snapshot, id: string) {
  return participantEntry(snapshot, id);
}

async function sendExpectError(
  client: TestClient,
  message: ClientMessage,
  code: string,
): Promise<void> {
  client.send(message);
  const error = await client.waitForError();
  expect(error.code).toBe(code);
}

/** Host (Ada), co-host (Grace), and regular participant (Linus), with cursors aligned. */
async function createModeratedRoom() {
  const ctx = await startServer();
  const { roomId, hostToken, host, hostId } = await createRoomWithHost(ctx.port);
  const cohost = await joinGuest(ctx.port, roomId, "Grace");
  const guest = await joinGuest(ctx.port, roomId, "Linus");
  await host.waitFor("room-state", (m) => m.participants.length === 3);
  await cohost.client.waitFor("room-state", (m) => m.participants.length === 3);
  expect(guest.joined.participants).toHaveLength(3);

  host.send({ type: "set-cohost", participantId: cohost.id, enabled: true });
  await host.waitFor(
    "room-state",
    (m) => entry(m, cohost.id)?.role === "co-host",
  );
  await cohost.client.waitFor("room-state", (m) => m.self.role === "co-host");
  await guest.client.waitFor(
    "room-state",
    (m) => entry(m, cohost.id)?.role === "co-host",
  );
  return { ...ctx, roomId, hostToken, host, hostId, cohost, guest };
}

async function joinWaiter(port: number, roomId: string, name: string) {
  const client = await connect(port);
  client.send({ type: "join", roomId, name });
  const waiting = await client.waitFor("waiting");
  return { client, id: waiting.self.id, name, waiting };
}

describe("device moderation: mute, unmute, camera off, camera on", () => {
  it("force-mutes a guest, refuses re-enable while locked, and ask-unmute clears the lock without enabling", async () => {
    const { server, roomId, host, hostId, cohost, guest } = await createModeratedRoom();

    host.send({ type: "participant-mute", participantId: guest.id });
    const hostState = await host.waitFor(
      "room-state",
      (m) => entry(m, guest.id)?.audioLocked === true,
    );
    expect(entry(hostState, guest.id)?.mediaState).toEqual({
      audioEnabled: false,
      videoEnabled: true,
    });
    const cohostState = await cohost.client.waitFor(
      "room-state",
      (m) => entry(m, guest.id)?.audioLocked === true,
    );
    expect(entry(cohostState, guest.id)?.mediaState.audioEnabled).toBe(false);
    const guestState = await guest.client.waitFor(
      "room-state",
      (m) => entry(m, guest.id)?.audioLocked === true,
    );
    expect(entry(guestState, guest.id)?.mediaState.audioEnabled).toBe(false);
    expect(await guest.client.waitFor("moderation")).toEqual({
      type: "moderation",
      action: "mute",
      byName: "Ada",
      message: "Ada muted you",
    });
    expect(host.all("moderation")).toHaveLength(0);

    // The locked guest cannot re-enable audio through media-state.
    guest.client.send({ type: "media-state", audioEnabled: true, videoEnabled: false });
    const refused = await host.waitFor(
      "room-state",
      (m) => entry(m, guest.id)?.mediaState.videoEnabled === false,
    );
    expect(entry(refused, guest.id)).toMatchObject({
      audioLocked: true,
      mediaState: { audioEnabled: false, videoEnabled: false },
    });
    expect(server.registry.getParticipant(roomId, guest.id)?.mediaState).toEqual({
      audioEnabled: false,
      videoEnabled: false,
    });

    // Ask to unmute clears the lock, keeps audio off, and prompts the target.
    host.send({ type: "participant-ask-unmute", participantId: guest.id });
    const unlocked = await guest.client.waitFor(
      "room-state",
      (m) => entry(m, guest.id)?.audioLocked === false,
    );
    expect(entry(unlocked, guest.id)?.mediaState.audioEnabled).toBe(false);
    await cohost.client.waitFor(
      "room-state",
      (m) => entry(m, guest.id)?.audioLocked === false,
    );
    expect(await guest.client.waitFor("moderation")).toEqual({
      type: "moderation",
      action: "ask-unmute",
      byName: "Ada",
      message: "Ada asked you to unmute",
    });

    // The unlocked participant can now enable their own microphone.
    guest.client.send({ type: "media-state", audioEnabled: true, videoEnabled: false });
    const enabled = await host.waitFor(
      "room-state",
      (m) => entry(m, guest.id)?.mediaState.audioEnabled === true,
    );
    expect(entry(enabled, guest.id)).toMatchObject({
      audioLocked: false,
      mediaState: { audioEnabled: true, videoEnabled: false },
    });
    expect(hostId).not.toBe(guest.id);
  });

  it("turns a guest's camera off without locking it: the guest can re-enable it themselves, and ask-camera-on prompts without enabling", async () => {
    const { roomId, host, hostId, cohost, guest } = await createModeratedRoom();
    void hostId;

    host.send({ type: "participant-camera-off", participantId: guest.id });
    const guestState = await guest.client.waitFor(
      "room-state",
      (m) => entry(m, guest.id)?.mediaState.videoEnabled === false,
    );
    expect(entry(guestState, guest.id)?.mediaState).toEqual({
      audioEnabled: true,
      videoEnabled: false,
    });
    // A forced camera-off is not a lock.
    expect(entry(guestState, guest.id)?.videoLocked).toBe(false);
    await host.waitFor(
      "room-state",
      (m) => entry(m, guest.id)?.mediaState.videoEnabled === false,
    );
    await cohost.client.waitFor(
      "room-state",
      (m) => entry(m, guest.id)?.mediaState.videoEnabled === false,
    );
    expect(await guest.client.waitFor("moderation")).toEqual({
      type: "moderation",
      action: "camera-off",
      byName: "Ada",
      message: "Ada turned off your camera",
    });

    // Only the participant turns their own camera back on — no ask needed.
    guest.client.send({ type: "media-state", audioEnabled: true, videoEnabled: true });
    const enabled = await cohost.client.waitFor(
      "room-state",
      (m) => entry(m, guest.id)?.mediaState.videoEnabled === true,
    );
    expect(entry(enabled, guest.id)?.videoLocked).toBe(false);

    // ask-camera-on sends a prompt but never enables the camera itself.
    host.send({ type: "participant-camera-off", participantId: guest.id });
    await guest.client.waitFor(
      "room-state",
      (m) => entry(m, guest.id)?.mediaState.videoEnabled === false,
    );
    await guest.client.waitFor("moderation");
    host.send({ type: "participant-ask-camera-on", participantId: guest.id });
    const asked = await guest.client.waitFor(
      "room-state",
      (m) => entry(m, guest.id)?.videoLocked === false,
    );
    expect(entry(asked, guest.id)?.mediaState.videoEnabled).toBe(false);
    expect(await guest.client.waitFor("moderation")).toEqual({
      type: "moderation",
      action: "ask-camera-on",
      byName: "Ada",
      message: "Ada asked you to turn on your camera",
    });
    await host.waitFor("room-state", (m) => entry(m, guest.id)?.videoLocked === false);

    guest.client.send({ type: "media-state", audioEnabled: true, videoEnabled: true });
    const enabledAgain = await host.waitFor(
      "room-state",
      (m) => entry(m, guest.id)?.mediaState.videoEnabled === true,
    );
    expect(entry(enabledAgain, guest.id)?.videoLocked).toBe(false);
    void roomId;
  });

  it("Mute All mutes and locks every non-host, including co-hosts, and is host-only", async () => {
    const { server, roomId, host, hostId, cohost, guest } = await createModeratedRoom();

    host.send({ type: "mute-all" });
    const hostState = await host.waitFor(
      "room-state",
      (m) =>
        entry(m, cohost.id)?.audioLocked === true &&
        entry(m, guest.id)?.audioLocked === true,
    );
    expect(entry(hostState, cohost.id)).toMatchObject({
      role: "co-host",
      audioLocked: true,
      mediaState: { audioEnabled: false, videoEnabled: true },
    });
    expect(entry(hostState, guest.id)).toMatchObject({
      audioLocked: true,
      mediaState: { audioEnabled: false, videoEnabled: true },
    });
    // The host is untouched.
    expect(entry(hostState, hostId)).toMatchObject({
      audioLocked: false,
      mediaState: { audioEnabled: true, videoEnabled: true },
    });

    const cohostState = await cohost.client.waitFor(
      "room-state",
      (m) => entry(m, cohost.id)?.audioLocked === true,
    );
    expect(cohostState.self).toEqual({ id: cohost.id, name: "Grace", role: "co-host" });
    expect(entry(cohostState, hostId)?.mediaState.audioEnabled).toBe(true);
    await guest.client.waitFor("room-state", (m) => entry(m, guest.id)?.audioLocked === true);

    expect(await cohost.client.waitFor("moderation")).toEqual({
      type: "moderation",
      action: "mute",
      byName: "Ada",
      message: "Ada muted you",
    });
    expect(await guest.client.waitFor("moderation")).toEqual({
      type: "moderation",
      action: "mute",
      byName: "Ada",
      message: "Ada muted you",
    });
    expect(host.all("moderation")).toHaveLength(0);

    // Muted targets stay locked: they cannot re-enable audio themselves.
    cohost.client.send({ type: "media-state", audioEnabled: true, videoEnabled: true });
    await settle(80);
    expect(server.registry.getParticipant(roomId, cohost.id)?.mediaState.audioEnabled).toBe(false);
    expect(server.registry.getParticipant(roomId, cohost.id)?.mediaState.videoEnabled).toBe(true);
    expect(server.registry.getParticipant(roomId, cohost.id)?.audioLocked).toBe(true);
    expect(server.registry.getParticipant(roomId, hostId)?.mediaState.audioEnabled).toBe(true);

    const hostRoomStatesBefore = host.all("room-state").length;
    const cohostModsBefore = cohost.client.all("moderation").length;
    await sendExpectError(cohost.client, { type: "mute-all" }, "permission-denied");
    await sendExpectError(guest.client, { type: "mute-all" }, "permission-denied");
    await settle(80);
    // Rejected Mute All attempts changed nothing and broadcast nothing.
    expect(host.all("room-state")).toHaveLength(hostRoomStatesBefore);
    expect(cohost.client.all("moderation")).toHaveLength(cohostModsBefore);
    expect(server.registry.getParticipant(roomId, cohost.id)?.audioLocked).toBe(true);
    expect(server.registry.getParticipant(roomId, hostId)?.mediaState.audioEnabled).toBe(true);
  });
});

describe("co-host assignment and permission matrix", () => {
  it("lets the host grant and revoke co-host, updates everyone's role, and rejects everyone else", async () => {
    const { server, port } = await startServer();
    const { roomId, host, hostId } = await createRoomWithHost(port);
    const cohost = await joinGuest(port, roomId, "Grace");
    const guest = await joinGuest(port, roomId, "Linus");
    await host.waitFor("room-state", (m) => m.participants.length === 3);
    await cohost.client.waitFor("room-state", (m) => m.participants.length === 3);
    expect(guest.joined.participants).toHaveLength(3);

    // Host promotes Grace.
    host.send({ type: "set-cohost", participantId: cohost.id, enabled: true });
    const hostState = await host.waitFor("room-state", (m) => entry(m, cohost.id)?.role === "co-host");
    expect(entry(hostState, cohost.id)?.role).toBe("co-host");
    expect(hostState.participants.filter((p) => p.role === "host")).toHaveLength(1);
    const graceState = await cohost.client.waitFor("room-state", (m) => m.self.role === "co-host");
    expect(graceState.self).toEqual({ id: cohost.id, name: "Grace", role: "co-host" });
    const linusState = await guest.client.waitFor("room-state", (m) => entry(m, cohost.id)?.role === "co-host");
    expect(linusState.participants.map((p) => p.role)).toEqual(["host", "co-host", "participant"]);

    // Host cannot assign/remove their own role or target unknown IDs.
    await sendExpectError(host, { type: "set-cohost", participantId: hostId, enabled: false }, "participant-not-found");
    await sendExpectError(host, { type: "set-cohost", participantId: hostId, enabled: true }, "participant-not-found");
    await sendExpectError(host, { type: "set-cohost", participantId: "nobody", enabled: true }, "participant-not-found");

    // Co-host and participant cannot assign co-host roles.
    const hostStatesBefore = host.all("room-state").length;
    await sendExpectError(cohost.client, { type: "set-cohost", participantId: guest.id, enabled: true }, "permission-denied");
    await sendExpectError(guest.client, { type: "set-cohost", participantId: guest.id, enabled: true }, "permission-denied");
    await settle(60);
    expect(serverParticipant(server, roomId, guest.id)?.role).toBe("participant");
    expect(serverParticipant(server, roomId, cohost.id)?.role).toBe("co-host");
    expect(host.all("room-state")).toHaveLength(hostStatesBefore);

    // The newly promoted co-host can manage settings; the regular participant cannot.
    cohost.client.send({ type: "lock", locked: true });
    await guest.client.waitFor("room-state", (m) => m.settings.locked === true);
    await sendExpectError(guest.client, { type: "lock", locked: false }, "permission-denied");
    cohost.client.send({ type: "lock", locked: false });
    await host.waitFor("room-state", (m) => m.settings.locked === false);

    // Host demotes Grace back to participant.
    host.send({ type: "set-cohost", participantId: cohost.id, enabled: false });
    const demoted = await cohost.client.waitFor("room-state", (m) => m.self.role === "participant");
    expect(demoted.self.role).toBe("participant");
    await guest.client.waitFor("room-state", (m) => entry(m, cohost.id)?.role === "participant");
    await sendExpectError(cohost.client, { type: "lock", locked: true }, "permission-denied");
  });

  it("enforces co-host target limits and participant/host/unknown/self error codes for every targeted action", async () => {
    const { server, port } = await startServer();
    const { roomId, host, hostId } = await createRoomWithHost(port);
    const c1 = await joinGuest(port, roomId, "Cora");
    const c2 = await joinGuest(port, roomId, "Carl");
    const guest = await joinGuest(port, roomId, "Gina");

    host.send({ type: "set-cohost", participantId: c1.id, enabled: true });
    host.send({ type: "set-cohost", participantId: c2.id, enabled: true });
    const promoted = await host.waitFor(
      "room-state",
      (m) => m.participants.filter((p) => p.role === "co-host").length === 2,
    );
    expect(promoted.participants).toHaveLength(4);
    await c1.client.waitFor(
      "room-state",
      (m) => m.participants.filter((p) => p.role === "co-host").length === 2,
    );
    await c2.client.waitFor(
      "room-state",
      (m) => m.participants.filter((p) => p.role === "co-host").length === 2,
    );
    await guest.client.waitFor(
      "room-state",
      (m) => m.participants.filter((p) => p.role === "co-host").length === 2,
    );

    const actions: Array<{ name: string; build: (targetId: string) => ClientMessage }> = [
      { name: "participant-mute", build: (id) => ({ type: "participant-mute", participantId: id }) },
      { name: "participant-ask-unmute", build: (id) => ({ type: "participant-ask-unmute", participantId: id }) },
      { name: "participant-camera-off", build: (id) => ({ type: "participant-camera-off", participantId: id }) },
      { name: "participant-ask-camera-on", build: (id) => ({ type: "participant-ask-camera-on", participantId: id }) },
      { name: "participant-chat-block", build: (id) => ({ type: "participant-chat-block", participantId: id, blocked: true }) },
      { name: "kick", build: (id) => ({ type: "kick", participantId: id }) },
    ];

    for (const action of actions) {
      // Co-host targeting the host or another co-host.
      await sendExpectError(c1.client, action.build(hostId), "permission-denied");
      await sendExpectError(c1.client, action.build(c2.id), "permission-denied");
      // Self and unknown targets.
      await sendExpectError(c1.client, action.build(c1.id), "participant-not-found");
      await sendExpectError(c1.client, action.build("nobody"), "participant-not-found");
      // Regular participant as actor.
      await sendExpectError(guest.client, action.build(c2.id), "permission-denied");
      await sendExpectError(guest.client, action.build(hostId), "permission-denied");
      // Host targeting self or unknown.
      await sendExpectError(host, action.build(hostId), "participant-not-found");
      await sendExpectError(host, action.build("nobody"), "participant-not-found");
    }
    await settle(80);

    // Rejected commands left room state and membership untouched.
    const room = server.registry.getRoom(roomId);
    expect(room?.participants.size).toBe(4);
    for (const participant of room?.participants.values() ?? []) {
      expect(participant.audioLocked).toBe(false);
      expect(participant.videoLocked).toBe(false);
      expect(participant.chatBlocked).toBe(false);
      expect(participant.mediaState).toEqual({ audioEnabled: true, videoEnabled: true });
    }
    expect(room?.participants.get(hostId)?.role).toBe("host");
    expect(room?.participants.get(c1.id)?.role).toBe("co-host");
    expect(room?.participants.get(c2.id)?.role).toBe("co-host");
    expect(room?.participants.get(guest.id)?.role).toBe("participant");
    expect(host.all("moderation")).toHaveLength(0);

    // Allowed: host moderates a co-host.
    host.send({ type: "participant-mute", participantId: c1.id });
    await c1.client.waitFor("room-state", (m) => entry(m, c1.id)?.audioLocked === true);
    expect(await c1.client.waitFor("moderation")).toEqual({
      type: "moderation",
      action: "mute",
      byName: "Ada",
      message: "Ada muted you",
    });
    host.send({ type: "participant-camera-off", participantId: c2.id });
    await c2.client.waitFor(
      "room-state",
      (m) =>
        entry(m, c2.id)?.mediaState.videoEnabled === false &&
        entry(m, c2.id)?.videoLocked === false,
    );
    host.send({ type: "participant-chat-block", participantId: c1.id, blocked: true });
    await c1.client.waitFor("room-state", (m) => entry(m, c1.id)?.chatBlocked === true);

    // Allowed: co-host moderates a regular participant, attributed to the co-host.
    c2.client.send({ type: "participant-mute", participantId: guest.id });
    const guestState = await guest.client.waitFor("room-state", (m) => entry(m, guest.id)?.audioLocked === true);
    expect(entry(guestState, guest.id)?.mediaState.audioEnabled).toBe(false);
    expect(await guest.client.waitFor("moderation")).toEqual({
      type: "moderation",
      action: "mute",
      byName: "Carl",
      message: "Carl muted you",
    });
    c2.client.send({ type: "participant-ask-unmute", participantId: guest.id });
    await guest.client.waitFor("room-state", (m) => entry(m, guest.id)?.audioLocked === false);
    expect(await guest.client.waitFor("moderation")).toEqual({
      type: "moderation",
      action: "ask-unmute",
      byName: "Carl",
      message: "Carl asked you to unmute",
    });
    await host.waitFor("room-state", (m) => entry(m, guest.id)?.audioLocked === false);
  });
});

function serverParticipant(
  server: Awaited<ReturnType<typeof startServer>>["server"],
  roomId: string,
  participantId: string,
) {
  return server.registry.getParticipant(roomId, participantId);
}

describe("chat broadcast and moderation", () => {
  it("broadcasts chat to every admitted participant including the sender, validates length, and keeps no history", async () => {
    const { port } = await startServer();
    const { roomId, host, hostId } = await createRoomWithHost(port);
    const g1 = await joinGuest(port, roomId, "Grace");
    const g2 = await joinGuest(port, roomId, "Linus");
    await host.waitFor("room-state", (m) => m.participants.length === 3);
    await g1.client.waitFor("room-state", (m) => m.participants.length === 3);
    expect(g2.joined.participants).toHaveLength(3);

    host.send({ type: "chat", text: "  Hello everyone  " });
    const hostCopy = await host.waitFor("chat");
    expect(hostCopy.message).toEqual({
      id: expect.any(String),
      from: hostId,
      name: "Ada",
      text: "Hello everyone",
      sentAt: expect.any(Number),
    });
    expect(Number.isFinite(hostCopy.message.sentAt)).toBe(true);
    expect((await g1.client.waitFor("chat")).message).toEqual(hostCopy.message);
    expect((await g2.client.waitFor("chat")).message).toEqual(hostCopy.message);

    g1.client.send({ type: "chat", text: "Hi Ada" });
    const fromGrace = await g2.client.waitFor("chat");
    expect(fromGrace.message).toMatchObject({ from: g1.id, name: "Grace", text: "Hi Ada" });
    expect(fromGrace.message.id).not.toBe(hostCopy.message.id);
    await host.waitFor("chat");
    await g1.client.waitFor("chat");

    // Empty / whitespace-only / over-long text is rejected without broadcast.
    for (const text of ["", "   \n\t ", "x".repeat(2001), "😀".repeat(2001)]) {
      await sendExpectError(g1.client, { type: "chat", text }, "invalid-message");
    }
    await settle(60);
    expect(host.all("chat")).toHaveLength(2);
    expect(g2.client.all("chat")).toHaveLength(2);

    // Exactly 2000 code points is allowed for everyone, including the sender.
    const longText = "y".repeat(2000);
    g2.client.send({ type: "chat", text: longText });
    const longAtHost = await host.waitFor("chat", (m) => m.message.text.length === 2000);
    expect(longAtHost.message).toMatchObject({ from: g2.id, name: "Linus", text: longText });
    await g1.client.waitFor("chat", (m) => m.message.text.length === 2000);
    await g2.client.waitFor("chat", (m) => m.message.text.length === 2000);

    // A late joiner receives no chat history.
    const late = await joinGuest(port, roomId, "Margaret");
    await settle(80);
    expect(late.client.messages.map((m) => m.type)).toEqual(["joined"]);
  });

  it("lets moderators disable and re-enable chat for everyone and rejects participant attempts", async () => {
    const { host, cohost, guest } = await createModeratedRoom();

    await sendExpectError(guest.client, { type: "chat-enabled", enabled: false }, "permission-denied");
    await sendExpectError(cohost.client, { type: "chat-enabled", enabled: "no" as unknown as boolean }, "invalid-message");

    host.send({ type: "chat-enabled", enabled: false });
    const hostState = await host.waitFor("room-state", (m) => m.settings.chatEnabled === false);
    expect(hostState.settings.chatEnabled).toBe(false);
    await cohost.client.waitFor("room-state", (m) => m.settings.chatEnabled === false);
    await guest.client.waitFor("room-state", (m) => m.settings.chatEnabled === false);

    for (const sender of [host, cohost.client, guest.client]) {
      await sendExpectError(sender, { type: "chat", text: "anyone there?" }, "chat-disabled");
    }
    await settle(60);
    expect(host.all("chat")).toHaveLength(0);

    // A co-host may re-enable chat.
    cohost.client.send({ type: "chat-enabled", enabled: true });
    await cohost.client.waitFor("room-state", (m) => m.settings.chatEnabled === true);
    await host.waitFor("room-state", (m) => m.settings.chatEnabled === true);
    await guest.client.waitFor("room-state", (m) => m.settings.chatEnabled === true);

    guest.client.send({ type: "chat", text: "we are back" });
    expect((await host.waitFor("chat")).message).toMatchObject({
      from: guest.id,
      name: "Linus",
      text: "we are back",
    });
    await cohost.client.waitFor("chat");
    await guest.client.waitFor("chat");
  });

  it("blocks and unblocks a participant's chat: blocked users read but cannot send, blocks survive global toggles and role changes, and reset on rejoin", async () => {
    const { port, roomId, host, hostId, cohost, guest } = await createModeratedRoom();

    // Co-host cannot block the host or another co-host.
    await sendExpectError(
      cohost.client,
      { type: "participant-chat-block", participantId: hostId, blocked: true },
      "permission-denied",
    );
    await sendExpectError(
      cohost.client,
      { type: "participant-chat-block", participantId: cohost.id, blocked: true },
      "participant-not-found",
    );

    host.send({ type: "participant-chat-block", participantId: guest.id, blocked: true });
    const blockedState = await guest.client.waitFor(
      "room-state",
      (m) => entry(m, guest.id)?.chatBlocked === true,
    );
    expect(blockedState.participants.map((p) => p.name)).toEqual(["Ada", "Grace", "Linus"]);
    await host.waitFor("room-state", (m) => entry(m, guest.id)?.chatBlocked === true);
    await cohost.client.waitFor("room-state", (m) => entry(m, guest.id)?.chatBlocked === true);
    expect(await guest.client.waitFor("moderation")).toEqual({
      type: "moderation",
      action: "chat-blocked",
      byName: "Ada",
      message: "Ada blocked your chat",
    });

    await sendExpectError(guest.client, { type: "chat", text: "blocked?" }, "chat-blocked");

    // Blocked users still receive messages from others.
    host.send({ type: "chat", text: "still here" });
    expect((await guest.client.waitFor("chat")).message).toMatchObject({ text: "still here" });
    await cohost.client.waitFor("chat");
    await host.waitFor("chat");

    // The block persists across a global chat toggle.
    cohost.client.send({ type: "chat-enabled", enabled: false });
    await guest.client.waitFor(
      "room-state",
      (m) => m.settings.chatEnabled === false && entry(m, guest.id)?.chatBlocked === true,
    );
    host.send({ type: "chat-enabled", enabled: true });
    await guest.client.waitFor(
      "room-state",
      (m) => m.settings.chatEnabled === true && entry(m, guest.id)?.chatBlocked === true,
    );

    // The block persists when the target is promoted to co-host.
    host.send({ type: "set-cohost", participantId: guest.id, enabled: true });
    const promoted = await guest.client.waitFor("room-state", (m) => m.self.role === "co-host");
    expect(entry(promoted, guest.id)?.chatBlocked).toBe(true);
    await sendExpectError(guest.client, { type: "chat", text: "as co-host" }, "chat-blocked");
    await host.waitFor("room-state", (m) => entry(m, guest.id)?.role === "co-host");
    await cohost.client.waitFor("room-state", (m) => entry(m, guest.id)?.role === "co-host");

    // Host unblocks; the target can send again.
    host.send({ type: "participant-chat-block", participantId: guest.id, blocked: false });
    const unblocked = await guest.client.waitFor("room-state", (m) => entry(m, guest.id)?.chatBlocked === false);
    expect(entry(unblocked, guest.id)?.role).toBe("co-host");
    expect(await guest.client.waitFor("moderation")).toEqual({
      type: "moderation",
      action: "chat-unblocked",
      byName: "Ada",
      message: "Ada unblocked your chat",
    });
    guest.client.send({ type: "chat", text: "unblocked and promoted" });
    expect((await host.waitFor("chat")).message).toMatchObject({ text: "unblocked and promoted" });
    await cohost.client.waitFor("chat");
    await guest.client.waitFor("chat");

    // Demote back; a co-host can now block/unblock the regular participant.
    host.send({ type: "set-cohost", participantId: guest.id, enabled: false });
    await cohost.client.waitFor("room-state", (m) => entry(m, guest.id)?.role === "participant");
    await guest.client.waitFor("room-state", (m) => m.self.role === "participant");
    cohost.client.send({ type: "participant-chat-block", participantId: guest.id, blocked: true });
    await guest.client.waitFor("room-state", (m) => entry(m, guest.id)?.chatBlocked === true);
    expect(await guest.client.waitFor("moderation")).toEqual({
      type: "moderation",
      action: "chat-blocked",
      byName: "Grace",
      message: "Grace blocked your chat",
    });
    cohost.client.send({ type: "participant-chat-block", participantId: guest.id, blocked: false });
    await guest.client.waitFor("room-state", (m) => entry(m, guest.id)?.chatBlocked === false);

    // Block, leave, and rejoin: the fresh participant has no leftover block.
    host.send({ type: "participant-chat-block", participantId: guest.id, blocked: true });
    await guest.client.waitFor("room-state", (m) => entry(m, guest.id)?.chatBlocked === true);
    guest.client.send({ type: "leave" });
    await guest.client.closed;
    await host.waitFor("room-state", (m) => m.participants.length === 2);
    const returning = await joinGuest(port, roomId, "Linus");
    expect(entry(returning.joined, returning.id)?.chatBlocked).toBe(false);
    returning.client.send({ type: "chat", text: "fresh start" });
    expect((await host.waitFor("chat")).message).toMatchObject({ text: "fresh start" });
    void port;
  });
});

describe("waiting room management over WebSocket", () => {
  it("admits and rejects waiters with moderator attribution, filters the waiting list, and rejects participants", async () => {
    const { port } = await startServer();
    const { roomId, host, hostId } = await createRoomWithHost(port);
    const cohost = await joinGuest(port, roomId, "Grace");
    const regular = await joinGuest(port, roomId, "Linus");
    await host.waitFor("room-state", (m) => m.participants.length === 3);
    await cohost.client.waitFor("room-state", (m) => m.participants.length === 3);
    expect(regular.joined.participants).toHaveLength(3);
    host.send({ type: "set-cohost", participantId: cohost.id, enabled: true });
    await host.waitFor("room-state", (m) => entry(m, cohost.id)?.role === "co-host");
    await cohost.client.waitFor("room-state", (m) => m.self.role === "co-host");
    await regular.client.waitFor("room-state", (m) => entry(m, cohost.id)?.role === "co-host");

    host.send({ type: "waiting-room", enabled: true });
    await host.waitFor("room-state", (m) => m.settings.waitingRoomEnabled === true);
    await cohost.client.waitFor("room-state", (m) => m.settings.waitingRoomEnabled === true);
    await regular.client.waitFor("room-state", (m) => m.settings.waitingRoomEnabled === true);

    // Three visitors wait; the regular participant never sees any waiting list.
    const w1 = await joinWaiter(port, roomId, "Walter");
    await host.waitFor("room-state", (m) => m.waiting.length === 1);
    await cohost.client.waitFor("room-state", (m) => m.waiting.length === 1);
    await regular.client.waitFor("room-state"); // non-moderators get room-state with no waiting list
    const w2 = await joinWaiter(port, roomId, "Wendy");
    const w3 = await joinWaiter(port, roomId, "Wanda");
    const fullList = await host.waitFor("room-state", (m) => m.waiting.length === 3);
    expect(fullList.waiting).toEqual([
      { id: w1.id, name: "Walter" },
      { id: w2.id, name: "Wendy" },
      { id: w3.id, name: "Wanda" },
    ]);
    const cohostList = await cohost.client.waitFor("room-state", (m) => m.waiting.length === 3);
    expect(cohostList.waiting.map((w) => w.name)).toEqual(["Walter", "Wendy", "Wanda"]);
    await settle(60);
    for (const state of regular.client.all("room-state")) {
      expect(state.waiting).toEqual([]);
    }
    expect(regular.client.messages.some((m) => m.type === "waiting")).toBe(false);

    // Regular participant cannot manage the waiting room.
    await sendExpectError(regular.client, { type: "admit", waitingId: w1.id }, "permission-denied");
    await sendExpectError(regular.client, { type: "reject", waitingId: w1.id }, "permission-denied");
    await sendExpectError(regular.client, { type: "waiting-room", enabled: false }, "permission-denied");

    // Unknown waiters.
    await sendExpectError(cohost.client, { type: "admit", waitingId: "nobody" }, "waiting-not-found");
    await sendExpectError(cohost.client, { type: "reject", waitingId: "nobody" }, "waiting-not-found");

    // A co-host admits Walter: he receives `joined` on the same socket and joins the call.
    cohost.client.send({ type: "admit", waitingId: w1.id });
    const walterJoined = await w1.client.waitFor("joined");
    expect(walterJoined.roomId).toBe(roomId);
    expect(walterJoined.self).toEqual({ id: w1.id, name: "Walter", role: "participant" });
    expect(walterJoined.participants.map((p) => p.id)).toEqual([
      hostId,
      cohost.id,
      regular.id,
      w1.id,
    ]);
    expect(walterJoined.waiting).toEqual([]);
    expect(walterJoined.settings.waitingRoomEnabled).toBe(true);
    const afterAdmit = await host.waitFor("room-state", (m) => m.participants.length === 4);
    expect(afterAdmit.waiting.map((w) => w.name)).toEqual(["Wendy", "Wanda"]);
    const regularAfterAdmit = await regular.client.waitFor("room-state", (m) => m.participants.length === 4);
    expect(regularAfterAdmit.waiting).toEqual([]);
    await cohost.client.waitFor(
      "room-state",
      (m) => m.participants.length === 4 && m.waiting.length === 2,
    );

    // The admitted waiter can now signal and chat.
    w1.client.send({
      type: "offer",
      to: consistentId(walterJoined.participants, "Grace"),
      sdp: "fresh-offer",
    });
    expect(await cohost.client.waitFor("offer")).toEqual({
      type: "offer",
      from: w1.id,
      sdp: "fresh-offer",
    });

    // The host rejects Wendy: she is removed, closed with 4005, and leaves the list.
    host.send({ type: "reject", waitingId: w2.id });
    expect(await w2.client.waitFor("removed")).toEqual({
      type: "removed",
      reason: "waiting-rejected",
      byId: hostId,
      byName: "Ada",
    });
    expect(await w2.client.closed).toMatchObject({ code: 4005 });
    const afterReject = await host.waitFor("room-state", (m) => m.waiting.length === 1);
    expect(afterReject.waiting.map((w) => w.name)).toEqual(["Wanda"]);
    await cohost.client.waitFor("room-state", (m) => m.waiting.length === 1);
    await regular.client.waitFor("room-state", (m) => m.participants.length === 4); // still 4 admitted; no waiting list for participants
    await settle(60);
    expect(w2.client.messages.map((m) => m.type)).toEqual(["waiting", "removed"]);

    // Admit the last waiter, then disable the waiting room.
    host.send({ type: "admit", waitingId: w3.id });
    const wandaJoined = await w3.client.waitFor("joined");
    expect(wandaJoined.self).toEqual({ id: w3.id, name: "Wanda", role: "participant" });
    await host.waitFor("room-state", (m) => m.participants.length === 5 && m.waiting.length === 0);
    await regular.client.waitFor("room-state", (m) => m.participants.length === 5);

    cohost.client.send({ type: "waiting-room", enabled: false });
    await host.waitFor(
      "room-state",
      (m) => m.settings.waitingRoomEnabled === false && m.waiting.length === 0,
    );
    await regular.client.waitFor(
      "room-state",
      (m) => m.settings.waitingRoomEnabled === false && m.participants.length === 5,
    );
    // Everyone admitted (including the former waiters) sees the setting change.
    expect(
      (await w1.client.waitFor("room-state", (m) => m.settings.waitingRoomEnabled === false))
        .settings.waitingRoomEnabled,
    ).toBe(false);
    expect(
      (await w3.client.waitFor("room-state", (m) => m.settings.waitingRoomEnabled === false))
        .settings.waitingRoomEnabled,
    ).toBe(false);
    expect(hostId).not.toBe(cohost.id);
  });

  it("disabling the waiting room auto-admits all waiters in arrival order even when locked", async () => {
    const { server, port } = await startServer();
    const { roomId, host, hostId } = await createRoomWithHost(port);
    host.send({ type: "waiting-room", enabled: true });
    await host.waitFor("room-state");

    const w1 = await joinWaiter(port, roomId, "First");
    const w2 = await joinWaiter(port, roomId, "Second");
    const w3 = await joinWaiter(port, roomId, "Third");
    await host.waitFor("room-state", (m) => m.waiting.length === 3);

    host.send({ type: "lock", locked: true });
    await host.waitFor("room-state", (m) => m.settings.locked === true);
    await settle(40);
    for (const waiter of [w1, w2, w3]) {
      expect(waiter.client.messages.map((m) => m.type)).toEqual(["waiting"]);
    }

    host.send({ type: "waiting-room", enabled: false });
    const j1 = await w1.client.waitFor("joined");
    const j2 = await w2.client.waitFor("joined");
    const j3 = await w3.client.waitFor("joined");
    expect([j1.self.name, j2.self.name, j3.self.name]).toEqual(["First", "Second", "Third"]);
    for (const joined of [j1, j2, j3]) {
      expect(joined.self.role).toBe("participant");
      expect(joined.settings).toEqual({ locked: true, waitingRoomEnabled: false, chatEnabled: true });
      expect(joined.participants.map((p) => p.id)).toEqual([hostId, w1.id, w2.id, w3.id]);
    }
    const state = await host.waitFor("room-state", (m) => m.participants.length === 4);
    expect(state.participants.map((p) => p.name)).toEqual(["Ada", "First", "Second", "Third"]);
    expect(state.settings).toEqual({ locked: true, waitingRoomEnabled: false, chatEnabled: true });
    expect(state.waiting).toEqual([]);
    expect(server.registry.getRoomInfo(roomId)).toMatchObject({
      participantCount: 4,
      locked: true,
      waitingRoomEnabled: false,
    });
    // Auto-admitted visitors can immediately signal each other.
    w2.client.send({ type: "offer", to: w3.id, sdp: "mesh-link" });
    expect(await w3.client.waitFor("offer")).toEqual({
      type: "offer",
      from: w2.id,
      sdp: "mesh-link",
    });
  });

  it("auto-admits only up to the optional cap and rejects overflow waiters with room-full and 4002", async () => {
    const { server, port } = await startServer({ maxParticipants: 2 });
    const { roomId, host, hostId } = await createRoomWithHost(port);
    host.send({ type: "waiting-room", enabled: true });
    await host.waitFor("room-state");

    const w1 = await joinWaiter(port, roomId, "First");
    const w2 = await joinWaiter(port, roomId, "Second");
    const w3 = await joinWaiter(port, roomId, "Third");
    await host.waitFor("room-state", (m) => m.waiting.length === 3);

    host.send({ type: "waiting-room", enabled: false });
    const joined = await w1.client.waitFor("joined");
    expect(joined.participants.map((p) => p.id)).toEqual([hostId, w1.id]);

    for (const overflow of [w2, w3]) {
      const error = await overflow.client.waitForError();
      expect(error.code).toBe("room-full");
      expect(await overflow.client.closed).toMatchObject({ code: CLOSE_CODES.ROOM_FULL });
      await settle(30);
      expect(overflow.client.messages.map((m) => m.type)).toEqual(["waiting", "error"]);
    }
    const state = await host.waitFor("room-state", (m) => m.participants.length === 2);
    expect(state.waiting).toEqual([]);
    expect(state.settings.waitingRoomEnabled).toBe(false);
    expect(server.registry.getRoomInfo(roomId)).toMatchObject({
      participantCount: 2,
      maxParticipants: 2,
      full: true,
    });
  });

  it("returning room-full at the optional cap leaves the admitted count unchanged and the waiter queued", async () => {
    const { server, port } = await startServer({ maxParticipants: 2 });
    const { roomId, host } = await createRoomWithHost(port);
    host.send({ type: "waiting-room", enabled: true });
    await host.waitFor("room-state");

    const w1 = await joinWaiter(port, roomId, "First");
    const w2 = await joinWaiter(port, roomId, "Second");
    await host.waitFor("room-state", (m) => m.waiting.length === 2);

    host.send({ type: "admit", waitingId: w1.id });
    const joined = await w1.client.waitFor("joined");
    expect(joined.self.id).toBe(w1.id);
    await host.waitFor("room-state", (m) => m.participants.length === 2 && m.waiting.length === 1);

    host.send({ type: "admit", waitingId: w2.id });
    expect((await host.waitForError()).code).toBe("room-full");
    await settle(60);
    // The overflow waiter stays queued and does not receive joined or removed.
    expect(w2.client.messages.map((m) => m.type)).toEqual(["waiting"]);
    expect(server.registry.getRoom(roomId)?.waiting.has(w2.id)).toBe(true);
    expect(server.registry.getRoomInfo(roomId)?.participantCount).toBe(2);

    // Once a seat frees up, the queued waiter can be admitted.
    joined.self.id;
    host.send({ type: "leave" });
    await host.closed;
  });
});

function consistentId(
  participants: Array<{ id: string; name: string }>,
  name: string,
): string {
  const match = participants.find((participant) => participant.name === name);
  if (!match) throw new Error(`No participant named ${name}`);
  return match.id;
}

describe("kick and removal", () => {
  it("lets the host kick a co-host and a participant, lets a co-host kick a regular participant, and resets locks/blocks on rejoin", async () => {
    const { port, roomId, host, hostId, cohost, guest } = await createModeratedRoom();

    // Host locks the guest's mic and blocks chat before kicking.
    host.send({ type: "participant-mute", participantId: guest.id });
    await guest.client.waitFor("room-state", (m) => entry(m, guest.id)?.audioLocked === true);
    host.send({ type: "participant-chat-block", participantId: guest.id, blocked: true });
    await guest.client.waitFor(
      "room-state",
      (m) => entry(m, guest.id)?.chatBlocked === true && entry(m, guest.id)?.audioLocked === true,
    );
    await host.waitFor("room-state", (m) => entry(m, guest.id)?.chatBlocked === true);
    await cohost.client.waitFor("room-state", (m) => entry(m, guest.id)?.chatBlocked === true);

    host.send({ type: "kick", participantId: guest.id });
    expect(await guest.client.waitFor("removed")).toEqual({
      type: "removed",
      reason: "kicked",
      byId: hostId,
      byName: "Ada",
    });
    expect(await guest.client.closed).toMatchObject({ code: 4006 });
    const afterKick = await host.waitFor("room-state", (m) => m.participants.length === 2);
    expect(afterKick.participants.map((p) => p.id)).toEqual([hostId, cohost.id]);
    const cohostAfterKick = await cohost.client.waitFor("room-state", (m) => m.participants.length === 2);
    expect(cohostAfterKick.participants.some((p) => p.id === guest.id)).toBe(false);
    await settle(60);
    expect(guest.client.messages.map((m) => m.type)).toEqual([
      "joined", // initial admission
      "room-state", // co-host promotion of Grace
      "room-state", // force mute
      "moderation", // mute notice
      "room-state", // chat block
      "moderation", // chat-blocked notice
      "removed", // kick
    ]);
    // No events reach the removed socket after removal.
    const removedCount = guest.client.messages.length;
    await settle(60);
    expect(guest.client.messages).toHaveLength(removedCount);

    // Kicks are not bans: the guest rejoins fresh, with no leftover locks or blocks.
    const returning = await joinGuest(port, roomId, "Linus");
    expect(returning.joined.self.role).toBe("participant");
    expect(entry(returning.joined, returning.id)).toMatchObject({
      audioLocked: false,
      videoLocked: false,
      chatBlocked: false,
      mediaState: { audioEnabled: true, videoEnabled: true },
    });
    await host.waitFor("room-state", (m) => m.participants.length === 3);
    await cohost.client.waitFor("room-state", (m) => m.participants.length === 3);
    returning.client.send({ type: "chat", text: "I am back" });
    expect((await host.waitFor("chat")).message).toMatchObject({ text: "I am back" });
    await cohost.client.waitFor("chat");
    await returning.client.waitFor("chat");

    // A co-host can kick a regular participant, with the co-host as actor.
    cohost.client.send({ type: "kick", participantId: returning.id });
    expect(await returning.client.waitFor("removed")).toEqual({
      type: "removed",
      reason: "kicked",
      byId: cohost.id,
      byName: "Grace",
    });
    expect(await returning.client.closed).toMatchObject({ code: 4006 });
    const afterCohostKick = await host.waitFor("room-state", (m) => m.participants.length === 2);
    expect(afterCohostKick.participants.map((p) => p.id)).toEqual([hostId, cohost.id]);

    // The host can kick a co-host too.
    host.send({ type: "kick", participantId: cohost.id });
    expect(await cohost.client.waitFor("removed")).toEqual({
      type: "removed",
      reason: "kicked",
      byId: hostId,
      byName: "Ada",
    });
    expect(await cohost.client.closed).toMatchObject({ code: 4006 });
    const alone = await host.waitFor("room-state", (m) => m.participants.length === 1);
    expect(alone.self).toEqual({ id: hostId, name: "Ada", role: "host" });
    expect(alone.participants.map((p) => p.id)).toEqual([hostId]);
  });

  it("prevents kicking the host, co-hosts kicking co-hosts, and self-kicks", async () => {
    const { server, port } = await startServer();
    const { roomId, host, hostId } = await createRoomWithHost(port);
    const c1 = await joinGuest(port, roomId, "Cora");
    const c2 = await joinGuest(port, roomId, "Carl");
    const guest = await joinGuest(port, roomId, "Gina");
    host.send({ type: "set-cohost", participantId: c1.id, enabled: true });
    host.send({ type: "set-cohost", participantId: c2.id, enabled: true });
    await host.waitFor(
      "room-state",
      (m) => m.participants.filter((p) => p.role === "co-host").length === 2,
    );
    await c1.client.waitFor(
      "room-state",
      (m) => m.participants.filter((p) => p.role === "co-host").length === 2,
    );
    await c2.client.waitFor(
      "room-state",
      (m) => m.participants.filter((p) => p.role === "co-host").length === 2,
    );
    await guest.client.waitFor(
      "room-state",
      (m) => m.participants.filter((p) => p.role === "co-host").length === 2,
    );

    await sendExpectError(c1.client, { type: "kick", participantId: hostId }, "permission-denied");
    await sendExpectError(c1.client, { type: "kick", participantId: c2.id }, "permission-denied");
    await sendExpectError(host, { type: "kick", participantId: hostId }, "participant-not-found");
    await sendExpectError(c1.client, { type: "kick", participantId: c1.id }, "participant-not-found");
    await sendExpectError(c1.client, { type: "kick", participantId: "nobody" }, "participant-not-found");
    await sendExpectError(guest.client, { type: "kick", participantId: guest.id }, "permission-denied");
    await sendExpectError(guest.client, { type: "kick", participantId: hostId }, "permission-denied");
    await settle(80);

    expect(server.registry.getRoomInfo(roomId)?.participantCount).toBe(4);
    expect([host, c1.client, c2.client, guest.client].every((c) => c.ws.readyState === WebSocket.OPEN)).toBe(true);
    expect(host.all("removed")).toHaveLength(0);
  });
});

describe("ending the meeting for everyone and host transfer", () => {
  it("lets only the host end the meeting; every admitted participant and waiter gets removed(meeting-ended) and 4007, and the room disappears", async () => {
    const { server, port } = await startServer();
    const { roomId, host, hostId } = await createRoomWithHost(port);
    const cohost = await joinGuest(port, roomId, "Grace");
    const regular = await joinGuest(port, roomId, "Linus");
    await host.waitFor("room-state", (m) => m.participants.length === 3);
    await cohost.client.waitFor("room-state", (m) => m.participants.length === 3);
    expect(regular.joined.participants).toHaveLength(3);
    host.send({ type: "set-cohost", participantId: cohost.id, enabled: true });
    await host.waitFor("room-state", (m) => entry(m, cohost.id)?.role === "co-host");
    await cohost.client.waitFor("room-state", (m) => m.self.role === "co-host");
    await regular.client.waitFor("room-state", (m) => entry(m, cohost.id)?.role === "co-host");
    host.send({ type: "waiting-room", enabled: true });
    await host.waitFor("room-state", (m) => m.settings.waitingRoomEnabled === true);
    const waiter = await joinWaiter(port, roomId, "Walter");
    await host.waitFor("room-state", (m) => m.waiting.length === 1);

    // Non-hosts are denied and nothing changes.
    await sendExpectError(cohost.client, { type: "end-meeting" }, "permission-denied");
    await sendExpectError(regular.client, { type: "end-meeting" }, "permission-denied");
    await settle(60);
    expect(server.registry.getRoom(roomId)).toBeDefined();
    expect(
      [host, cohost.client, regular.client, waiter.client].every(
        (client) => client.ws.readyState === WebSocket.OPEN,
      ),
    ).toBe(true);
    expect(host.all("removed")).toHaveLength(0);

    host.send({ type: "end-meeting" });
    const expected = {
      type: "removed",
      reason: "meeting-ended",
      byId: hostId,
      byName: "Ada",
    } as const;
    for (const client of [host, cohost.client, regular.client, waiter.client]) {
      expect(await client.waitFor("removed")).toEqual(expected);
      expect(await client.closed).toMatchObject({ code: 4007 });
    }
    // The host's own copy carries their own ID.
    const hostRemoved = host.all("removed")[0];
    expect(hostRemoved.reason).toBe("meeting-ended");
    expect(hostRemoved.byId).toBe(hostId);

    // The room is gone immediately: REST 404, registry null, later joins not found.
    expect(server.registry.getRoom(roomId)).toBeUndefined();
    expect(await roomStatus(port, roomId)).toBe(404);
    const lookup = await roomResponse(port, roomId);
    expect(lookup.body).toEqual({ error: "room-not-found" });

    const late = await connect(port);
    late.send({ type: "join", roomId, name: "Latecomer" });
    expect((await late.waitForError()).code).toBe("room-not-found");
    expect(await late.closed).toMatchObject({ code: 4001 });

    // No further events after the end frames.
    const counts = [host, cohost.client, regular.client, waiter.client].map(
      (client) => client.messages.length,
    );
    await settle(80);
    expect(
      [host, cohost.client, regular.client, waiter.client].map((client) => client.messages.length),
    ).toEqual(counts);
  });

  it("ends a meeting with only a host and waiting visitors present", async () => {
    const { server, port } = await startServer();
    const { roomId, host, hostId } = await createRoomWithHost(port);
    host.send({ type: "waiting-room", enabled: true });
    await host.waitFor("room-state");
    const w1 = await joinWaiter(port, roomId, "First");
    const w2 = await joinWaiter(port, roomId, "Second");
    await host.waitFor("room-state", (m) => m.waiting.length === 2);

    host.send({ type: "end-meeting" });
    for (const client of [host, w1.client, w2.client]) {
      expect(await client.waitFor("removed")).toEqual({
        type: "removed",
        reason: "meeting-ended",
        byId: hostId,
        byName: "Ada",
      });
      expect(await client.closed).toMatchObject({ code: 4007 });
    }
    expect(server.registry.getRoom(roomId)).toBeUndefined();
  });

  it("transfers host to the co-host when the host leaves and lets the original token reclaim host later", async () => {
    const { port } = await startServer();
    const { roomId, hostToken, host, hostId } = await createRoomWithHost(port);
    const cohost = await joinGuest(port, roomId, "Grace");
    const regular = await joinGuest(port, roomId, "Linus");
    await host.waitFor("room-state", (m) => m.participants.length === 3);
    await cohost.client.waitFor("room-state", (m) => m.participants.length === 3);
    expect(regular.joined.participants).toHaveLength(3);
    host.send({ type: "set-cohost", participantId: cohost.id, enabled: true });
    await host.waitFor("room-state", (m) => entry(m, cohost.id)?.role === "co-host");
    await cohost.client.waitFor("room-state", (m) => m.self.role === "co-host");
    await regular.client.waitFor("room-state", (m) => entry(m, cohost.id)?.role === "co-host");

    host.send({ type: "leave" });
    expect(await host.closed).toMatchObject({ code: 1000 });
    const graceState = await cohost.client.waitFor("room-state", (m) => m.self.role === "host");
    expect(graceState.self.role).toBe("host");
    expect(graceState.participants.map((p) => p.id)).toEqual([cohost.id, regular.id]);
    const regularState = await regular.client.waitFor("room-state", (m) => m.self.role === "participant" && m.participants.length === 2);
    expect(regularState.participants.find((p) => p.id === cohost.id)?.role).toBe("host");

    // The original creator returns with the token: reclaims host, Grace becomes co-host.
    const returning = await connect(port);
    const joined = await joinRoom(returning, roomId, "Ada", hostToken);
    expect(joined.self.role).toBe("host");
    expect(joined.participants.find((p) => p.id === cohost.id)?.role).toBe("co-host");
    expect(hostId).not.toBe(cohost.id);
    const demoted = await cohost.client.waitFor("room-state", (m) => m.self.role === "co-host");
    expect(demoted.self.role).toBe("co-host");
    await regular.client.waitFor("room-state", (m) => m.participants.length === 3);
    expect(regular.client.all("room-state").at(-1)?.participants.find((p) => p.id === joined.self.id)?.role).toBe("host");
  });
});
