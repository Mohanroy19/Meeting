import type { MediaState } from "./protocol";

export type MediaMode = "audio-video" | "audio-only" | "receive-only";

export type MediaKind = "audio" | "video";

export interface AcquiredMedia {
  /** Local stream, or null when capture is unavailable (receive-only). */
  stream: MediaStream | null;
  mode: MediaMode;
  /** Human-readable explanation when capture is missing or reduced, else null. */
  notice: string | null;
}

export interface MediaEnvironment {
  isSecureContext: boolean;
  mediaDevices: Pick<MediaDevices, "getUserMedia"> | undefined;
}

export const INSECURE_CONTEXT_NOTICE =
  "Camera and microphone need a secure connection (HTTPS). You can still join in receive-only mode, but the other participant won't see or hear you.";

export const RECEIVE_ONLY_TAIL =
  "You can still join in receive-only mode, but the other participant won't see or hear you.";

export const AUDIO_ONLY_TAIL = "You can still join with audio only.";

function defaultEnvironment(): MediaEnvironment {
  const isSecureContext = typeof window !== "undefined" && window.isSecureContext === true;
  const mediaDevices =
    typeof navigator !== "undefined" && navigator.mediaDevices
      ? navigator.mediaDevices
      : undefined;
  return { isSecureContext, mediaDevices };
}

function errorName(error: unknown): string {
  if (error !== null && typeof error === "object" && "name" in error) {
    const name = (error as { name: unknown }).name;
    if (typeof name === "string") return name;
  }
  return "";
}

function cameraFailureReason(error: unknown): string {
  switch (errorName(error)) {
    case "NotAllowedError":
    case "PermissionDeniedError":
      return "Camera access was blocked or denied.";
    case "NotFoundError":
    case "DevicesNotFoundError":
      return "No camera was found on this device.";
    case "NotReadableError":
    case "TrackStartError":
      return "The camera couldn't be started — it may be in use by another app.";
    case "SecurityError":
      return "Camera access was blocked by the browser.";
    case "OverconstrainedError":
      return "No suitable camera was found on this device.";
    default:
      return "The camera couldn't be accessed.";
  }
}

function microphoneFailureReason(error: unknown): string {
  switch (errorName(error)) {
    case "NotAllowedError":
    case "PermissionDeniedError":
      return "Microphone access was blocked or denied.";
    case "NotFoundError":
    case "DevicesNotFoundError":
      return "No microphone was found on this device.";
    case "NotReadableError":
    case "TrackStartError":
      return "The microphone couldn't be started — it may be in use by another app.";
    case "SecurityError":
      return "Microphone access was blocked by the browser.";
    case "OverconstrainedError":
      return "No suitable microphone was found on this device.";
    default:
      return "The microphone couldn't be accessed.";
  }
}

function audioOnlyNotice(cameraError: unknown): string {
  return `${cameraFailureReason(cameraError)} ${AUDIO_ONLY_TAIL}`;
}

function receiveOnlyNotice(cameraError: unknown, microphoneError: unknown): string {
  const cameraName = errorName(cameraError);
  const microphoneName = errorName(microphoneError);
  const sameKind = cameraName === microphoneName && cameraName !== "";

  let reason: string;
  if (sameKind && (cameraName === "NotAllowedError" || cameraName === "PermissionDeniedError")) {
    reason = "Camera and microphone access were blocked or denied.";
  } else if (sameKind && (cameraName === "NotFoundError" || cameraName === "DevicesNotFoundError")) {
    reason = "No camera or microphone was found on this device.";
  } else if (sameKind && (cameraName === "NotReadableError" || cameraName === "TrackStartError")) {
    reason = "The camera and microphone couldn't be started — they may be in use by another app.";
  } else {
    reason = `${cameraFailureReason(cameraError)} ${microphoneFailureReason(microphoneError)}`;
  }
  return `${reason} ${RECEIVE_ONLY_TAIL}`;
}

/**
 * Request camera and microphone with graceful fallback:
 *   1. `{ audio: true, video: true }` → audio + video
 *   2. `{ audio: true }` on failure → audio only (with a camera notice)
 *   3. receive-only (with a combined notice) when both requests fail or capture
 *      is impossible because the page is not a secure context / has no media API.
 *
 * Never throws: the caller can always join the call.
 */
