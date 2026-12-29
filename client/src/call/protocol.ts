/**
 * Client-side mirror of the signaling protocol (design D5).
 * Kept structurally identical to `server/src/protocol.ts`.
 *
 * Server frames are validated structurally by `parseServerMessage`; unknown
 * keys are dropped and only known, well-typed fields are returned.
 */

/** Maximum display-name length after trimming, counted in Unicode code points. */
export const MAX_NAME_LENGTH = 40;

/** Maximum chat message length after trimming, counted in Unicode code points. */
export const MAX_CHAT_LENGTH = 2000;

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

export const MODERATION_ACTIONS = [
  "mute",
  "ask-unmute",
  "camera-off",
  "ask-camera-on",
  "chat-blocked",
  "chat-unblocked",
] as const;
export type ModerationAction = (typeof MODERATION_ACTIONS)[number];

export const REMOVED_REASONS = ["kicked", "meeting-ended", "waiting-rejected"] as const;
export type RemovedReason = (typeof REMOVED_REASONS)[number];

export interface MediaState {
  audioEnabled: boolean;
  videoEnabled: boolean;
}

export interface IceCandidateData {
  candidate: string;
  sdpMid: string | null;
  sdpMLineIndex: number | null;
  usernameFragment?: string | null;
}

export interface SelfInfo {
  id: string;
  name: string;
  role: Role;
}

export interface PeerInfo extends SelfInfo {
  mediaState: MediaState;
  audioLocked: boolean;
  videoLocked: boolean;
  chatBlocked: boolean;
}

export interface RoomSettings {
  locked: boolean;
  waitingRoomEnabled: boolean;
  chatEnabled: boolean;
}

export interface WaitingInfo {
  id: string;
  name: string;
}

export interface ChatMessage {
  id: string;
  from: string;
  name: string;
  text: string;
  sentAt: number;
}

// ---------------------------------------------------------------------------
// Client -> server
// ---------------------------------------------------------------------------

export type ClientMessage =
  | { type: "join"; roomId: string; name: string; hostToken?: string }
  | { type: "leave" }
  | { type: "offer"; to: string; sdp: string }
  | { type: "answer"; to: string; sdp: string }
  | { type: "ice-candidate"; to: string; candidate: IceCandidateData }
  | { type: "restart-request"; to: string }
  | { type: "media-state"; audioEnabled: boolean; videoEnabled: boolean }
  | { type: "chat"; text: string }
  | { type: "participant-mute"; participantId: string }
  | { type: "participant-ask-unmute"; participantId: string }
  | { type: "participant-camera-off"; participantId: string }
  | { type: "participant-ask-camera-on"; participantId: string }
  | { type: "mute-all" }
  | { type: "set-cohost"; participantId: string; enabled: boolean }
  | { type: "participant-chat-block"; participantId: string; blocked: boolean }
  | { type: "kick"; participantId: string }
  | { type: "lock"; locked: boolean }
  | { type: "waiting-room"; enabled: boolean }
  | { type: "admit"; waitingId: string }
  | { type: "reject"; waitingId: string }
  | { type: "chat-enabled"; enabled: boolean }
  | { type: "end-meeting" };

// ---------------------------------------------------------------------------
// Server -> client
// ---------------------------------------------------------------------------

export interface RoomSnapshot {
  self: SelfInfo;
  participants: PeerInfo[];
  settings: RoomSettings;
  waiting: WaitingInfo[];
}

export type ServerMessage =
  | ({ type: "joined"; roomId: string } & RoomSnapshot)
  | ({ type: "room-state" } & RoomSnapshot)
  | { type: "waiting"; roomId: string; self: WaitingInfo }
  | { type: "offer"; from: string; sdp: string }
  | { type: "answer"; from: string; sdp: string }
  | { type: "ice-candidate"; from: string; candidate: IceCandidateData }
  | { type: "restart-request"; from: string }
  | { type: "chat"; message: ChatMessage }
  | { type: "moderation"; action: ModerationAction; byName: string; message?: string }
  | { type: "removed"; reason: RemovedReason; byId: string; byName: string }
  | { type: "error"; code: ErrorCode; message: string };

