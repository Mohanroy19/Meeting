import { z } from "zod";

/** Maximum display-name length after trimming, counted in Unicode code points. */
export const MAX_NAME_LENGTH = 40;

/** Maximum chat message length after trimming, counted in Unicode code points. */
export const MAX_CHAT_LENGTH = 2000;

/** Application-level signaling frame limit. */
export const MAX_MESSAGE_BYTES = 64 * 1024;

/** Hard WebSocket frame limit; frames beyond this close the socket with 1009. */
export const WS_MAX_PAYLOAD_BYTES = 256 * 1024;

export const ERROR_CODES = [
  "room-not-found",
  "room-full",
  "room-locked",
  "invalid-name",
  "not-joined",
  "participant-not-found",
  "waiting-not-found",
  "permission-denied",
  "chat-disabled",
  "chat-blocked",
  "invalid-message",
  "message-too-large",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];
export const errorCodeSchema = z.enum(ERROR_CODES);

/**
 * Application close codes sent after a rejected join, moderation removal, or
 * invalid first frame. (Explicit leave uses 1000; oversized hard-limit frames
 * use 1009.)
 */
export const CLOSE_CODES = {
  INVALID_FIRST_MESSAGE: 4000,
  ROOM_NOT_FOUND: 4001,
  ROOM_FULL: 4002,
  INVALID_NAME: 4003,
  ROOM_LOCKED: 4004,
  WAITING_REJECTED: 4005,
  KICKED: 4006,
  MEETING_ENDED: 4007,
} as const;
export type AppCloseCode = (typeof CLOSE_CODES)[keyof typeof CLOSE_CODES];

export const ROLES = ["host", "co-host", "participant"] as const;
export type Role = (typeof ROLES)[number];
export const roleSchema = z.enum(ROLES);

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

export const selfInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  role: roleSchema,
});
export type SelfInfo = z.infer<typeof selfInfoSchema>;

export const peerInfoSchema = selfInfoSchema.extend({
  mediaState: mediaStateSchema,
  audioLocked: z.boolean(),
  videoLocked: z.boolean(),
  chatBlocked: z.boolean(),
});
export type PeerInfo = z.infer<typeof peerInfoSchema>;

export const roomSettingsSchema = z.object({
  locked: z.boolean(),
  waitingRoomEnabled: z.boolean(),
  chatEnabled: z.boolean(),
});
export type RoomSettings = z.infer<typeof roomSettingsSchema>;

export const waitingInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
});
export type WaitingInfo = z.infer<typeof waitingInfoSchema>;

export const chatMessageSchema = z.object({
  id: z.string(),
  from: z.string(),
  name: z.string(),
  text: z.string(),
  sentAt: z.number(),
});
export type ChatMessage = z.infer<typeof chatMessageSchema>;

export const MODERATION_ACTIONS = [
  "mute",
  "ask-unmute",
  "camera-off",
  "ask-camera-on",
  "chat-blocked",
  "chat-unblocked",
] as const;
export type ModerationAction = (typeof MODERATION_ACTIONS)[number];
export const moderationActionSchema = z.enum(MODERATION_ACTIONS);

export const REMOVED_REASONS = ["kicked", "meeting-ended", "waiting-rejected"] as const;
export type RemovedReason = (typeof REMOVED_REASONS)[number];

// ---------------------------------------------------------------------------
// Client -> server
// ---------------------------------------------------------------------------

const participantTarget = { participantId: z.string().min(1) };