export async function acquireLocalMedia(
  environment: MediaEnvironment = defaultEnvironment(),
): Promise<AcquiredMedia> {
  const { isSecureContext, mediaDevices } = environment;
  if (!isSecureContext || mediaDevices === undefined || typeof mediaDevices.getUserMedia !== "function") {
    return { stream: null, mode: "receive-only", notice: INSECURE_CONTEXT_NOTICE };
  }

  let cameraError: unknown;
  try {
    const stream = await mediaDevices.getUserMedia({ audio: true, video: true });
    return { stream, mode: "audio-video", notice: null };
  } catch (error) {
    cameraError = error;
  }

  let microphoneError: unknown;
  try {
    const stream = await mediaDevices.getUserMedia({ audio: true });
    return { stream, mode: "audio-only", notice: audioOnlyNotice(cameraError) };
  } catch (error) {
    microphoneError = error;
  }

  return {
    stream: null,
    mode: "receive-only",
    notice: receiveOnlyNotice(cameraError, microphoneError),
  };
}

export interface AcquiredTrack {
  /** The live acquired track, or null when acquisition failed. */
  track: MediaStreamTrack | null;
  /** Human-readable explanation when acquisition failed, else null. */
  notice: string | null;
}

/**
 * Acquire a single audio or video track on demand (e.g. clicking
 * "Start video" in a call that joined audio-only because the camera was
 * busy in the lobby). Never throws: failures come back as a null track
 * plus a notice suitable for display.
 */
export async function acquireTrack(
  kind: MediaKind,
  environment: MediaEnvironment = defaultEnvironment(),
): Promise<AcquiredTrack> {
  const { isSecureContext, mediaDevices } = environment;
  if (!isSecureContext || mediaDevices === undefined || typeof mediaDevices.getUserMedia !== "function") {
    return { track: null, notice: INSECURE_CONTEXT_NOTICE };
  }
  try {
    const stream = await mediaDevices.getUserMedia(kind === "video" ? { video: true } : { audio: true });
    const track = getTrack(stream, kind);
    if (track === null || track.readyState === "ended") {
      return {
        track: null,
        notice:
          kind === "video"
            ? "The camera couldn't be started — it may be in use by another app."
            : "The microphone couldn't be started — it may be in use by another app.",
      };
    }
    return { track, notice: null };
  } catch (error) {
    return {
      track: null,
      notice: kind === "video" ? cameraFailureReason(error) : microphoneFailureReason(error),
    };
  }
}

/** First track of the requested kind, or null. */
export function getTrack(stream: MediaStream | null, kind: MediaKind): MediaStreamTrack | null {
  if (stream === null) return null;
  const tracks = kind === "audio" ? stream.getAudioTracks() : stream.getVideoTracks();
  return tracks[0] ?? null;
}

/** True when a live (not ended) track of the requested kind exists. */
export function hasLiveTrack(stream: MediaStream | null, kind: MediaKind): boolean {
  const track = getTrack(stream, kind);
  return track !== null && track.readyState !== "ended";
}

/** Flip a track's `enabled` flag. Returns false when there is no track to toggle. */
export function setTrackEnabled(
  stream: MediaStream | null,
  kind: MediaKind,
  enabled: boolean,
): boolean {
  const track = getTrack(stream, kind);
  if (track === null) return false;
  track.enabled = enabled;
  return true;
}

/** Signaled media state derived from the local stream's live, enabled tracks. */
export function deriveMediaState(stream: MediaStream | null): MediaState {
  return {
    audioEnabled: hasLiveTrack(stream, "audio") && getTrack(stream, "audio")?.enabled === true,
    videoEnabled: hasLiveTrack(stream, "video") && getTrack(stream, "video")?.enabled === true,
  };
}

/** Stop and release every track in the stream. Idempotent; never throws. */
export function stopAllTracks(stream: MediaStream | null): void {
  if (stream === null) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore tracks that are already stopped or invalid.
    }
  }
}
