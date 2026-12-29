import type { IncomingMessage, Server as HttpServer } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, WebSocket, type RawData } from "ws";
import type { ServerConfig } from "./config.js";
import {
  CLOSE_CODES,
  MAX_MESSAGE_BYTES,
  WS_MAX_PAYLOAD_BYTES,
  parseClientMessage,
  type AppCloseCode,
  type ClientMessage,
  type ErrorCode,
  type JoinMessage,
  type ModerationAction,
  type PeerInfo,
  type RemovedReason,
  type Role,
  type RoomSettings,
  type SelfInfo,
  type ServerMessage,
  type WaitingInfo,
} from "./protocol.js";
import {
  isValidChatText,
  normalizeChatText,
  type JoinRejectionReason,
  type Participant,
  type Room,
  type RoomRegistry,
  type Waiter,
} from "./rooms.js";

export interface SignalingServer {
  wss: WebSocketServer;
  /** Stop accepting upgrades, terminate signaling sockets, and clear the heartbeat. */
  close(): Promise<void>;
}

interface ConnectionState {
  ws: WebSocket;
  roomId: string | null;
  participant: Participant | null;
  waiter: Waiter | null;
  /** Set once the connection is leaving/closing so no further frames are processed. */
  departed: boolean;
  /** Heartbeat flag: true after a pong (or on connect), false while awaiting one. */
  alive: boolean;
}

const ERROR_MESSAGES: Record<ErrorCode, string> = {
  "room-not-found": "Meeting not found",
  "room-full": "Meeting is full",
  "room-locked": "Meeting is locked",
  "invalid-name": "Display name must be between 1 and 40 characters",
  "not-joined": "Join a room before sending signaling messages",
  "participant-not-found": "Participant not found",
  "waiting-not-found": "Waiting visitor not found",
  "permission-denied": "You do not have permission to do that",
  "chat-disabled": "Chat is disabled",
  "chat-blocked": "Chat is blocked for you",
  "invalid-message": "Invalid signaling message",
  "message-too-large": "Signaling message exceeds the 64 KiB limit",
};

const JOIN_REJECTIONS: Record<
  JoinRejectionReason,
  { closeCode: AppCloseCode; errorCode: ErrorCode }
> = {
  "room-not-found": { closeCode: CLOSE_CODES.ROOM_NOT_FOUND, errorCode: "room-not-found" },
  "room-full": { closeCode: CLOSE_CODES.ROOM_FULL, errorCode: "room-full" },
  "room-locked": { closeCode: CLOSE_CODES.ROOM_LOCKED, errorCode: "room-locked" },
  "invalid-name": { closeCode: CLOSE_CODES.INVALID_NAME, errorCode: "invalid-name" },
};

const MODERATION_MESSAGES: Record<ModerationAction, (byName: string) => string> = {
  mute: (byName) => `${byName} muted you`,
  "ask-unmute": (byName) => `${byName} asked you to unmute`,
  "camera-off": (byName) => `${byName} turned off your camera`,
  "ask-camera-on": (byName) => `${byName} asked you to turn on your camera`,
  "chat-blocked": (byName) => `${byName} blocked your chat`,
  "chat-unblocked": (byName) => `${byName} unblocked your chat`,
};

const REMOVED_CLOSE_REASONS: Record<RemovedReason, AppCloseCode> = {
  kicked: CLOSE_CODES.KICKED,
  "meeting-ended": CLOSE_CODES.MEETING_ENDED,
  "waiting-rejected": CLOSE_CODES.WAITING_REJECTED,
};

function writeHttpError(socket: Duplex, status: number, reason: string): void {
  const body = `${reason}\n`;
  socket.end(
    `HTTP/1.1 ${status} ${reason}\r\n` +
      "Connection: close\r\n" +
      "Content-Type: text/plain; charset=utf-8\r\n" +
      `Content-Length: ${Buffer.byteLength(body)}\r\n` +
      "\r\n" +
      body,
  );
}