export const clientMessageSchemas = {
  join: z.object({
    type: z.literal("join"),
    roomId: z.string().min(1),
    // Length and trimming rules are enforced as an `invalid-name` rejection by
    // the room registry, not as a generic schema error, so clients get a
    // precise reason.
    name: z.string(),
    hostToken: z.string().min(1).optional(),
  }),
  leave: z.object({ type: z.literal("leave") }),
  offer: z.object({ type: z.literal("offer"), to: z.string().min(1), sdp: z.string() }),
  answer: z.object({ type: z.literal("answer"), to: z.string().min(1), sdp: z.string() }),
  "ice-candidate": z.object({
    type: z.literal("ice-candidate"),
    to: z.string().min(1),
    candidate: iceCandidateSchema,
  }),
  "restart-request": z.object({ type: z.literal("restart-request"), to: z.string().min(1) }),
  "media-state": z.object({
    type: z.literal("media-state"),
    audioEnabled: z.boolean(),
    videoEnabled: z.boolean(),
  }),
  chat: z.object({ type: z.literal("chat"), text: z.string() }),
  "participant-mute": z.object({ type: z.literal("participant-mute"), ...participantTarget }),
  "participant-ask-unmute": z.object({
    type: z.literal("participant-ask-unmute"),
    ...participantTarget,
  }),
  "participant-camera-off": z.object({
    type: z.literal("participant-camera-off"),
    ...participantTarget,
  }),
  "participant-ask-camera-on": z.object({
    type: z.literal("participant-ask-camera-on"),
    ...participantTarget,
  }),
  "mute-all": z.object({ type: z.literal("mute-all") }),
  "set-cohost": z.object({
    type: z.literal("set-cohost"),
    ...participantTarget,
    enabled: z.boolean(),
  }),
  "participant-chat-block": z.object({
    type: z.literal("participant-chat-block"),
    ...participantTarget,
    blocked: z.boolean(),
  }),
  kick: z.object({ type: z.literal("kick"), ...participantTarget }),
  lock: z.object({ type: z.literal("lock"), locked: z.boolean() }),
  "waiting-room": z.object({ type: z.literal("waiting-room"), enabled: z.boolean() }),
  admit: z.object({ type: z.literal("admit"), waitingId: z.string().min(1) }),
  reject: z.object({ type: z.literal("reject"), waitingId: z.string().min(1) }),
  "chat-enabled": z.object({ type: z.literal("chat-enabled"), enabled: z.boolean() }),
  "end-meeting": z.object({ type: z.literal("end-meeting") }),
} as const;

export const clientMessageSchema = z.discriminatedUnion("type", [
  clientMessageSchemas.join,
  clientMessageSchemas.leave,
  clientMessageSchemas.offer,
  clientMessageSchemas.answer,
  clientMessageSchemas["ice-candidate"],
  clientMessageSchemas["restart-request"],
  clientMessageSchemas["media-state"],
  clientMessageSchemas.chat,
  clientMessageSchemas["participant-mute"],
  clientMessageSchemas["participant-ask-unmute"],
  clientMessageSchemas["participant-camera-off"],
  clientMessageSchemas["participant-ask-camera-on"],
  clientMessageSchemas["mute-all"],
  clientMessageSchemas["set-cohost"],
  clientMessageSchemas["participant-chat-block"],
  clientMessageSchemas.kick,
  clientMessageSchemas.lock,
  clientMessageSchemas["waiting-room"],
  clientMessageSchemas.admit,
  clientMessageSchemas.reject,
  clientMessageSchemas["chat-enabled"],
  clientMessageSchemas["end-meeting"],
]);
export type ClientMessage = z.infer<typeof clientMessageSchema>;
export type JoinMessage = z.infer<typeof clientMessageSchemas.join>;

// ---------------------------------------------------------------------------
// Server -> client
// ---------------------------------------------------------------------------

const roomSnapshotShape = {
  self: selfInfoSchema,
  participants: z.array(peerInfoSchema),
  settings: roomSettingsSchema,
  waiting: z.array(waitingInfoSchema),
};

export const serverMessageSchemas = {
  joined: z.object({
    type: z.literal("joined"),
    roomId: z.string(),
    ...roomSnapshotShape,
  }),
  "room-state": z.object({
    type: z.literal("room-state"),
    ...roomSnapshotShape,
  }),
  waiting: z.object({
    type: z.literal("waiting"),
    roomId: z.string(),
    self: waitingInfoSchema,
  }),
  offer: z.object({ type: z.literal("offer"), from: z.string(), sdp: z.string() }),
  answer: z.object({ type: z.literal("answer"), from: z.string(), sdp: z.string() }),
  "ice-candidate": z.object({
    type: z.literal("ice-candidate"),
    from: z.string(),
    candidate: iceCandidateSchema,
  }),
  "restart-request": z.object({
    type: z.literal("restart-request"),
    from: z.string(),
  }),
  chat: z.object({ type: z.literal("chat"), message: chatMessageSchema }),
  moderation: z.object({
    type: z.literal("moderation"),
    action: moderationActionSchema,
    byName: z.string(),
    message: z.string().optional(),
  }),
  removed: z.object({
    type: z.literal("removed"),
    reason: z.enum(REMOVED_REASONS),
    byId: z.string(),
    byName: z.string(),
  }),
  error: z.object({
    type: z.literal("error"),
    code: errorCodeSchema,
    message: z.string(),
  }),
} as const;

export const serverMessageSchema = z.discriminatedUnion("type", [
  serverMessageSchemas.joined,
  serverMessageSchemas["room-state"],
  serverMessageSchemas.waiting,
  serverMessageSchemas.offer,
  serverMessageSchemas.answer,
  serverMessageSchemas["ice-candidate"],
  serverMessageSchemas["restart-request"],
  serverMessageSchemas.chat,
  serverMessageSchemas.moderation,
  serverMessageSchemas.removed,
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
