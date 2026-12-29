import { SERVER_URL } from "../constants";
import { expect, test } from "../fixtures";

/**
 * Raw WebSocket probe run from the browser page (so the browser supplies the
 * allowed Origin header). It creates a throwaway room, joins as host and as a
 * regular participant, then sends moderation/settings/chat commands directly
 * over the wire to prove the server enforces the permission matrix even when
 * the UI hides the controls.
 */
test.describe("protocol-level permission enforcement", () => {
  test("server rejects direct commands from participants and co-hosts outside their matrix, and rejects chat while disabled", async ({
    page,
  }) => {
    // Navigate to the app origin first so fetch/WebSocket carry an allowed Origin.
    await page.goto("/");

    const result = await page.evaluate(async (serverUrl) => {
      type Json = Record<string, any>;
      type Predicate = (message: Json) => boolean;
      interface ReplyLog {
        after: string;
        type: string;
        code: string | null;
        message: string | null;
      }

      /**
       * Socket wrapper with a message queue. `waitFor` resolves with the first
       * queued or future message that matches the predicate, so broadcasts from
       * earlier commands (room-state, chat) are never mistaken for a reply.
       */
      class ProbeSocket {
        private queue: Json[] = [];
        private waiter: { predicate: Predicate; resolve: (message: Json) => void } | null = null;

        private readonly ws: WebSocket;

        constructor(ws: WebSocket) {
          this.ws = ws;
          ws.addEventListener("message", (event) => {
            const message = JSON.parse(String(event.data)) as Json;
            const waiter = this.waiter;
            if (waiter !== null && waiter.predicate(message)) {
              this.waiter = null;
              waiter.resolve(message);
            } else {
              this.queue.push(message);
            }
          });
        }

        send(payload: Json): void {
          this.ws.send(JSON.stringify(payload));
        }

        sendAndWait(payload: Json, predicate: Predicate, timeoutMs = 8000): Promise<Json> {
          const reply = this.waitFor(predicate, timeoutMs);
          this.send(payload);
          return reply;
        }

        waitFor(predicate: Predicate, timeoutMs = 8000): Promise<Json> {
          const queuedIndex = this.queue.findIndex(predicate);
          if (queuedIndex >= 0) {
            return Promise.resolve(this.queue.splice(queuedIndex, 1)[0]);
          }
          return new Promise((resolve, reject) => {
            const timer = window.setTimeout(() => {
              this.waiter = null;
              reject(new Error("Timed out waiting for a server message"));
            }, timeoutMs);
            this.waiter = {
              predicate,
              resolve: (message) => {
                window.clearTimeout(timer);
                resolve(message);
              },
            };
          });
        }

        close(): void {
          this.ws.close();
        }
      }

      const isType =
        (type: string): Predicate =>
        (message) =>
          message.type === type;

      const createdResponse = await fetch(`${serverUrl}/api/rooms`, { method: "POST" });
      const created = (await createdResponse.json()) as { roomId: string; hostToken: string };
      const wsUrl = `${serverUrl.replace(/^http/, "ws")}/ws`;

      const open = (): Promise<ProbeSocket> =>
        new Promise((resolve, reject) => {
          const ws = new WebSocket(wsUrl);
          ws.addEventListener("open", () => resolve(new ProbeSocket(ws)));
          ws.addEventListener("error", () => reject(new Error("WebSocket failed to open")));
        });
      const log = (after: string, reply: Json): ReplyLog => ({
        after,
        type: String(reply.type),
        code: reply.code === undefined ? null : String(reply.code),
        message: reply.message === undefined ? null : String(reply.message),
      });

      const host = await open();
      const hostJoined = await host.sendAndWait(
        { type: "join", roomId: created.roomId, name: "HostProbe", hostToken: created.hostToken },
        isType("joined"),
      );
      const hostId = (hostJoined.self as Json).id as string;

      const probe = await open();
      const probeJoined = await probe.sendAndWait(
        { type: "join", roomId: created.roomId, name: "Probe" },
        isType("joined"),
      );
      const probeId = (probeJoined.self as Json).id as string;

      // The host learns about the new participant through a room-state broadcast.
      const hostSawProbe = await host.waitFor(
        (message) =>
          message.type === "room-state" &&
          Array.isArray(message.participants) &&
          message.participants.some((participant: Json) => participant.id === probeId),
      );

      // Chat works while enabled: the sender receives the broadcast with its own id.
      const chatReply = await probe.sendAndWait(
        { type: "chat", text: "hello from probe" },
        isType("chat"),
      );

      // Host disables chat globally (its own socket also receives the chat echo first).
      const disabledState = await host.sendAndWait(
        { type: "chat-enabled", enabled: false },
        (message) => message.type === "room-state" && message.settings?.chatEnabled === false,
      );
      // The probe receives the same broadcast; keep it queued (not an error reply).
      await probe.waitFor(
        (message) => message.type === "room-state" && message.settings?.chatEnabled === false,
      );

      // Sends a command that must be rejected; returns the error reply as a log.
      const sendExpectingError = async (
        socket: ProbeSocket,
        command: Json,
      ): Promise<ReplyLog> => {
        const reply = await socket.sendAndWait(
          command,
          (message) => message.type === "error" || message.type === "removed",
        );
        return log(String(command.type), reply);
      };

      // A regular participant may run none of the moderation/settings commands.
      const participantReplies: ReplyLog[] = [];
      const participantCommands: Json[] = [
        { type: "set-cohost", participantId: hostId, enabled: true },
        { type: "mute-all" },
        { type: "end-meeting" },
        { type: "lock", locked: true },
        { type: "waiting-room", enabled: true },
        { type: "chat-enabled", enabled: true },
        { type: "admit", waitingId: "w-missing" },
        { type: "reject", waitingId: "w-missing" },
        { type: "participant-mute", participantId: hostId },
        { type: "participant-camera-off", participantId: hostId },
        { type: "kick", participantId: hostId },
        { type: "participant-chat-block", participantId: hostId, blocked: true },
      ];
      for (const command of participantCommands) {
        participantReplies.push(await sendExpectingError(probe, command));
      }

      // Sending chat while globally disabled is rejected for the participant.
      const chatRejection = await sendExpectingError(probe, {
        type: "chat",
        text: "should not pass",
      });

      // Host promotes the probe to co-host: the probe is told via room-state.
      const promoteReply = await host.sendAndWait(
        { type: "set-cohost", participantId: probeId, enabled: true },
        (message) =>
          message.type === "room-state" &&
          Array.isArray(message.participants) &&
          message.participants.some(
            (participant: Json) => participant.id === probeId && participant.role === "co-host",
          ),
      );
      const promotedProbe = (promoteReply.participants as Json[]).find(
        (entry) => entry.id === probeId,
      );
      const probeRoleUpdate = await probe.waitFor(
        (message) => message.type === "room-state" && message.self?.role === "co-host",
      );

      // A co-host may use room-wide settings such as lock.
      const cohostLockReply = await probe.sendAndWait(
        { type: "lock", locked: true },
        (message) => message.type === "room-state" && message.settings?.locked === true,
      );

      // ...but not host-only commands or moderation targeting the host.
      const cohostReplies: ReplyLog[] = [];
      const cohostCommands: Json[] = [
        { type: "set-cohost", participantId: hostId, enabled: false },
        { type: "mute-all" },
        { type: "end-meeting" },
        { type: "participant-mute", participantId: hostId },
        { type: "participant-camera-off", participantId: hostId },
        { type: "kick", participantId: hostId },
        { type: "participant-chat-block", participantId: hostId, blocked: true },
      ];
      for (const command of cohostCommands) {
        cohostReplies.push(await sendExpectingError(probe, command));
      }

      // Clean shutdown: explicit leave, then close both sockets.
      probe.send({ type: "leave" });
      host.send({ type: "leave" });
      await new Promise<void>((resolve) => window.setTimeout(resolve, 100));
      probe.close();
      host.close();

      const chatMessage = chatReply.message as Json | undefined;
      return {
        createStatus: createdResponse.status,
        hostRole: (hostJoined.self as Json | undefined)?.role ?? null,
        probeRole: (probeJoined.self as Json | undefined)?.role ?? null,
        probeId,
        hostSawProbeType: String(hostSawProbe.type),
        hostSawProbeRole:
          ((hostSawProbe.participants as Json[]).find((entry) => entry.id === probeId)?.role ??
            null) as string | null,
        chatType: String(chatReply.type),
        chatText: (chatMessage?.text ?? null) as string | null,
        chatFrom: (chatMessage?.from ?? null) as string | null,
        disabledStateType: String(disabledState.type),
        disabledChatEnabled:
          ((disabledState.settings as Json | undefined)?.chatEnabled ?? null) as boolean | null,
        participantReplies,
        chatRejection,
        promoteType: String(promoteReply.type),
        promotedRole: (promotedProbe?.role ?? null) as string | null,
        probeRoleUpdateType: String(probeRoleUpdate.type),
        cohostLockType: String(cohostLockReply.type),
        cohostLocked:
          ((cohostLockReply.settings as Json | undefined)?.locked ?? null) as boolean | null,
        cohostReplies,
      };
    }, SERVER_URL);

    expect(result.createStatus).toBe(201);
    expect(result.hostRole).toBe("host");
    expect(result.probeRole).toBe("participant");
    expect(result.hostSawProbeType).toBe("room-state");
    expect(result.hostSawProbeRole).toBe("participant");
    expect(result.chatType).toBe("chat");
    expect(result.chatText).toBe("hello from probe");
    expect(result.chatFrom).toBe(result.probeId);
    expect(result.disabledStateType).toBe("room-state");
    expect(result.disabledChatEnabled).toBe(false);

    expect(result.participantReplies.map((reply) => reply.after)).toEqual([
      "set-cohost",
      "mute-all",
      "end-meeting",
      "lock",
      "waiting-room",
      "chat-enabled",
      "admit",
      "reject",
      "participant-mute",
      "participant-camera-off",
      "kick",
      "participant-chat-block",
    ]);
    for (const reply of result.participantReplies) {
      expect(reply.type, reply.after).toBe("error");
      expect(reply.code, reply.after).toBe("permission-denied");
      expect(reply.message, reply.after).toBe("You do not have permission to do that");
    }
    expect(result.chatRejection).toEqual({
      after: "chat",
      type: "error",
      code: "chat-disabled",
      message: "Chat is disabled",
    });

    expect(result.promoteType).toBe("room-state");
    expect(result.promotedRole).toBe("co-host");
    expect(result.probeRoleUpdateType).toBe("room-state");

    expect(result.cohostLockType).toBe("room-state");
    expect(result.cohostLocked).toBe(true);

    expect(result.cohostReplies.map((reply) => reply.after)).toEqual([
      "set-cohost",
      "mute-all",
      "end-meeting",
      "participant-mute",
      "participant-camera-off",
      "kick",
      "participant-chat-block",
    ]);
    for (const reply of result.cohostReplies) {
      expect(reply.type, reply.after).toBe("error");
      expect(reply.code, reply.after).toBe("permission-denied");
      expect(reply.message, reply.after).toBe("You do not have permission to do that");
    }
  });
});