function rawByteLength(data: RawData): number {
  if (typeof data === "string") return Buffer.byteLength(data, "utf8");
  if (Buffer.isBuffer(data)) return data.byteLength;
  if (Array.isArray(data)) return data.reduce((total, part) => total + part.byteLength, 0);
  return data.byteLength;
}

function rawToString(data: RawData): string {
  if (typeof data === "string") return data;
  if (Buffer.isBuffer(data)) return data.toString("utf8");
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  return Buffer.from(data).toString("utf8");
}

function isModerator(role: Role): boolean {
  return role === "host" || role === "co-host";
}

function toSelfInfo(participant: Participant): SelfInfo {
  return { id: participant.id, name: participant.name, role: participant.role };
}

function toPeerInfo(participant: Participant): PeerInfo {
  return {
    id: participant.id,
    name: participant.name,
    role: participant.role,
    mediaState: {
      audioEnabled: participant.mediaState.audioEnabled,
      videoEnabled: participant.mediaState.videoEnabled,
    },
    audioLocked: participant.audioLocked,
    videoLocked: participant.videoLocked,
    chatBlocked: participant.chatBlocked,
  };
}

function toWaitingInfo(waiter: Waiter): WaitingInfo {
  return { id: waiter.id, name: waiter.name };
}

function roomSettings(room: Room): RoomSettings {
  return {
    locked: room.locked,
    waitingRoomEnabled: room.waitingRoomEnabled,
    chatEnabled: room.chatEnabled,
  };
}

/**
 * Attach the `/ws` signaling endpoint to an HTTP server.
 *
 * - Upgrades require path `/ws` and an `Origin` header listed in `ALLOWED_ORIGINS`.
 * - The first valid message must be `join`; every other frame is routed only
 *   after admission. Waiters may only send `leave` until a moderator admits them.
 * - Media never passes through here: signaling and moderation messages are
 *   relayed only between admitted participants of the same room.
 * - Every material change broadcasts an authoritative `room-state` snapshot to
 *   each admitted participant (with the waiting list filtered to moderators).
 */
