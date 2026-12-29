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
  type PeerInfo,
  type ServerMessage,
} from "./protocol.js";
import type { JoinRejectionReason, Participant, RoomRegistry } from "./rooms.js";

export interface SignalingServer {
  wss: WebSocketServer;
  /** Stop accepting upgrades, terminate signaling sockets, and clear the heartbeat. */
  close(): Promise<void>;
}

interface ConnectionState {
  ws: WebSocket;
  roomId: string | null;
  participant: Participant | null;
  joined: boolean;
  /** Set once the connection is leaving/closing so no further frames are processed. */
  departed: boolean;
  /** Heartbeat flag: true after a pong (or on connect), false while awaiting one. */
  alive: boolean;
}

const ERROR_MESSAGES: Record<ErrorCode, string> = {
  "room-not-found": "Meeting not found",
  "room-full": "Meeting is full",
  "invalid-name": "Display name must be between 1 and 40 characters",
  "not-joined": "Join a room before sending signaling messages",
  "no-peer": "The other participant is not in the meeting",
  "invalid-message": "Invalid signaling message",
  "message-too-large": "Signaling message exceeds the 64 KiB limit",
};

const JOIN_REJECTIONS: Record<JoinRejectionReason, { closeCode: AppCloseCode; errorCode: ErrorCode }> = {
  "room-not-found": { closeCode: CLOSE_CODES.ROOM_NOT_FOUND, errorCode: "room-not-found" },
  "room-full": { closeCode: CLOSE_CODES.ROOM_FULL, errorCode: "room-full" },
  "invalid-name": { closeCode: CLOSE_CODES.INVALID_NAME, errorCode: "invalid-name" },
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

function toPeerInfo(participant: Participant): PeerInfo {
  return {
    id: participant.id,
    name: participant.name,
    mediaState: {
      audioEnabled: participant.mediaState.audioEnabled,
      videoEnabled: participant.mediaState.videoEnabled,
    },
  };
}

/**
 * Attach the `/ws` signaling endpoint to an HTTP server.
 *
 * - Upgrades require path `/ws` and an `Origin` header listed in `ALLOWED_ORIGINS`.
 * - The first valid message must be `join`; every other frame is routed only
 *   after admission.
 * - Media never passes through here: only JSON signaling messages are relayed
 *   between the two seats of a room.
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

  function sendToParticipant(participant: Participant, message: ServerMessage): void {
    send(participant.ws, message);
  }

  function sendError(ws: WebSocket, code: ErrorCode): void {
    send(ws, { type: "error", code, message: ERROR_MESSAGES[code] });
  }

  /** Remove the participant from their room and notify the remaining peer. Idempotent. */
  function depart(state: ConnectionState): void {
    const participant = state.participant;
    const roomId = state.roomId;
    if (!participant || !roomId) return;

    // Clear local references first so re-entrant cleanup cannot double-leave.
    state.participant = null;
    state.roomId = null;
    state.joined = false;

    const peer = registry.getPeer(roomId, participant.id);
    const result = registry.leave(roomId, participant.id);
    if (result.removed && peer) {
      sendToParticipant(peer, { type: "peer-left", peerId: participant.id });
    }
  }

  /** Single cleanup path for close, error, and shutdown. */
  function cleanup(ws: WebSocket): void {
    const state = states.get(ws);
    if (!state) return;
    states.delete(ws);
    state.departed = true;
    depart(state);
  }

  function closeAfterError(state: ConnectionState, code: ErrorCode, closeCode: AppCloseCode): void {
    sendError(state.ws, code);
    state.departed = true;
    state.ws.close(closeCode, code);
  }

  function handleJoin(state: ConnectionState, message: JoinMessage): void {
    const result = registry.join(message.roomId, message.name, state.ws);
    if (!result.ok) {
      const rejection = JOIN_REJECTIONS[result.reason];
      closeAfterError(state, rejection.errorCode, rejection.closeCode);
      return;
    }

    state.roomId = message.roomId;
    state.participant = result.participant;
    state.joined = true;

    send(state.ws, {
      type: "joined",
      roomId: message.roomId,
      self: { id: result.participant.id, name: result.participant.name },
      peer: result.peer ? toPeerInfo(result.peer) : null,
    });

    if (result.peer) {
      sendToParticipant(result.peer, {
        type: "peer-joined",
        peer: toPeerInfo(result.participant),
      });
    }
  }

  function handleJoinedMessage(state: ConnectionState, message: ClientMessage): void {
    const ws = state.ws;
    const participant = state.participant;
    const roomId = state.roomId;
    if (!participant || !roomId) return;

    switch (message.type) {
      case "join": {
        sendError(ws, "invalid-message");
        return;
      }
      case "leave": {
        depart(state);
        state.departed = true;
        ws.close(1000, "Left");
        return;
      }
      case "offer":
      case "answer": {
        const peer = registry.getPeer(roomId, participant.id);
        if (!peer) {
          sendError(ws, "no-peer");
          return;
        }
        sendToParticipant(peer, { type: message.type, from: participant.id, sdp: message.sdp });
        return;
      }
      case "ice-candidate": {
        const peer = registry.getPeer(roomId, participant.id);
        if (!peer) return; // silently dropped while alone
        sendToParticipant(peer, {
          type: "ice-candidate",
          from: participant.id,
          candidate: message.candidate,
        });
        return;
      }
      case "media-state": {
        registry.updateMediaState(roomId, participant.id, {
          audioEnabled: message.audioEnabled,
          videoEnabled: message.videoEnabled,
        });
        const peer = registry.getPeer(roomId, participant.id);
        if (peer) {
          sendToParticipant(peer, {
            type: "media-state",
            from: participant.id,
            audioEnabled: message.audioEnabled,
            videoEnabled: message.videoEnabled,
          });
        }
        return;
      }
      case "restart-request": {
        const peer = registry.getPeer(roomId, participant.id);
        if (!peer) {
          sendError(ws, "no-peer");
          return;
        }
        sendToParticipant(peer, { type: "restart-request", from: participant.id });
        return;
      }
    }
  }

  wss.on("connection", (ws: WebSocket) => {
    const state: ConnectionState = {
      ws,
      roomId: null,
      participant: null,
      joined: false,
      departed: false,
      alive: true,
    };
    states.set(ws, state);

    ws.on("pong", () => {
      state.alive = true;
      if (state.participant) state.participant.alive = true;
    });

    ws.on("message", (data: RawData, isBinary: boolean) => {
      if (state.departed) return;

      if (rawByteLength(data) > MAX_MESSAGE_BYTES) {
        if (!state.joined) {
          closeAfterError(state, "message-too-large", CLOSE_CODES.INVALID_FIRST_MESSAGE);
        } else {
          sendError(ws, "message-too-large");
        }
        return;
      }

      if (isBinary) {
        if (!state.joined) {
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
        if (!state.joined) {
          closeAfterError(state, "invalid-message", CLOSE_CODES.INVALID_FIRST_MESSAGE);
        } else {
          sendError(ws, "invalid-message");
        }
        return;
      }

      const result = parseClientMessage(parsed);
      if (!result.ok) {
        if (!state.joined) {
          closeAfterError(state, "invalid-message", CLOSE_CODES.INVALID_FIRST_MESSAGE);
        } else {
          sendError(ws, "invalid-message");
        }
        return;
      }

      if (!state.joined) {
        if (result.message.type !== "join") {
          // Valid signaling messages before admission get a precise error and
          // are dropped; the connection may still send a valid join.
          sendError(ws, "not-joined");
          return;
        }
        handleJoin(state, result.message);
        return;
      }

      handleJoinedMessage(state, result.message);
    });

    ws.on("error", () => {
      cleanup(ws);
    });

    ws.on("close", () => {
      cleanup(ws);
    });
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