const ERROR_CODE_SET: ReadonlySet<string> = new Set<string>(ERROR_CODES);
const ROLE_SET: ReadonlySet<string> = new Set<string>(ROLES);
const MODERATION_ACTION_SET: ReadonlySet<string> = new Set<string>(MODERATION_ACTIONS);
const REMOVED_REASON_SET: ReadonlySet<string> = new Set<string>(REMOVED_REASONS);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isBoolean(value: unknown): value is boolean {
  return typeof value === "boolean";
}

function isRole(value: unknown): value is Role {
  return typeof value === "string" && ROLE_SET.has(value);
}

function isMediaState(value: unknown): value is MediaState {
  return (
    isRecord(value) && isBoolean(value.audioEnabled) && isBoolean(value.videoEnabled)
  );
}

function isSelfInfoRecord(value: unknown): value is Record<string, unknown> & SelfInfo {
  return (
    isRecord(value) &&
    isString(value.id) &&
    isString(value.name) &&
    isRole(value.role)
  );
}

function isSelfInfo(value: unknown): value is SelfInfo {
  return isSelfInfoRecord(value);
}

function isPeerInfo(value: unknown): value is PeerInfo {
  return (
    isSelfInfoRecord(value) &&
    isMediaState(value.mediaState) &&
    isBoolean(value.audioLocked) &&
    isBoolean(value.videoLocked) &&
    isBoolean(value.chatBlocked)
  );
}

function isWaitingInfo(value: unknown): value is WaitingInfo {
  return isRecord(value) && isString(value.id) && isString(value.name);
}

function isRoomSettings(value: unknown): value is RoomSettings {
  return (
    isRecord(value) &&
    isBoolean(value.locked) &&
    isBoolean(value.waitingRoomEnabled) &&
    isBoolean(value.chatEnabled)
  );
}

function isIceCandidateData(value: unknown): value is IceCandidateData {
  if (!isRecord(value)) return false;
  const { candidate, sdpMid, sdpMLineIndex, usernameFragment } = value;
  if (!isString(candidate)) return false;
  if (sdpMid !== null && !isString(sdpMid)) return false;
  if (
    sdpMLineIndex !== null &&
    !(typeof sdpMLineIndex === "number" && Number.isInteger(sdpMLineIndex) && sdpMLineIndex >= 0)
  ) {
    return false;
  }
  if (usernameFragment !== undefined && usernameFragment !== null && !isString(usernameFragment)) {
    return false;
  }
  return true;
}

function isChatMessage(value: unknown): value is ChatMessage {
  return (
    isRecord(value) &&
    isString(value.id) &&
    isString(value.from) &&
    isString(value.name) &&
    isString(value.text) &&
    typeof value.sentAt === "number" &&
    Number.isFinite(value.sentAt)
  );
}

function normalizeSelfInfo(self: SelfInfo): SelfInfo {
  return { id: self.id, name: self.name, role: self.role };
}

function normalizePeerInfo(peer: PeerInfo): PeerInfo {
  return {
    id: peer.id,
    name: peer.name,
    role: peer.role,
    mediaState: {
      audioEnabled: peer.mediaState.audioEnabled,
      videoEnabled: peer.mediaState.videoEnabled,
    },
    audioLocked: peer.audioLocked,
    videoLocked: peer.videoLocked,
    chatBlocked: peer.chatBlocked,
  };
}

function normalizeSettings(settings: RoomSettings): RoomSettings {
  return {
    locked: settings.locked,
    waitingRoomEnabled: settings.waitingRoomEnabled,
    chatEnabled: settings.chatEnabled,
  };
}

function normalizeWaiting(waiting: WaitingInfo[]): WaitingInfo[] {
  return waiting.map((entry) => ({ id: entry.id, name: entry.name }));
}