export function attachSignaling(
  httpServer: HttpServer,
  config: ServerConfig,
  registry: RoomRegistry,
): SignalingServer {
  const allowedOrigins = new Set(config.allowedOrigins);
  const wss = new WebSocketServer({ noServer: true, maxPayload: WS_MAX_PAYLOAD_BYTES });
  const states = new Map<WebSocket, ConnectionState>();

  function send(ws: WebSocket, message: ServerMessage): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify(message));
  }

  function sendError(ws: WebSocket, code: ErrorCode): void {
    send(ws, { type: "error", code, message: ERROR_MESSAGES[code] });
  }

  function sendModeration(
    target: Participant,
    action: ModerationAction,
    byName: string,
  ): void {
    send(target.ws, {
      type: "moderation",
      action,
      byName,
      message: MODERATION_MESSAGES[action](byName),
    });
  }

  /** Authoritative snapshot for one admitted viewer; waiting list only for moderators. */
  function snapshotFor(room: Room, viewer: Participant) {
    return {
      self: toSelfInfo(viewer),
      participants: [...room.participants.values()].map(toPeerInfo),
      settings: roomSettings(room),
      waiting: isModerator(viewer.role)
        ? [...room.waiting.values()].map(toWaitingInfo)
        : [],
    };
  }

  function sendJoined(participant: Participant, room: Room): void {
    send(participant.ws, {
      type: "joined",
      roomId: room.id,
      ...snapshotFor(room, participant),
    });
  }

  function broadcastRoomState(room: Room, excludeIds?: ReadonlySet<string>): void {
    for (const participant of room.participants.values()) {
      if (excludeIds?.has(participant.id)) continue;
      send(participant.ws, { type: "room-state", ...snapshotFor(room, participant) });
    }
  }

  /** Clear local references so no further frames are processed and cleanup is a no-op. */
  function detachState(state: ConnectionState): void {
    state.departed = true;
    state.roomId = null;
    state.participant = null;
    state.waiter = null;
  }

  /** Remove the saved membership from the registry and refresh admitted participants. */
  function removeFromRegistry(
    roomId: string | null,
    participant: Participant | null,
    waiter: Waiter | null,
  ): void {
    if (roomId === null) return;
    const room = registry.getRoom(roomId);
    if (!room) return; // room was ended or expired
    if (participant !== null) {
      const result = registry.leave(roomId, participant.id);
      if (result.removed) broadcastRoomState(room);
    } else if (waiter !== null) {
      if (registry.removeWaiter(roomId, waiter.id)) broadcastRoomState(room);
    }
  }

  /** Explicit `leave`: detach, remove from the room, and close with 1000. */
  function leaveGracefully(state: ConnectionState): void {
    const { ws, roomId, participant, waiter } = state;
    detachState(state);
    removeFromRegistry(roomId, participant, waiter);
    ws.close(1000, "Left");
  }

  /** Single cleanup path for close, error, and heartbeat termination. Idempotent. */
  function cleanup(ws: WebSocket): void {
    const state = states.get(ws);
    if (!state) return;
    states.delete(ws);
    if (state.departed) return;
    const { roomId, participant, waiter } = state;
    detachState(state);
    removeFromRegistry(roomId, participant, waiter);
  }

  function closeAfterError(state: ConnectionState, code: ErrorCode, closeCode: AppCloseCode): void {
    sendError(state.ws, code);
    state.departed = true;
    state.ws.close(closeCode, code);
  }

  /** Notify one connection that it is removed, close with the matching code, and detach it. */
  function removeConnection(
    state: ConnectionState | undefined,
    ws: WebSocket,
    reason: RemovedReason,
    byId: string,
    byName: string,
  ): void {
    if (state) detachState(state);
    send(ws, { type: "removed", reason, byId, byName });
    ws.close(REMOVED_CLOSE_REASONS[reason], reason);
  }

  /** Promote a waiter to an admitted participant on the same socket after admission. */
  function admitWaiterConnection(participant: Participant, room: Room): void {
    const waiterState = states.get(participant.ws);
    if (waiterState) {
      waiterState.waiter = null;
      waiterState.participant = participant;
    }
    sendJoined(participant, room);
  }

  function handleJoin(state: ConnectionState, message: JoinMessage): void {
    const result = registry.join(
      message.roomId,
      message.name,
      state.ws,
      message.hostToken,
    );
    if (!result.ok) {
      const rejection = JOIN_REJECTIONS[result.reason];
      closeAfterError(state, rejection.errorCode, rejection.closeCode);
      return;
    }

    state.roomId = message.roomId;
    if (result.status === "waiting") {
      state.waiter = result.waiter;
      send(state.ws, {
        type: "waiting",
        roomId: result.room.id,
        self: { id: result.waiter.id, name: result.waiter.name },
      });
      // Moderators learn about the new visitor through room-state; other
      // admitted participants receive the same snapshot with an empty list.
      broadcastRoomState(result.room);
      return;
    }

    const { participant, room } = result;
    state.participant = participant;
    sendJoined(participant, room);
    broadcastRoomState(room, new Set([participant.id]));
  }

  /**
   * Resolve a moderation target and enforce the permission matrix. Returns the
   * target participant, or null after sending the correct error to the actor.
   */
  function authorizeTarget(
    actor: Participant,
    room: Room,
    targetId: string,
  ): Participant | null {
    if (actor.role === "participant") {
      sendError(actor.ws, "permission-denied");
      return null;
    }
    if (targetId === actor.id) {
      sendError(actor.ws, "participant-not-found");
      return null;
    }
    const target = room.participants.get(targetId);
    if (!target) {
      sendError(actor.ws, "participant-not-found");
      return null;
    }
    if (actor.role === "co-host" && target.role !== "participant") {
      // Co-hosts may never target the host or another co-host.
      sendError(actor.ws, "permission-denied");
      return null;
    }
    if (actor.role === "host" && target.role === "host") {
      sendError(actor.ws, "permission-denied");
      return null;
    }
    return target;
  }

  function handleChat(actor: Participant, room: Room, rawText: string): void {
    if (!room.chatEnabled) {
      sendError(actor.ws, "chat-disabled");
      return;
    }
    if (actor.chatBlocked) {
      sendError(actor.ws, "chat-blocked");
      return;
    }
    const text = normalizeChatText(rawText);
    if (!isValidChatText(text)) {
      sendError(actor.ws, "invalid-message");
      return;
    }
    const message = registry.createChatMessage(actor, text);
    for (const participant of room.participants.values()) {
      send(participant.ws, { type: "chat", message });
    }
  }

  function handleAdmittedMessage(state: ConnectionState, message: ClientMessage): void {
    const roomId = state.roomId;
    const actor = state.participant;
    if (roomId === null || actor === null) return;
    // Re-read from the registry so a removed connection cannot act.
    const room = registry.getRoom(roomId);
    const liveActor = room?.participants.get(actor.id);
    if (!room || !liveActor) return;

    switch (message.type) {
      case "join": {
        sendError(liveActor.ws, "invalid-message");
        return;
      }
      case "leave": {
        leaveGracefully(state);
        return;
      }
      case "offer":
      case "answer": {
        const target =
          message.to === liveActor.id ? null : room.participants.get(message.to) ?? null;
        if (!target) {
          sendError(liveActor.ws, "participant-not-found");
          return;
        }
        send(target.ws, { type: message.type, from: liveActor.id, sdp: message.sdp });
        return;
      }
      case "restart-request": {
        const target =
          message.to === liveActor.id ? null : room.participants.get(message.to) ?? null;
        if (!target) {
          sendError(liveActor.ws, "participant-not-found");
          return;
        }
        send(target.ws, { type: "restart-request", from: liveActor.id });
        return;
      }
      case "ice-candidate": {
        const target =
          message.to === liveActor.id ? null : room.participants.get(message.to) ?? null;
        if (!target) return; // silently dropped for unknown/self targets
        send(target.ws, {
          type: "ice-candidate",
          from: liveActor.id,
          candidate: message.candidate,
        });
        return;
      }
      case "media-state": {
        registry.updateMediaState(roomId, liveActor.id, {
          audioEnabled: message.audioEnabled,
          videoEnabled: message.videoEnabled,
        });
        broadcastRoomState(room);
        return;
      }
      case "chat": {
        handleChat(liveActor, room, message.text);
        return;
      }
      case "participant-mute": {
        const target = authorizeTarget(liveActor, room, message.participantId);
        if (!target) return;
        registry.forceMute(roomId, target.id);
        broadcastRoomState(room);
        sendModeration(target, "mute", liveActor.name);
        return;
      }
      case "participant-ask-unmute": {
        const target = authorizeTarget(liveActor, room, message.participantId);
        if (!target) return;
        registry.askUnmute(roomId, target.id);
        broadcastRoomState(room);
        sendModeration(target, "ask-unmute", liveActor.name);
        return;
      }
      case "participant-camera-off": {
        const target = authorizeTarget(liveActor, room, message.participantId);
        if (!target) return;
        registry.forceCameraOff(roomId, target.id);
        broadcastRoomState(room);
        sendModeration(target, "camera-off", liveActor.name);
        return;
      }
      case "participant-ask-camera-on": {
        const target = authorizeTarget(liveActor, room, message.participantId);
        if (!target) return;
        registry.askCameraOn(roomId, target.id);
        broadcastRoomState(room);
        sendModeration(target, "ask-camera-on", liveActor.name);
        return;
      }
      case "mute-all": {
        if (liveActor.role !== "host") {
          sendError(liveActor.ws, "permission-denied");
          return;
        }
        const targets = registry.muteAll(roomId, liveActor.id);
        broadcastRoomState(room);
        for (const target of targets) sendModeration(target, "mute", liveActor.name);
        return;
      }
      case "set-cohost": {
        if (liveActor.role !== "host") {
          sendError(liveActor.ws, "permission-denied");
          return;
        }
        if (message.participantId === liveActor.id) {
          sendError(liveActor.ws, "participant-not-found");
          return;
        }
        const target = room.participants.get(message.participantId);
        if (!target || target.role === "host") {
          sendError(liveActor.ws, "participant-not-found");
          return;
        }
        registry.setCohost(roomId, target.id, message.enabled);
        broadcastRoomState(room);
        return;
      }
      case "participant-chat-block": {
        const target = authorizeTarget(liveActor, room, message.participantId);
        if (!target) return;
        registry.setChatBlocked(roomId, target.id, message.blocked);
        broadcastRoomState(room);
        sendModeration(
          target,
          message.blocked ? "chat-blocked" : "chat-unblocked",
          liveActor.name,
        );
        return;
      }
      case "kick": {
        const target = authorizeTarget(liveActor, room, message.participantId);
        if (!target) return;
        const targetState = states.get(target.ws);
        const result = registry.leave(roomId, target.id);
        if (result.removed) {
          removeConnection(
            targetState,
            target.ws,
            "kicked",
            liveActor.id,
            liveActor.name,
          );
          broadcastRoomState(room);
        }
        return;
      }
      case "lock": {
        if (!isModerator(liveActor.role)) {
          sendError(liveActor.ws, "permission-denied");
          return;
        }
        registry.setLocked(roomId, message.locked);
        broadcastRoomState(room);
        return;
      }
      case "waiting-room": {
        if (!isModerator(liveActor.role)) {
          sendError(liveActor.ws, "permission-denied");
          return;
        }
        const result = registry.setWaitingRoom(roomId, message.enabled);
        if (!result) return;
        for (const waiter of result.overflow) {
          const waiterState = states.get(waiter.ws);
          if (waiterState) detachState(waiterState);
          sendError(waiter.ws, "room-full");
          waiter.ws.close(CLOSE_CODES.ROOM_FULL, "room-full");
        }
        const promotedIds = new Set<string>();
        for (const participant of result.admitted) {
          promotedIds.add(participant.id);
          admitWaiterConnection(participant, result.room);
        }
        broadcastRoomState(result.room, promotedIds);
        return;
      }
      case "admit": {
        if (!isModerator(liveActor.role)) {
          sendError(liveActor.ws, "permission-denied");
          return;
        }
        const result = registry.admitWaiter(roomId, message.waitingId);
        if (!result.ok) {
          sendError(liveActor.ws, result.reason);
          return;
        }
        admitWaiterConnection(result.participant, result.room);
        broadcastRoomState(result.room, new Set([result.participant.id]));
        return;
      }
      case "reject": {
        if (!isModerator(liveActor.role)) {
          sendError(liveActor.ws, "permission-denied");
          return;
        }
        const result = registry.rejectWaiter(roomId, message.waitingId);
        if (!result.ok) {
          sendError(liveActor.ws, result.reason);
          return;
        }
        removeConnection(
          states.get(result.waiter.ws),
          result.waiter.ws,
          "waiting-rejected",
          liveActor.id,
          liveActor.name,
        );
        broadcastRoomState(result.room);
        return;
      }
      case "chat-enabled": {
        if (!isModerator(liveActor.role)) {
          sendError(liveActor.ws, "permission-denied");
          return;
        }
        registry.setChatEnabled(roomId, message.enabled);
        broadcastRoomState(room);
        return;
      }
      case "end-meeting": {
        if (liveActor.role !== "host") {
          sendError(liveActor.ws, "permission-denied");
          return;
        }
        const ended = registry.endRoom(roomId);
        if (!ended) return;
        for (const participant of ended.participants) {
          removeConnection(
            states.get(participant.ws),
            participant.ws,
            "meeting-ended",
            liveActor.id,
            liveActor.name,
          );
        }
        for (const waiter of ended.waiters) {
          removeConnection(
            states.get(waiter.ws),
            waiter.ws,
            "meeting-ended",
            liveActor.id,
            liveActor.name,
          );
        }
        return;
      }
    }
  }

  wss.on("connection", (ws: WebSocket) => {
    const state: ConnectionState = {
      ws,
      roomId: null,
      participant: null,
      waiter: null,
      departed: false,
      alive: true,
    };
    states.set(ws, state);

    ws.on("pong", () => {
      state.alive = true;
      if (state.participant) state.participant.alive = true;
      if (state.waiter) state.waiter.alive = true;
    });

    ws.on("message", (data: RawData, isBinary: boolean) => {
      if (state.departed) return;
      const handshaked = state.participant !== null || state.waiter !== null;

      if (rawByteLength(data) > MAX_MESSAGE_BYTES) {
        if (!handshaked) {
          closeAfterError(state, "message-too-large", CLOSE_CODES.INVALID_FIRST_MESSAGE);
        } else {
          sendError(ws, "message-too-large");
        }
        return;
      }

      if (isBinary) {
        if (!handshaked) {
          closeAfterError(state, "invalid-message", CLOSE_CODES.INVALID_FIRST_MESSAGE);
        } else {
          sendError(ws, "invalid-message");
        }
        return;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(rawToString(data));
      } catch {
        if (!handshaked) {
          closeAfterError(state, "invalid-message", CLOSE_CODES.INVALID_FIRST_MESSAGE);
        } else {
          sendError(ws, "invalid-message");
        }
        return;
      }

      const result = parseClientMessage(parsed);
      if (!result.ok) {
        if (!handshaked) {
          closeAfterError(state, "invalid-message", CLOSE_CODES.INVALID_FIRST_MESSAGE);
        } else {
          sendError(ws, "invalid-message");
        }
        return;
      }

      if (state.waiter !== null) {
        // Until a moderator admits them, a waiting visitor may only leave.
        if (result.message.type === "leave") {
          leaveGracefully(state);
        } else {
          sendError(ws, "not-joined");
        }
        return;
      }

      if (state.participant === null) {
        if (result.message.type !== "join") {
          // Valid messages before admission get a precise error and are
          // dropped; the connection may still send a valid join.
          sendError(ws, "not-joined");
          return;
        }
        handleJoin(state, result.message);
        return;
      }

      handleAdmittedMessage(state, result.message);
    });

    ws.on("error", () => {
      cleanup(ws);
    });

    ws.on("close", () => {
      cleanup(ws);
    });
  });

  // When an empty room's grace period elapses while visitors are still waiting,
  // the room is gone: tell each waiter and close them with the not-found code.
  registry.setExpiryListener((_roomId, waiters) => {
    for (const waiter of waiters) {
      const waiterState = states.get(waiter.ws);
      if (waiterState) detachState(waiterState);
      sendError(waiter.ws, "room-not-found");
      waiter.ws.close(CLOSE_CODES.ROOM_NOT_FOUND, "room-not-found");
    }
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      const state = states.get(ws);
      if (!state) continue;
      if (!state.alive) {
        // Missed the previous ping's pong: treat the connection as dead.
        ws.terminate();
        continue;
      }
      state.alive = false;
      if (state.participant) state.participant.alive = false;
      if (state.waiter) state.waiter.alive = false;
      try {
        ws.ping();
      } catch {
        ws.terminate();
      }
    }
  }, config.heartbeatIntervalMs);
  if (typeof (heartbeat as { unref?: () => void }).unref === "function") {
    (heartbeat as { unref: () => void }).unref();
  }

  const handleUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
    let pathname: string;
    try {
      pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    } catch {
      writeHttpError(socket, 400, "Bad Request");
      return;
    }

    if (pathname !== "/ws") {
      writeHttpError(socket, 404, "Not Found");
      return;
    }

    const origin = req.headers.origin;
    if (origin === undefined || !allowedOrigins.has(origin)) {
      writeHttpError(socket, 403, "Forbidden");
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req);
    });
  };

  httpServer.on("upgrade", handleUpgrade);

  let closing: Promise<void> | null = null;
  const close = (): Promise<void> => {
    if (closing) return closing;
    closing = new Promise<void>((resolve) => {
      clearInterval(heartbeat);
      httpServer.off("upgrade", handleUpgrade);
      registry.setExpiryListener(null);
      for (const ws of wss.clients) ws.terminate();
      wss.close(() => {
        states.clear();
        resolve();
      });
    });
    return closing;
  };

  return { wss, close };
}
