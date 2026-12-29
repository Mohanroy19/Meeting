import { z } from "zod";

/** Maximum display-name length after trimming, counted in Unicode code points. */
export const MAX_NAME_LENGTH = 40;

/** Application-level signaling frame limit. */
export const MAX_MESSAGE_BYTES = 64 * 1024;

/** Hard WebSocket frame limit; frames beyond this close the socket with 1009. */
export const WS_MAX_PAYLOAD_BYTES = 256 * 1024;

export const ERROR_CODES = [
  "room-not-found",
  "room-full",
  "invalid-name",
  "not-joined",
  "no-peer",
  "invalid-message",
  "message-too-large",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];
export const errorCodeSchema = z.enum(ERROR_CODES);

/**
 * Application close codes sent after a rejected join or invalid first frame.
 * (Explicit leave uses the standard code 1000; oversized hard-limit frames use 1009.)
 */
export const CLOSE_CODES = {
  INVALID_FIRST_MESSAGE: 4000,
  ROOM_NOT_FOUND: 4001,
  ROOM_FULL: 4002,
  INVALID_NAME: 4003,
} as const;
export type AppCloseCode = (typeof CLOSE_CODES)[keyof typeof CLOSE_CODES];

export const mediaStateSchema = z.object({
  audioEnabled: z.boolean(),
  videoEnabled: z.boolean(),
});
export type MediaState = z.infer<typeof mediaStateSchema>;

export const iceCandidateSchema = z.object({
  candidate: z.string(),
  sdpMid: z.string().nullable(),
  sdpMLineIndex: z.number().int().nonnegative().nullable(),
  usernameFragment: z.string().nullable().optional(),
});
export type IceCandidateData = z.infer<typeof iceCandidateSchema>;

export const participantSchema = z.object({
  id: z.string(),
  name: z.string(),
});
export type ParticipantInfo = z.infer<typeof participantSchema>;

export const peerInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  mediaState: mediaStateSchema,
});
export type PeerInfo = z.infer<typeof peerInfoSchema>;

// ---------------------------------------------------------------------------
// Client -> server
// ---------------------------------------------------------------------------

export const clientMessageSchemas = {
  join: z.object({
    type: z.literal("join"),
    roomId: z.string().min(1),
    // Length and trimming rules are enforced as an `invalid-name` rejection by
    // the room registry, not as a generic schema error, so clients get a
    // precise reason.
    name: z.string(),
  }),
  leave: z.object({ type: z.literal("leave") }),
  offer: z.object({ type: z.literal("offer"), sdp: z.string() }),
  answer: z.object({ type: z.literal("answer"), sdp: z.string() }),
  "ice-candidate": z.object({
    type: z.literal("ice-candidate"),
    candidate: iceCandidateSchema,
  }),
  "media-state": z.object({
    type: z.literal("media-state"),
    audioEnabled: z.boolean(),
    videoEnabled: z.boolean(),
  }),
  "restart-request": z.object({ type: z.literal("restart-request") }),
} as const;

export const clientMessageSchema = z.discriminatedUnion("type", [
  clientMessageSchemas.join,
  clientMessageSchemas.leave,
  clientMessageSchemas.offer,
  clientMessageSchemas.answer,
  clientMessageSchemas["ice-candidate"],
  clientMessageSchemas["media-state"],
  clientMessageSchemas["restart-request"],
]);
export type ClientMessage = z.infer<typeof clientMessageSchema>;
export type JoinMessage = z.infer<typeof clientMessageSchemas.join>;

// ---------------------------------------------------------------------------
// Server -> client
// ---------------------------------------------------------------------------

export const serverMessageSchemas = {
  joined: z.object({
    type: z.literal("joined"),
    roomId: z.string(),
    self: participantSchema,
    peer: peerInfoSchema.nullable(),
  }),
  "peer-joined": z.object({
    type: z.literal("peer-joined"),
    peer: peerInfoSchema,
  }),
  "peer-left": z.object({
    type: z.literal("peer-left"),
    peerId: z.string(),
  }),
  offer: z.object({ type: z.literal("offer"), from: z.string(), sdp: z.string() }),
  answer: z.object({ type: z.literal("answer"), from: z.string(), sdp: z.string() }),
  "ice-candidate": z.object({
    type: z.literal("ice-candidate"),
    from: z.string(),
    candidate: iceCandidateSchema,
  }),
  "media-state": z.object({
    type: z.literal("media-state"),
    from: z.string(),
    audioEnabled: z.boolean(),
    videoEnabled: z.boolean(),
  }),
  "restart-request": z.object({
    type: z.literal("restart-request"),
    from: z.string(),
  }),
  error: z.object({
    type: z.literal("error"),
    code: errorCodeSchema,
    message: z.string(),
  }),
} as const;

export const serverMessageSchema = z.discriminatedUnion("type", [
  serverMessageSchemas.joined,
  serverMessageSchemas["peer-joined"],
  serverMessageSchemas["peer-left"],
  serverMessageSchemas.offer,
  serverMessageSchemas.answer,
  serverMessageSchemas["ice-candidate"],
  serverMessageSchemas["media-state"],
  serverMessageSchemas["restart-request"],
  serverMessageSchemas.error,
]);
export type ServerMessage = z.infer<typeof serverMessageSchema>;

export type ParseResult<T> = { ok: true; message: T } | { ok: false };

export function parseClientMessage(data: unknown): ParseResult<ClientMessage> {
  const result = clientMessageSchema.safeParse(data);
  return result.success ? { ok: true, message: result.data } : { ok: false };
}

export function parseServerMessage(data: unknown): ParseResult<ServerMessage> {
  const result = serverMessageSchema.safeParse(data);
  return result.success ? { ok: true, message: result.data } : { ok: false };
}

export function isMessageTooLarge(byteLength: number): boolean {
  return byteLength > MAX_MESSAGE_BYTES;
}
