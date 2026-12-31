import { WebSocket } from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { CLOSE_CODES, MAX_MESSAGE_BYTES, type ClientMessage } from "../src/protocol.js";
import {
  closeServers,
  connect,
  createRoom,
  createRoomWithHost,
  joinGuest,
  joinRoom,
  participantEntry,
  roomResponse,
  roomStatus,
  settle,
  startServer,
  TestClient,
  until,
  upgradeStatus,
  type MessageOf,
} from "./helpers/signaling.js";

afterEach(async () => {
  await closeServers();
});

const DEFAULT_SETTINGS = { locked: false, waitingRoomEnabled: false, chatEnabled: true };

function expectedPeer(
  self: { id: string; name: string; role: "host" | "co-host" | "participant" },
  overrides: Record<string, unknown> = {},
) {
  return {
    ...self,
    mediaState: { audioEnabled: true, videoEnabled: true },
    audioLocked: false,
    videoLocked: false,
    chatBlocked: false,
    ...overrides,
  };
}

describe("signaling upgrade and origin restriction", () => {
  it("accepts connections from an allowed origin on /ws and admits joins", async () => {
    const { server, port } = await startServer();
    const { roomId } = await createRoom(port);
    const client = await connect(port);
    const joined = await joinRoom(client, roomId, "Ada");

    expect(joined.roomId).toBe(roomId);
    expect(server.registry.getRoomInfo(roomId)?.participantCount).toBe(1);
    client.disconnect();
    await client.closed;
  });

  it("rejects upgrades without an Origin header with 403 and enrolls nobody", async () => {
    const { server, port } = await startServer();
    const { roomId } = await createRoom(port);

    expect(await upgradeStatus(port, { origin: null })).toBe(403);
    await settle();
    expect(server.registry.getRoomInfo(roomId)?.participantCount).toBe(0);
  });

  it("rejects upgrades from an unlisted origin with 403", async () => {
    const { port } = await startServer();
    expect(await upgradeStatus(port, { origin: "https://evil.example.com" })).toBe(403);
    expect(
      await upgradeStatus(port, { origin: "http://localhost:5173.evil.example.com" }),
    ).toBe(403);
  });

  it("accepts every origin in a multi-origin allow list", async () => {
    const { port } = await startServer({
      allowedOrigins: ["http://localhost:5173", "https://meet.example.com"],
    });
    const client = await connect(port, { origin: "https://meet.example.com" });
    expect(client.ws.readyState).toBe(WebSocket.OPEN);
    client.disconnect();
    await client.closed;
  });

  it("accepts upgrades from origins matching a wildcard pattern and rejects non-matching ones", async () => {
    const { port } = await startServer({ allowedOrigins: ["https://*.vercel.app"] });
    const client = await connect(port, { origin: "https://meeting-git-feature.vercel.app" });
    expect(client.ws.readyState).toBe(WebSocket.OPEN);
    client.disconnect();
    await client.closed;

    expect(await upgradeStatus(port, { origin: "https://vercel.app" })).toBe(403);
    expect(
      await upgradeStatus(port, { origin: "https://vercel.app.evil.example.com" }),
    ).toBe(403);
  });

  it("rejects upgrades on paths other than /ws with 404", async () => {
    const { port } = await startServer();
    expect(await upgradeStatus(port, { path: "/socket" })).toBe(404);
    expect(await upgradeStatus(port, { path: "/ws/extra" })).toBe(404);
    expect(await upgradeStatus(port, { path: "/ws?room=abc" })).toBe(101);
  });
});

