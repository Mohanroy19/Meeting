/**
 * Client-side mirror of the signaling protocol (design D5).
 * Kept structurally identical to `server/src/protocol.ts`.
 */

export interface MediaState {
  audioEnabled: boolean;
  videoEnabled: boolean;
}

export interface ParticipantInfo {
  id: string;
  name: string;
}

export interface PeerInfo extends ParticipantInfo {
  mediaState: MediaState;
}

export interface IceCandidateData {
  candidate: string;
  sdpMid: string | null;
  sdpMLineIndex: number | null;
  usernameFragment?: string | null;
}

export type ErrorCode =
  | "room-not-found"
  | "room-full"
  | "invalid-name"
  | "not-joined"
  | "no-peer"
  | "invalid-message"
  | "message-too-large";

export type ClientMessage =
  | { type: "join"; roomId: string; name: string }
  | { type: "leave" }
  | { type: "offer"; sdp: string }
  | { type: "answer"; sdp: string }
  | { type: "ice-candidate"; candidate: IceCandidateData }
  | { type: "media-state"; audioEnabled: boolean; videoEnabled: boolean }
  | { type: "restart-request" };

export type ServerMessage =
  | { type: "joined"; roomId: string; self: ParticipantInfo; peer: PeerInfo | null }
  | { type: "peer-joined"; peer: PeerInfo }
  | { type: "peer-left"; peerId: string }
  | { type: "offer"; from: string; sdp: string }
  | { type: "answer"; from: string; sdp: string }
  | { type: "ice-candidate"; from: string; candidate: IceCandidateData }
  | { type: "media-state"; from: string; audioEnabled: boolean; videoEnabled: boolean }
  | { type: "restart-request"; from: string }
  | { type: "error"; code: ErrorCode; message: string };

const ERROR_CODES: ReadonlySet<string> = new Set<ErrorCode>([
  "room-not-found",
  "room-full",
  "invalid-name",
  "not-joined",
  "no-peer",
  "invalid-message",
  "message-too-large",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMediaState(value: unknown): value is MediaState {
  return (
    isRecord(value) &&
    typeof value.audioEnabled === "boolean" &&
    typeof value.videoEnabled === "boolean"
  );
}

function isPeerInfo(value: unknown): value is PeerInfo {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    isMediaState(value.mediaState)
  );
}

function isIceCandidateData(value: unknown): value is IceCandidateData {
  if (!isRecord(value)) return false;
  const { candidate, sdpMid, sdpMLineIndex, usernameFragment } = value;
  if (typeof candidate !== "string") return false;
  if (sdpMid !== null && typeof sdpMid !== "string") return false;
  if (
    sdpMLineIndex !== null &&
    !(typeof sdpMLineIndex === "number" && Number.isInteger(sdpMLineIndex) && sdpMLineIndex >= 0)
  ) {
    return false;
  }
  if (usernameFragment !== undefined && usernameFragment !== null && typeof usernameFragment !== "string") {
    return false;
  }
  return true;
}

/**
 * Validate an already-JSON-parsed frame from the signaling server.
 * Returns null for anything that is not a recognized, well-formed message.
 */
export function parseServerMessage(value: unknown): ServerMessage | null {
  if (!isRecord(value)) return null;

  switch (value.type) {
    case "joined": {
      const { roomId, self, peer } = value;
      if (
        typeof roomId !== "string" ||
        !isRecord(self) ||
        typeof self.id !== "string" ||
        typeof self.name !== "string" ||
        !(peer === null || isPeerInfo(peer))
      ) {
        return null;
      }
      return {
        type: "joined",
        roomId,
        self: { id: self.id, name: self.name },
        peer: peer === null ? null : normalizePeerInfo(peer),
      };
    }
    case "peer-joined": {
      if (!isPeerInfo(value.peer)) return null;
      return { type: "peer-joined", peer: normalizePeerInfo(value.peer) };
    }
    case "peer-left": {
      if (typeof value.peerId !== "string") return null;
      return { type: "peer-left", peerId: value.peerId };
    }
    case "offer":
    case "answer": {
      if (typeof value.from !== "string" || typeof value.sdp !== "string") return null;
      return { type: value.type, from: value.from, sdp: value.sdp };
    }
    case "ice-candidate": {
      if (typeof value.from !== "string" || !isIceCandidateData(value.candidate)) return null;
      return { type: "ice-candidate", from: value.from, candidate: normalizeCandidate(value.candidate) };
    }
    case "media-state": {
      if (
        typeof value.from !== "string" ||
        typeof value.audioEnabled !== "boolean" ||
        typeof value.videoEnabled !== "boolean"
      ) {
        return null;
      }
      return {
        type: "media-state",
        from: value.from,
        audioEnabled: value.audioEnabled,
        videoEnabled: value.videoEnabled,
      };
    }
    case "restart-request": {
      if (typeof value.from !== "string") return null;
      return { type: "restart-request", from: value.from };
    }
    case "error": {
      if (typeof value.code !== "string" || !ERROR_CODES.has(value.code) || typeof value.message !== "string") {
        return null;
      }
      return { type: "error", code: value.code as ErrorCode, message: value.message };
    }
    default:
      return null;
  }
}

function normalizePeerInfo(peer: PeerInfo): PeerInfo {
  return {
    id: peer.id,
    name: peer.name,
    mediaState: { audioEnabled: peer.mediaState.audioEnabled, videoEnabled: peer.mediaState.videoEnabled },
  };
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