function normalizeCandidate(candidate: IceCandidateData): IceCandidateData {
  const normalized: IceCandidateData = {
    candidate: candidate.candidate,
    sdpMid: candidate.sdpMid,
    sdpMLineIndex: candidate.sdpMLineIndex,
  };
  if (candidate.usernameFragment !== undefined) {
    normalized.usernameFragment = candidate.usernameFragment;
  }
  return normalized;
}

function normalizeChatMessage(message: ChatMessage): ChatMessage {
  return {
    id: message.id,
    from: message.from,
    name: message.name,
    text: message.text,
    sentAt: message.sentAt,
  };
}

function parseRoomSnapshot(
  value: Record<string, unknown>,
): RoomSnapshot | null {
  const { self, participants, settings, waiting } = value;
  if (
    !isSelfInfo(self) ||
    !Array.isArray(participants) ||
    !participants.every(isPeerInfo) ||
    !isRoomSettings(settings) ||
    !Array.isArray(waiting) ||
    !waiting.every(isWaitingInfo)
  ) {
    return null;
  }
  return {
    self: normalizeSelfInfo(self),
    participants: participants.map(normalizePeerInfo),
    settings: normalizeSettings(settings),
    waiting: normalizeWaiting(waiting),
  };
}

/**
 * Validate an already-JSON-parsed frame from the signaling server.
 * Returns null for anything that is not a recognized, well-formed message.
 */
export function parseServerMessage(value: unknown): ServerMessage | null {
  if (!isRecord(value)) return null;

  switch (value.type) {
    case "joined": {
      if (!isString(value.roomId)) return null;
      const snapshot = parseRoomSnapshot(value);
      if (snapshot === null) return null;
      return { type: "joined", roomId: value.roomId, ...snapshot };
    }
    case "room-state": {
      const snapshot = parseRoomSnapshot(value);
      if (snapshot === null) return null;
      return { type: "room-state", ...snapshot };
    }
    case "waiting": {
      if (!isString(value.roomId) || !isWaitingInfo(value.self)) return null;
      return {
        type: "waiting",
        roomId: value.roomId,
        self: { id: value.self.id, name: value.self.name },
      };
    }
    case "offer":
    case "answer": {
      if (!isString(value.from) || !isString(value.sdp)) return null;
      return { type: value.type, from: value.from, sdp: value.sdp };
    }
    case "ice-candidate": {
      if (!isString(value.from) || !isIceCandidateData(value.candidate)) return null;
      return {
        type: "ice-candidate",
        from: value.from,
        candidate: normalizeCandidate(value.candidate),
      };
    }
    case "restart-request": {
      if (!isString(value.from)) return null;
      return { type: "restart-request", from: value.from };
    }
    case "chat": {
      if (!isChatMessage(value.message)) return null;
      return { type: "chat", message: normalizeChatMessage(value.message) };
    }
    case "moderation": {
      if (
        !isString(value.action) ||
        !MODERATION_ACTION_SET.has(value.action) ||
        !isString(value.byName)
      ) {
        return null;
      }
      if (value.message !== undefined && !isString(value.message)) return null;
      const message: Extract<ServerMessage, { type: "moderation" }> = {
        type: "moderation",
        action: value.action as ModerationAction,
        byName: value.byName,
      };
      if (isString(value.message)) message.message = value.message;
      return message;
    }
    case "removed": {
      if (
        !isString(value.reason) ||
        !REMOVED_REASON_SET.has(value.reason) ||
        !isString(value.byId) ||
        !isString(value.byName)
      ) {
        return null;
      }
      return {
        type: "removed",
        reason: value.reason as RemovedReason,
        byId: value.byId,
        byName: value.byName,
      };
    }
    case "error": {
      if (
        !isString(value.code) ||
        !ERROR_CODE_SET.has(value.code) ||
        !isString(value.message)
      ) {
        return null;
      }
      return { type: "error", code: value.code as ErrorCode, message: value.message };
    }
    default:
      return null;
  }
}