describe("join admission, roles, and room-state", () => {
  it("admits the first participant as host with a complete snapshot and no extra frames", async () => {
    const { server, port } = await startServer();
    const { roomId, hostToken } = await createRoom(port);
    const client = await connect(port);

    const joined = await joinRoom(client, roomId, "  Ada Lovelace  ");
    expect(joined).toEqual({
      type: "joined",
      roomId,
      self: { id: joined.self.id, name: "Ada Lovelace", role: "host" },
      participants: [
        {
          id: joined.self.id,
          name: "Ada Lovelace",
          role: "host",
          mediaState: { audioEnabled: true, videoEnabled: true },
          audioLocked: false,
          videoLocked: false,
          chatBlocked: false,
        },
      ],
      settings: DEFAULT_SETTINGS,
      waiting: [],
    });
    expect(joined.self.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(joined.self.id).not.toBe(hostToken);
    expect(server.registry.getRoomInfo(roomId)).toEqual({
      roomId,
      participantCount: 1,
      maxParticipants: null,
      full: false,
      locked: false,
      waitingRoomEnabled: false,
    });
    await settle();
    expect(client.messages).toHaveLength(1);
  });

  it("admits a guest without a token as participant and broadcasts room-state to the existing host", async () => {
    const { server, port } = await startServer();
    const { roomId, host, hostId, hostJoined } = await createRoomWithHost(port);
    const guest = await connect(port);
    const guestJoined = await joinRoom(guest, roomId, "Grace");

    expect(guestJoined.self).toEqual({
      id: guestJoined.self.id,
      name: "Grace",
      role: "participant",
    });
    expect(guestJoined.participants).toEqual([
      hostJoined.participants[0],
      expectedPeer(guestJoined.self, { mediaState: { audioEnabled: true, videoEnabled: true } }),
    ]);
    expect(guestJoined.settings).toEqual(DEFAULT_SETTINGS);
    expect(guestJoined.waiting).toEqual([]);
    expect(guestJoined.self.id).not.toBe(hostId);
    expect(server.registry.getRoomInfo(roomId)?.full).toBe(false);

    const state = await host.waitFor("room-state");
    expect(state.self).toEqual({ id: hostId, name: "Ada", role: "host" });
    expect(state.participants.map((p) => p.id)).toEqual([hostId, guestJoined.self.id]);
    expect(state.participants[1]).toMatchObject({ name: "Grace", role: "participant" });
    expect(state.settings).toEqual(DEFAULT_SETTINGS);
    expect(state.waiting).toEqual([]);

    await settle();
    // The newcomer only received `joined`; the host received `joined` then one `room-state`.
    expect(host.messages.map((m) => m.type)).toEqual(["joined", "room-state"]);
    expect(guest.messages.map((m) => m.type)).toEqual(["joined"]);
  });

  it("ignores client-supplied role/host fields and keeps the guest a participant", async () => {
    const { port } = await startServer();
    const { roomId, host } = await createRoomWithHost(port);
    const impostor = await connect(port);
    impostor.sendRaw(
      JSON.stringify({
        type: "join",
        roomId,
        name: "Mallory",
        role: "host",
        isHost: true,
        host: true,
        hostToken: "guessed",
      }),
    );
    const joined = await impostor.waitFor("joined");
    expect(joined.self.role).toBe("participant");
    const state = await host.waitFor("room-state");
    expect(state.participants.filter((p) => p.role === "host")).toHaveLength(1);
    expect(state.participants.find((p) => p.id === joined.self.id)?.role).toBe("participant");
  });

  it("gives the host role only to a valid host token and lets the original host reclaim it", async () => {
    const { port } = await startServer();
    const { roomId, hostToken, host, hostId } = await createRoomWithHost(port, "Ada");
    const guest = await connect(port);
    const guestJoined = await joinRoom(guest, roomId, "Grace", "not-the-token");
    expect(guestJoined.self.role).toBe("participant");

    // Original host leaves; host transfers to the earliest participant (Grace).
    host.send({ type: "leave" });
    await host.closed;
    const afterLeave = await guest.waitFor("room-state");
    expect(afterLeave.self).toEqual({ id: guestJoined.self.id, name: "Grace", role: "host" });
    expect(afterLeave.participants.find((p) => p.id === guestJoined.self.id)?.role).toBe("host");

    // The original host returns with the token and reclaims host; Grace becomes co-host.
    const returning = await connect(port);
    const returningJoined = await joinRoom(returning, roomId, "Ada", hostToken);
    expect(returningJoined.self).toEqual({ id: returningJoined.self.id, name: "Ada", role: "host" });
    expect(returningJoined.self.id).not.toBe(hostId); // rejoining creates a fresh participant identity
    expect(returningJoined.participants.map((p) => p.name)).toEqual(["Grace", "Ada"]);
    expect(returningJoined.participants.find((p) => p.id === guestJoined.self.id)?.role).toBe(
      "co-host",
    );

    const demoted = await guest.waitFor("room-state");
    expect(demoted.self.role).toBe("co-host");
    expect(demoted.participants.filter((p) => p.role === "host").map((p) => p.id)).toEqual([
      returningJoined.self.id,
    ]);
    expect(demoted.participants.find((p) => p.id === guestJoined.self.id)?.role).toBe("co-host");
  });

  it("promotes the earliest-admitted participant to host when the host disconnects", async () => {
    const { port } = await startServer();
    const { roomId, host } = await createRoomWithHost(port, "Host");
    const first = await joinGuest(port, roomId, "First");
    const second = await joinGuest(port, roomId, "Second");
    await host.waitFor("room-state", (m) => m.participants.length === 3);
    await first.client.waitFor("room-state", (m) => m.participants.length === 3);
    // second is the newest arrival and receives its complete snapshot in `joined`.

    host.disconnect();
    const firstState = await first.client.waitFor(
      "room-state",
      (m) => m.participants.length === 2,
    );
    expect(firstState.self.role).toBe("host");
    expect(firstState.participants.find((p) => p.id === first.id)?.role).toBe("host");
    expect(firstState.participants.find((p) => p.id === second.id)?.role).toBe("participant");
    const secondState = await second.client.waitFor(
      "room-state",
      (m) => m.participants.length === 2,
    );
    expect(secondState.self.role).toBe("participant");
  });

  it("rejects joins for unknown rooms with room-not-found and closes with 4001", async () => {
    const { server, port } = await startServer();
    const client = await connect(port);

    client.send({ type: "join", roomId: "AAAAAAAAAAAAAAAAAAAAAA", name: "Ada" });
    const error = await client.waitFor("error");
    expect(error.code).toBe("room-not-found");
    expect(error.message.length).toBeGreaterThan(0);
    expect(await client.closed).toMatchObject({ code: 4001 });
    expect(server.registry.roomCount).toBe(0);
  });

  it("checks the room before the name for unknown rooms", async () => {
    const { port } = await startServer();
    const client = await connect(port);
    client.send({ type: "join", roomId: "missing-room", name: "   " });
    expect((await client.waitForError()).code).toBe("room-not-found");
    expect(await client.closed).toMatchObject({ code: 4001 });
  });

  it.each([
    ["empty", ""],
    ["spaces only", "   "],
    ["tabs and newlines", "\t\n  \n"],
    ["41 ASCII characters", "x".repeat(41)],
    ["41 emoji", "😀".repeat(41)],
    ["40 characters with surrounding spaces plus one more", ` ${"x".repeat(41)} `],
  ])("rejects an invalid display name (%s) with invalid-name and closes with 4003", async (_label, name) => {
    const { server, port } = await startServer();
    const { roomId } = await createRoom(port);
    const client = await connect(port);

    client.send({ type: "join", roomId, name });
    expect((await client.waitForError()).code).toBe("invalid-name");
    expect(await client.closed).toMatchObject({ code: 4003 });
    expect(server.registry.getRoomInfo(roomId)?.participantCount).toBe(0);
  });

  it("accepts names of exactly 40 characters (counted as code points) and trims whitespace", async () => {
    const { port } = await startServer();
    const { roomId } = await createRoom(port);
    const client = await connect(port);
    const emojiName = "😀".repeat(40);

    const joined = await joinRoom(client, roomId, `  ${emojiName}  `);
    expect(joined.self.name).toBe(emojiName);
    expect(Array.from(joined.self.name)).toHaveLength(40);
  });

  it("admits three or more participants with no configured cap", async () => {
    const { server, port } = await startServer();
    const { roomId, host } = await createRoomWithHost(port);
    const names = ["Grace", "Linus", "Margaret", "Barbara"];
    let lastJoined: MessageOf<"joined"> | undefined;
    for (const name of names) {
      lastJoined = (await joinGuest(port, roomId, name)).joined;
    }

    const state = await host.waitFor("room-state", (m) => m.participants.length === 5);
    expect(state.participants.map((p) => p.name)).toEqual(["Ada", ...names]);
    expect(state.participants.filter((p) => p.role === "host")).toHaveLength(1);
    expect(server.registry.getRoomInfo(roomId)).toMatchObject({
      participantCount: 5,
      maxParticipants: null,
      full: false,
    });
    // The last guest's joined snapshot contains everyone.
    expect(lastJoined?.participants.map((p) => p.name)).toEqual(["Ada", ...names]);
  });

  it("rejects a guest with room-locked and closes with 4004 while a host token still gets in", async () => {
    const { port } = await startServer();
    const { roomId, hostToken, host } = await createRoomWithHost(port);
    host.send({ type: "lock", locked: true });
    const lockedState = await host.waitFor("room-state");
    expect(lockedState.settings.locked).toBe(true);

    const guest = await connect(port);
    guest.send({ type: "join", roomId, name: "Grace" });
    expect((await guest.waitForError()).code).toBe("room-locked");
    expect(await guest.closed).toMatchObject({ code: 4004 });

    const withToken = await connect(port);
    const joined = await joinRoom(withToken, roomId, "Ada Again", hostToken);
    expect(joined.self.role).toBe("host");
    expect(joined.settings.locked).toBe(true);

    // The previous host was demoted, and the lock rejection told the host nothing.
    const state = await host.waitFor("room-state");
    expect(state.self.role).toBe("co-host");
    expect(host.messages.map((m) => m.type)).toEqual(["joined", "room-state", "room-state"]);
  });

  it("enforces the optional participant cap for every join, including host-token holders", async () => {
    const { server, port } = await startServer({ maxParticipants: 3 });
    const { roomId, hostToken, host, hostId } = await createRoomWithHost(port);
    const second = await joinGuest(port, roomId, "Grace");
    const third = await joinGuest(port, roomId, "Linus");
    await host.waitFor("room-state", (m) => m.participants.length === 3);
    await second.client.waitFor("room-state", (m) => m.participants.length === 3);
    // third is the newest arrival and receives its complete snapshot in `joined`.

    const fourth = await connect(port);
    fourth.send({ type: "join", roomId, name: "Margaret" });
    expect((await fourth.waitForError()).code).toBe("room-full");
    expect(await fourth.closed).toMatchObject({ code: 4002 });

    const tokenHolder = await connect(port);
    tokenHolder.send({ type: "join", roomId, name: "Host Clone", hostToken });
    expect((await tokenHolder.waitForError()).code).toBe("room-full");
    expect(await tokenHolder.closed).toMatchObject({ code: 4002 });

    await settle();
    // Nobody was disturbed and no room-state was broadcast for rejected joins.
    // Host saw Grace join and then Linus join (two broadcasts); Grace saw Linus join once.
    expect(host.messages.filter((m) => m.type === "room-state")).toHaveLength(2);
    expect(second.client.messages.filter((m) => m.type === "room-state")).toHaveLength(1);
    expect(third.client.messages.filter((m) => m.type === "room-state")).toHaveLength(0);
    expect(server.registry.getRoomInfo(roomId)).toEqual({
      roomId,
      participantCount: 3,
      maxParticipants: 3,
      full: true,
      locked: false,
      waitingRoomEnabled: false,
    });

    // A seat freed by a leave lets the next visitor in, and relays still work.
    third.client.send({ type: "leave" });
    await third.client.closed;
    await host.waitFor("room-state", (m) => m.participants.length === 2);
    const replacement = await joinGuest(port, roomId, "Margaret");
    expect(replacement.joined.self.role).toBe("participant");
    expect(server.registry.getRoomInfo(roomId)?.participantCount).toBe(3);
    host.send({ type: "offer", to: replacement.id, sdp: "welcome-back" });
    expect(await replacement.client.waitFor("offer")).toEqual({
      type: "offer",
      from: hostId,
      sdp: "welcome-back",
    });
  });

  it("does not consume a seat when a join is rejected", async () => {
    const { server, port } = await startServer({ maxParticipants: 2 });
    const { roomId } = await createRoom(port);
    const rejected = await connect(port);
    rejected.send({ type: "join", roomId, name: "" });
    await rejected.waitFor("error");
    await rejected.closed;

    const first = await connect(port);
    await joinRoom(first, roomId, "Ada");
    const second = await connect(port);
    const secondJoined = await joinRoom(second, roomId, "Grace");
    expect(secondJoined.participants).toHaveLength(2);
    expect(server.registry.getRoomInfo(roomId)).toMatchObject({
      participantCount: 2,
      full: true,
    });
  });
});

describe("waiting room handshake and waiter restrictions", () => {
  async function hostWithWaitingRoomEnabled() {
    const ctx = await startServer();
    const hostCtx = await createRoomWithHost(ctx.port);
    hostCtx.host.send({ type: "waiting-room", enabled: true });
    const state = await hostCtx.host.waitFor("room-state");
    expect(state.settings.waitingRoomEnabled).toBe(true);
    return { ...ctx, ...hostCtx };
  }

  it("parks a guest in the waiting room and shows the waiter only to the host", async () => {
    const { port, roomId, host, hostId } = await hostWithWaitingRoomEnabled();
    const guest = await connect(port);
    guest.send({ type: "join", roomId, name: "  Grace  " });
    const waiting = await guest.waitFor("waiting");
    expect(waiting).toEqual({
      type: "waiting",
      roomId,
      self: { id: waiting.self.id, name: "Grace" },
    });
    expect(waiting.self.id).toMatch(/^[A-Za-z0-9_-]{22}$/);

    const state = await host.waitFor("room-state");
    expect(state.waiting).toEqual([{ id: waiting.self.id, name: "Grace" }]);
    expect(state.participants.map((p) => p.id)).toEqual([hostId]);

    // A second host-admitted participant (promoted before waiting was enabled)
    // would see the same list; a second waiter sees no waiting list at all.
    const second = await connect(port);
    second.send({ type: "join", roomId, name: "Linus" });
    const secondWaiting = await second.waitFor("waiting");
    expect(secondWaiting.self.name).toBe("Linus");
    const updated = await host.waitFor("room-state", (m) => m.waiting.length === 2);
    expect(updated.waiting.map((w) => w.name)).toEqual(["Grace", "Linus"]);
    await settle();
    expect(guest.messages.map((m) => m.type)).toEqual(["waiting"]);
    expect(second.messages.map((m) => m.type)).toEqual(["waiting"]);

    // Waiters do not count as admitted participants.
    const response = await roomResponse(port, roomId);
    expect(response.body).toMatchObject({ participantCount: 1, full: false });
  });

  it("accepts only leave from a waiter and rejects every other valid message with not-joined", async () => {
    const { port, roomId, host } = await hostWithWaitingRoomEnabled();
    const guest = await connect(port);
    guest.send({ type: "join", roomId, name: "Grace" });
    await guest.waitFor("waiting");
    await host.waitFor("room-state", (m) => m.waiting.length === 1);
    const hostStatesBefore = host.all("room-state").length;
    const hostMessagesBefore = host.messages.length;

    const rejected: ClientMessage[] = [
      { type: "join", roomId, name: "Grace Again" },
      { type: "offer", to: host.messages[0].type === "joined" ? host.messages[0].self.id : "", sdp: "v=0" },
      { type: "answer", to: "someone", sdp: "v=0" },
      { type: "ice-candidate", to: "someone", candidate: { candidate: "c", sdpMid: "0", sdpMLineIndex: 0 } },
      { type: "restart-request", to: "someone" },
      { type: "media-state", audioEnabled: false, videoEnabled: false },
      { type: "chat", text: "let me in" },
      { type: "participant-mute", participantId: "someone" },
      { type: "mute-all" },
      { type: "set-cohost", participantId: "someone", enabled: true },
      { type: "kick", participantId: "someone" },
      { type: "lock", locked: true },
      { type: "waiting-room", enabled: false },
      { type: "admit", waitingId: "someone" },
      { type: "reject", waitingId: "someone" },
      { type: "chat-enabled", enabled: false },
      { type: "end-meeting" },
    ];
    for (const message of rejected) {
      guest.send(message);
      expect((await guest.waitForError()).code).toBe("not-joined");
    }
    expect(guest.ws.readyState).toBe(WebSocket.OPEN);
    await settle();
    // Nothing the waiter sent reached the host, and the waiter was not admitted.
    expect(host.all("room-state")).toHaveLength(hostStatesBefore);
    expect(host.messages).toHaveLength(hostMessagesBefore);
    expect(host.messages.some((m) => m.type === "offer" || m.type === "chat")).toBe(false);

    // leave is the one allowed message: it removes the waiter and closes with 1000.
    guest.send({ type: "leave" });
    expect(await guest.closed).toMatchObject({ code: 1000 });
    const after = await host.waitFor("room-state");
    expect(after.waiting).toEqual([]);
    expect(after.participants).toHaveLength(1);
  });

  it("drops the waiter from the list when the waiting socket closes abruptly", async () => {
    const { port, roomId, host } = await hostWithWaitingRoomEnabled();
    const guest = await connect(port);
    guest.send({ type: "join", roomId, name: "Grace" });
    await guest.waitFor("waiting");
    const withWaiter = await host.waitFor("room-state", (m) => m.waiting.length === 1);
    expect(withWaiter.waiting).toHaveLength(1);

    guest.terminate();
    const after = await host.waitFor("room-state", (m) => m.waiting.length === 0);
    expect(after.participants.map((p) => p.name)).toEqual(["Ada"]);
  });

  it("lets a valid host token bypass the waiting room while wrong tokens still wait", async () => {
    const { port, roomId, hostToken, host } = await hostWithWaitingRoomEnabled();
    const withWrongToken = await connect(port);
    withWrongToken.send({ type: "join", roomId, name: "Walter", hostToken: "wrong" });
    const waiting = await withWrongToken.waitFor("waiting");
    expect(waiting.self.name).toBe("Walter");

    const withToken = await connect(port);
    const joined = await joinRoom(withToken, roomId, "Ada", hostToken);
    expect(joined.self.role).toBe("host");
    expect(joined.participants).toHaveLength(2);
    // Host reclaim demoted the previous host, while the waiter stays parked.
    const state = await host.waitFor("room-state", (m) => m.participants.length === 2);
    expect(state.self.role).toBe("co-host");
    expect(state.waiting.map((w) => w.name)).toEqual(["Walter"]);
  });
});

describe("targeted mesh signaling relay", () => {
  async function createTrio() {
    const ctx = await startServer();
    const { roomId, host, hostId } = await createRoomWithHost(ctx.port);
    const guest1 = await joinGuest(ctx.port, roomId, "Grace");
    const guest2 = await joinGuest(ctx.port, roomId, "Linus");
    await host.waitFor("room-state", (m) => m.participants.length === 3);
    await guest1.client.waitFor("room-state", (m) => m.participants.length === 3);
    // guest2 is the newest arrival and receives its complete snapshot in `joined`.
    expect(guest2.joined.participants).toHaveLength(3);
    return { ...ctx, roomId, host, hostId, guest1, guest2 };
  }

  it("relays offer, answer, ICE, and restart-request only to the addressed peer", async () => {
    const { hostId, host, guest1, guest2 } = await createTrio();
    const g1 = guest1.client;
    const g2 = guest2.client;

    g1.send({ type: "offer", to: guest2.id, sdp: "g1-to-g2" });
    expect(await g2.waitFor("offer")).toEqual({
      type: "offer",
      from: guest1.id,
      sdp: "g1-to-g2",
    });
    g2.send({ type: "answer", to: guest1.id, sdp: "g2-to-g1" });
    expect(await g1.waitFor("answer")).toEqual({
      type: "answer",
      from: guest2.id,
      sdp: "g2-to-g1",
    });

    const candidateA = {
      candidate: "candidate:1 1 udp 1 203.0.113.5 54321 typ srflx",
      sdpMid: "0",
      sdpMLineIndex: 0,
      usernameFragment: "4Z3h",
    };
    g2.send({ type: "ice-candidate", to: hostId, candidate: candidateA });
    expect(await host.waitFor("ice-candidate")).toEqual({
      type: "ice-candidate",
      from: guest2.id,
      candidate: candidateA,
    });

    g1.send({ type: "restart-request", to: guest2.id });
    expect(await g2.waitFor("restart-request")).toEqual({
      type: "restart-request",
      from: guest1.id,
    });

    await settle();
    // Non-addressed participants never saw any of the relayed frames.
    expect(host.messages.some((m) => m.type === "offer" || m.type === "answer")).toBe(false);
    expect(host.messages.filter((m) => m.type === "restart-request")).toHaveLength(0);
    expect(g1.messages.some((m) => m.type === "offer" || m.type === "restart-request")).toBe(false);
    expect(g2.messages.some((m) => m.type === "answer" || m.type === "ice-candidate")).toBe(false);
  });

  it("returns participant-not-found for SDP and restart targets that are unknown or self, and drops unknown ICE", async () => {
    const { hostId, host, guest1 } = await createTrio();
    const g1 = guest1.client;

    for (const message of [
      { type: "offer", to: "nobody", sdp: "v=0" },
      { type: "answer", to: "nobody", sdp: "v=0" },
      { type: "restart-request", to: "nobody" },
      { type: "offer", to: guest1.id, sdp: "v=0" },
      { type: "answer", to: guest1.id, sdp: "v=0" },
      { type: "restart-request", to: guest1.id },
    ] as const) {
      g1.send(message);
      expect((await g1.waitForError()).code).toBe("participant-not-found");
    }

    // Unknown or self ICE targets are dropped silently.
    g1.send({
      type: "ice-candidate",
      to: "nobody",
      candidate: { candidate: "c-unknown", sdpMid: "0", sdpMLineIndex: 0 },
    });
    g1.send({
      type: "ice-candidate",
      to: guest1.id,
      candidate: { candidate: "c-self", sdpMid: "0", sdpMLineIndex: 0 },
    });

    // The targeted host is unaffected and the sender stays connected.
    host.send({ type: "offer", to: guest1.id, sdp: "host-to-g1" });
    expect(await g1.waitFor("offer")).toEqual({
      type: "offer",
      from: hostId,
      sdp: "host-to-g1",
    });
    await settle();
    expect(host.messages.some((m) => m.type === "ice-candidate")).toBe(false);
    expect(g1.messages.filter((m) => m.type === "error")).toHaveLength(6);
    expect(g1.ws.readyState).toBe(WebSocket.OPEN);
  });

  it("does not allow signaling to a waiting visitor, even with their waiting ID", async () => {
    const { port } = await startServer();
    const { roomId, host } = await createRoomWithHost(port);
    host.send({ type: "waiting-room", enabled: true });
    await host.waitFor("room-state");
    const waiter = await connect(port);
    waiter.send({ type: "join", roomId, name: "Waiter" });
    const waiting = await waiter.waitFor("waiting");
    await host.waitFor("room-state", (m) => m.waiting.length === 1);

    host.send({ type: "offer", to: waiting.self.id, sdp: "not-yet" });
    expect((await host.waitForError()).code).toBe("participant-not-found");
    await settle();
    expect(waiter.messages.map((m) => m.type)).toEqual(["waiting"]);
  });

  it("broadcasts room-state on media-state, stores it, and shows it to late joiners", async () => {
    const { server, port, roomId, host, hostId, guest1, guest2 } = await createTrio();

    host.send({ type: "media-state", audioEnabled: true, videoEnabled: false });
    const hostState = await host.waitFor("room-state", (m) =>
      m.participants.some((p) => p.id === hostId && !p.mediaState.videoEnabled),
    );
    expect(participantEntry(hostState, hostId)?.mediaState).toEqual({
      audioEnabled: true,
      videoEnabled: false,
    });
    const g1State = await guest1.client.waitFor("room-state", (m) =>
      m.participants.some((p) => p.id === hostId && !p.mediaState.videoEnabled),
    );
    expect(participantEntry(g1State, hostId)?.mediaState).toEqual({
      audioEnabled: true,
      videoEnabled: false,
    });
    const g2State = await guest2.client.waitFor("room-state", (m) =>
      m.participants.some((p) => p.id === hostId && !p.mediaState.videoEnabled),
    );
    expect(participantEntry(g2State, hostId)?.mediaState.videoEnabled).toBe(false);
    expect(server.registry.getParticipant(roomId, hostId)?.mediaState).toEqual({
      audioEnabled: true,
      videoEnabled: false,
    });

    guest1.client.send({ type: "media-state", audioEnabled: false, videoEnabled: false });
    await guest2.client.waitFor("room-state", (m) =>
      m.participants.some((p) => p.id === guest1.id && !p.mediaState.audioEnabled),
    );

    const late = await joinGuest(port, roomId, "Margaret");
    expect(participantEntry(late.joined, hostId)?.mediaState).toEqual({
      audioEnabled: true,
      videoEnabled: false,
    });
    expect(participantEntry(late.joined, guest1.id)?.mediaState).toEqual({
      audioEnabled: false,
      videoEnabled: false,
    });
    expect(participantEntry(late.joined, guest2.id)?.mediaState).toEqual({
      audioEnabled: true,
      videoEnabled: true,
    });
  });

  it("never relays signaling across rooms", async () => {
    const { port } = await startServer();
    const roomA = await createRoomWithHost(port, "Ada");
    const roomB = await createRoomWithHost(port, "Zed");
    const a2 = await joinGuest(port, roomA.roomId, "Grace");
    await roomA.host.waitFor("room-state", (m) => m.participants.length === 2);
    await settle();
    const bMessagesBefore = roomB.host.messages.length;

    // Room A members address room B participant IDs (and vice versa).
    roomA.host.send({ type: "offer", to: roomB.hostId, sdp: "cross-room" });
    expect((await roomA.host.waitForError()).code).toBe("participant-not-found");
    a2.client.send({
      type: "ice-candidate",
      to: roomB.hostId,
      candidate: { candidate: "c-cross", sdpMid: "0", sdpMLineIndex: 0 },
    });
    roomB.host.send({ type: "offer", to: a2.id, sdp: "cross-room-2" });
    expect((await roomB.host.waitForError()).code).toBe("participant-not-found");
    await settle();

    expect(roomB.host.messages.slice(bMessagesBefore).map((m) => m.type)).toEqual(["error"]);
    expect(a2.client.messages.some((m) => m.type === "offer" || m.type === "ice-candidate")).toBe(
      false,
    );
  });
});

describe("departure and explicit leave", () => {
  it("broadcasts room-state when a participant leaves explicitly and closes them with 1000", async () => {
    const { server, port } = await startServer();
    const { roomId, host, hostId } = await createRoomWithHost(port);
    const guest = await joinGuest(port, roomId, "Grace");
    await host.waitFor("room-state", (m) => m.participants.length === 2);

    guest.client.send({ type: "leave" });
    expect(await guest.client.closed).toMatchObject({ code: 1000 });
    const state = await host.waitFor("room-state");
    expect(state.participants.map((p) => p.id)).toEqual([hostId]);
    expect(server.registry.getRoomInfo(roomId)).toMatchObject({
      participantCount: 1,
      full: false,
    });

    // The departed ID is no longer a valid relay target.
    host.send({ type: "offer", to: guest.id, sdp: "anyone-there" });
    expect((await host.waitForError()).code).toBe("participant-not-found");

    // The freed slot can be reused; the newcomer appears in the host's snapshot.
    const replacement = await joinGuest(port, roomId, "Linus");
    const updated = await host.waitFor("room-state");
    expect(updated.participants.map((p) => p.id)).toEqual([hostId, replacement.id]);
  });

  it("cleans up an abruptly terminated connection and broadcasts room-state", async () => {
    const { server, port } = await startServer();
    const { roomId, host, hostId } = await createRoomWithHost(port);
    const guest = await joinGuest(port, roomId, "Grace");
    await host.waitFor("room-state", (m) => m.participants.length === 2);

    guest.client.terminate();
    const state = await host.waitFor("room-state");
    expect(state.participants.map((p) => p.id)).toEqual([hostId]);
    expect(server.registry.getRoomInfo(roomId)?.participantCount).toBe(1);
  });

  it("keeps an emptied room joinable during grace, and the next admission becomes host", async () => {
    const { server, port } = await startServer();
    const { roomId, host } = await createRoomWithHost(port, "Ada");
    host.send({ type: "leave" });
    await host.closed;
    expect(server.registry.getRoomInfo(roomId)).toMatchObject({
      participantCount: 0,
      full: false,
    });

    const newcomer = await joinGuest(port, roomId, "Grace");
    expect(newcomer.joined.self.role).toBe("host");
    expect(newcomer.joined.participants.map((p) => p.id)).toEqual([newcomer.id]);
  });

  it("keeps presence and state broadcasts inside their own room", async () => {
    const { port } = await startServer();
    const roomA = await createRoomWithHost(port, "Ada");
    const roomB = await createRoomWithHost(port, "Zed");
    const a2 = await joinGuest(port, roomA.roomId, "Grace");
    await roomA.host.waitFor("room-state", (m) => m.participants.length === 2);
    await settle();

    expect(a2.id).not.toBe(roomB.hostId);
    expect(roomB.host.messages.map((m) => m.type)).toEqual(["joined"]);

    a2.client.disconnect();
    const state = await roomA.host.waitFor("room-state");
    expect(state.participants.map((p) => p.id)).toEqual([roomA.hostId]);
    await settle();
    expect(roomB.host.messages.map((m) => m.type)).toEqual(["joined"]);

    // A new participant in room A sends no room-state to room B either.
    const a3 = await joinGuest(port, roomA.roomId, "Margaret");
    expect(a3.joined.participants).toHaveLength(2);
    await settle();
    expect(roomB.host.messages).toHaveLength(1);
  });
});

describe("message validation and limits", () => {
  async function expectInvalidFirstFrame(client: TestClient): Promise<void> {
    const error = await client.waitFor("error");
    expect(error.code).toBe("invalid-message");
    expect(await client.closed).toMatchObject({ code: CLOSE_CODES.INVALID_FIRST_MESSAGE });
  }

  it.each([
    ["malformed JSON", "{not json"],
    ["empty frame", ""],
    ["JSON array", "[]"],
    ["JSON null", "null"],
    ["unrecognized type", JSON.stringify({ type: "dance" })],
    ["obsolete peer-joined", JSON.stringify({ type: "peer-joined" })],
    ["join missing name", JSON.stringify({ type: "join", roomId: "x" })],
    ["join with numeric name", JSON.stringify({ type: "join", roomId: "x", name: 5 })],
    ["offer missing sdp", JSON.stringify({ type: "offer" })],
    ["offer missing to", JSON.stringify({ type: "offer", to: "p2" })],
    ["binary frame", Buffer.from([0xde, 0xad, 0xbe, 0xef])],
  ])("closes the connection with 4000 on an invalid first frame: %s", async (_label, frame) => {
    const { server, port } = await startServer();
    const { roomId } = await createRoom(port);
    const client = await connect(port);

    client.sendRaw(frame);
    await expectInvalidFirstFrame(client);
    expect(server.registry.getRoomInfo(roomId)?.participantCount).toBe(0);
  });

  it("drops well-formed messages sent before join with not-joined and still admits a later join", async () => {
    const { port } = await startServer();
    const { roomId } = await createRoom(port);
    const client = await connect(port);

    for (const message of [
      { type: "leave" },
      { type: "offer", to: "p2", sdp: "v=0" },
      { type: "answer", to: "p2", sdp: "v=0" },
      { type: "restart-request", to: "p2" },
      { type: "ice-candidate", to: "p2", candidate: { candidate: "candidate:1", sdpMid: "0", sdpMLineIndex: 0 } },
      { type: "media-state", audioEnabled: false, videoEnabled: false },
      { type: "chat", text: "hello" },
      { type: "lock", locked: true },
      { type: "end-meeting" },
    ] as const) {
      client.send(message);
      const error = await client.waitForError();
      expect(error.code).toBe("not-joined");
    }
    expect(client.ws.readyState).toBe(WebSocket.OPEN);

    const joined = await joinRoom(client, roomId, "Ada");
    expect(joined.participants).toHaveLength(1);
  });

  it("answers malformed, unrecognized, binary, and repeated join frames from an admitted participant with invalid-message", async () => {
    const { server, port } = await startServer();
    const { roomId, host, hostId } = await createRoomWithHost(port);
    const guest = await joinGuest(port, roomId, "Grace");
    await host.waitFor("room-state", (m) => m.participants.length === 2);

    guest.client.sendRaw("{oops");
    expect((await guest.client.waitForError()).code).toBe("invalid-message");
    guest.client.send({ type: "dance" } as unknown as ClientMessage);
    expect((await guest.client.waitForError()).code).toBe("invalid-message");
    guest.client.sendRaw(JSON.stringify({ type: "offer", sdp: "missing-to" }));
    expect((await guest.client.waitForError()).code).toBe("invalid-message");
    guest.client.sendRaw(Buffer.from([1, 2, 3]));
    expect((await guest.client.waitForError()).code).toBe("invalid-message");
    guest.client.send({ type: "join", roomId, name: "Impostor" });
    expect((await guest.client.waitForError()).code).toBe("invalid-message");

    expect(guest.client.ws.readyState).toBe(WebSocket.OPEN);
    expect(server.registry.getRoomInfo(roomId)).toMatchObject({
      participantCount: 2,
      full: false,
    });
    await settle();
    // None of the rejected frames reached or disturbed the host.
    expect(host.messages.map((m) => m.type)).toEqual(["joined", "room-state"]);

    // Normal relay still works afterwards.
    guest.client.send({ type: "offer", to: hostId, sdp: "v=0 after-errors" });
    expect(await host.waitFor("offer")).toEqual({
      type: "offer",
      from: guest.id,
      sdp: "v=0 after-errors",
    });
  });

  it("rejects an oversized (>64 KiB) message from an admitted participant with message-too-large and relays nothing", async () => {
    const { server, port } = await startServer();
    const { roomId, host, hostId } = await createRoomWithHost(port);
    const guest = await joinGuest(port, roomId, "Grace");
    await host.waitFor("room-state", (m) => m.participants.length === 2);

    const payload = JSON.stringify({ type: "offer", to: hostId, sdp: "x".repeat(70 * 1024) });
    expect(Buffer.byteLength(payload)).toBeGreaterThan(MAX_MESSAGE_BYTES);
    guest.client.sendRaw(payload);
    expect((await guest.client.waitForError()).code).toBe("message-too-large");
    expect(guest.client.ws.readyState).toBe(WebSocket.OPEN);
    await settle();
    expect(host.messages.some((m) => m.type === "offer")).toBe(false);
    expect(server.registry.getRoomInfo(roomId)?.participantCount).toBe(2);

    guest.client.send({ type: "offer", to: hostId, sdp: "small-enough" });
    expect(await host.waitFor("offer")).toEqual({
      type: "offer",
      from: guest.id,
      sdp: "small-enough",
    });
  });

  it("rejects an oversized first message with message-too-large and closes with 4000 without enrolling", async () => {
    const { server, port } = await startServer();
    const { roomId } = await createRoom(port);
    const client = await connect(port);

    client.sendRaw(JSON.stringify({ type: "join", roomId, name: "x".repeat(70 * 1024) }));
    expect((await client.waitForError()).code).toBe("message-too-large");
    expect(await client.closed).toMatchObject({ code: CLOSE_CODES.INVALID_FIRST_MESSAGE });
    expect(server.registry.getRoomInfo(roomId)?.participantCount).toBe(0);
  });

  it("accepts a message of exactly 64 KiB and rejects one byte more", async () => {
    const { port } = await startServer();
    const ctx = await createRoomWithHost(port);
    const guest = await joinGuest(port, ctx.roomId, "Guest");
    await ctx.host.waitFor("room-state", (m) => m.participants.length === 2);

    const prefix = JSON.stringify({ type: "offer", to: ctx.hostId, sdp: "" });
    const exactLength = MAX_MESSAGE_BYTES - Buffer.byteLength(prefix);
    const exactPayload = JSON.stringify({
      type: "offer",
      to: ctx.hostId,
      sdp: "a".repeat(exactLength),
    });
    expect(Buffer.byteLength(exactPayload)).toBe(MAX_MESSAGE_BYTES);

    guest.client.send({ type: "offer", to: ctx.hostId, sdp: "a".repeat(exactLength) });
    const relayed = await ctx.host.waitFor("offer", (m) => m.sdp.startsWith("a"));
    expect(relayed.from).toBe(guest.id);
    expect(relayed.sdp).toHaveLength(exactLength);

    guest.client.send({ type: "offer", to: ctx.hostId, sdp: "a".repeat(exactLength + 1) });
    expect((await guest.client.waitForError()).code).toBe("message-too-large");
    await settle(80);
    expect(ctx.host.all("offer")).toHaveLength(1);
  });

  it("terminates connections that exceed the 256 KiB hard frame limit (1009) and broadcasts the removal", async () => {
    const { server, port } = await startServer();
    const { roomId, host, hostId } = await createRoomWithHost(port);
    const guest = await joinGuest(port, roomId, "Grace");
    await host.waitFor("room-state", (m) => m.participants.length === 2);

    const huge = JSON.stringify({ type: "offer", to: hostId, sdp: "y".repeat(300 * 1024) });
    guest.client.sendRaw(huge);
    expect(await guest.client.closed).toMatchObject({ code: 1009 });

    const state = await host.waitFor("room-state");
    expect(state.participants.map((p) => p.id)).toEqual([hostId]);
    expect(server.registry.getRoomInfo(roomId)?.participantCount).toBe(1);
  });
});

describe("heartbeat", () => {
  it("removes a participant that stops answering pings and broadcasts room-state", async () => {
    const { server, port } = await startServer({ heartbeatIntervalMs: 150 });
    const { roomId, host, hostId } = await createRoomWithHost(port);
    const guest = await joinGuest(port, roomId, "Grace", { autoPong: false });
    await host.waitFor("room-state", (m) => m.participants.length === 2);

    const state = await host.waitFor(
      "room-state",
      (m) => m.participants.length === 1 && m.participants[0].id === hostId,
      3000,
    );
    expect(state.participants).toHaveLength(1);
    expect(server.registry.getRoomInfo(roomId)?.participantCount).toBe(1);
    expect(guest.client.ws.readyState).toBe(WebSocket.CLOSED);

    // The freed seat can be reused.
    const newcomer = await joinGuest(port, roomId, "Linus");
    const updated = await host.waitFor("room-state", (m) => m.participants.length === 2);
    expect(participantEntry(updated, newcomer.id)?.name).toBe("Linus");
    host.send({ type: "offer", to: newcomer.id, sdp: "still-alive" });
    expect(await newcomer.client.waitFor("offer")).toEqual({
      type: "offer",
      from: hostId,
      sdp: "still-alive",
    });
  });

  it("removes a waiter that stops answering pings and updates the moderators", async () => {
    const { port, roomId, host } = await (async () => {
      const ctx = await startServer({ heartbeatIntervalMs: 120 });
      const h = await createRoomWithHost(ctx.port);
      h.host.send({ type: "waiting-room", enabled: true });
      await h.host.waitFor("room-state");
      return { ...ctx, ...h };
    })();

    const waiter = await connect(port, { autoPong: false });
    waiter.send({ type: "join", roomId, name: "Grace" });
    await waiter.waitFor("waiting");
    await host.waitFor("room-state", (m) => m.waiting.length === 1);
    const after = await host.waitFor("room-state", (m) => m.waiting.length === 0, 3000);
    expect(after.waiting).toEqual([]);
    expect(after.participants).toHaveLength(1);
  });

  it("keeps healthy auto-ponging connections alive across many ping cycles", async () => {
    const { server, port } = await startServer({ heartbeatIntervalMs: 60 });
    const { roomId, host, hostId } = await createRoomWithHost(port);
    const guest = await joinGuest(port, roomId, "Grace");
    await host.waitFor("room-state", (m) => m.participants.length === 2);

    await settle(60 * 5);
    expect(server.registry.getRoomInfo(roomId)?.participantCount).toBe(2);
    expect(host.messages.map((m) => m.type)).toEqual(["joined", "room-state"]);
    expect(guest.client.messages.map((m) => m.type)).toEqual(["joined"]);

    host.send({ type: "offer", to: guest.id, sdp: "still-alive" });
    expect(await guest.client.waitFor("offer")).toEqual({
      type: "offer",
      from: hostId,
      sdp: "still-alive",
    });
  });
});

describe("room expiry with real timers", () => {
  it("expires an empty room after the configured grace period", async () => {
    const { server, port } = await startServer({ roomGraceMs: 120 });
    const { roomId } = await createRoom(port);
    expect(await roomStatus(port, roomId)).toBe(200);

    await until(async () => (await roomStatus(port, roomId)) === 404);
    expect(server.registry.getRoomInfo(roomId)).toBeNull();

    const client = await connect(port);
    client.send({ type: "join", roomId, name: "Ada" });
    expect((await client.waitForError()).code).toBe("room-not-found");
    expect(await client.closed).toMatchObject({ code: CLOSE_CODES.ROOM_NOT_FOUND });
  });

  it("keeps an occupied room alive past the grace period and expires it after the last participant leaves", async () => {
    const { server, port } = await startServer({ roomGraceMs: 120 });
    const { roomId, host } = await createRoomWithHost(port);

    await settle(300);
    expect(await roomStatus(port, roomId)).toBe(200);
    expect(server.registry.getRoomInfo(roomId)?.participantCount).toBe(1);

    host.disconnect();
    await until(() => server.registry.getRoomInfo(roomId)?.participantCount === 0);
    expect(server.registry.getRoomInfo(roomId)).toMatchObject({
      roomId,
      participantCount: 0,
      maxParticipants: null,
      full: false,
    });
    expect(await roomStatus(port, roomId)).toBe(200);

    await until(async () => (await roomStatus(port, roomId)) === 404);
  });

  it("cancels expiry when someone joins a room emptied during the grace period", async () => {
    const { server, port } = await startServer({ roomGraceMs: 150 });
    const { roomId, host } = await createRoomWithHost(port);
    host.send({ type: "leave" });
    await host.closed;

    const second = await connect(port);
    const joined = await joinRoom(second, roomId, "Grace");
    expect(joined.self.role).toBe("host");

    await settle(350);
    expect(await roomStatus(port, roomId)).toBe(200);
    expect(server.registry.getRoomInfo(roomId)?.participantCount).toBe(1);
  });

  it("notifies waiting visitors with room-not-found and closes them with 4001 when the empty room expires", async () => {
    const { server, port } = await startServer({ roomGraceMs: 150 });
    const { roomId, host, hostToken } = await createRoomWithHost(port);
    host.send({ type: "waiting-room", enabled: true });
    await host.waitFor("room-state");

    const waiter = await connect(port);
    waiter.send({ type: "join", roomId, name: "Grace" });
    const waiting: MessageOf<"waiting"> = await waiter.waitFor("waiting");
    await host.waitFor("room-state", (m) => m.waiting.length === 1);

    // Host leaves; the waiter does not keep the room alive.
    host.send({ type: "leave" });
    await host.closed;
    expect(await roomStatus(port, roomId)).toBe(200);

    const error = await waiter.waitForError("room-not-found", 3000);
    expect(error.code).toBe("room-not-found");
    expect(await waiter.closed).toMatchObject({ code: CLOSE_CODES.ROOM_NOT_FOUND });
    expect(server.registry.getRoomInfo(roomId)).toBeNull();

    // The host token cannot resurrect an expired room.
    const late = await connect(port);
    late.send({ type: "join", roomId, name: "Ada", hostToken });
    expect((await late.waitForError()).code).toBe("room-not-found");
    expect(await late.closed).toMatchObject({ code: CLOSE_CODES.ROOM_NOT_FOUND });
    expect(waiting.self.name).toBe("Grace");
  });
});
