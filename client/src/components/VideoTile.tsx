import { useCallback, useEffect, useRef, useState } from "react";
import type { MediaState, Role } from "../call/protocol";
import { CameraOffIcon, MicOffIcon } from "./icons";

export interface VideoTileProps {
  /** Local or remote stream to render, or null when there is nothing to play. */
  stream: MediaStream | null;
  /** Display name shown in the tile label and camera-off placeholder. */
  name: string;
  /** Signaled media state that drives the video/placeholder and muted indicator. */
  mediaState: MediaState;
  /** Role badge shown next to the name ("Host" / "Co-host"); omitted for participants. */
  role?: Role;
  /** Peer id: gives every tile in a group call a unique test id. */
  peerId?: string;
  /** Short status note such as "Reconnecting…" for a peer whose link is down. */
  statusNote?: string | null;
  /** Local preview: muted, mirrored, and tagged "You". */
  isLocal?: boolean;
  /** Distinguishes local and remote tiles for styling and tests ("local" | "remote"). */
  participant?: "local" | "remote";
}

function initialOf(name: string): string {
  const first = Array.from(name.trim())[0];
  return first === undefined ? "?" : first.toUpperCase();
}

function roleLabel(role: Role | undefined): string | null {
  if (role === "host") return "Host";
  if (role === "co-host") return "Co-host";
  return null;
}

function playVideo(video: HTMLVideoElement): Promise<void> | null {
  try {
    const result = video.play() as Promise<void> | undefined;
    return result !== undefined && typeof result.then === "function" ? result : null;
  } catch {
    return Promise.reject(new Error("play() threw"));
  }
}

/**
 * One participant's tile.
 *
 * - Video is shown only while the signaled media state says the camera is on;
 *   otherwise a camera-off placeholder (initial + "Camera off") is rendered.
 * - The local video is always muted (never echo your own microphone) and
 *   mirrored; both videos are inline for iOS Safari.
 * - Remote playback calls `video.play()` and, when the browser rejects it
 *   (autoplay policy), shows a "Tap to enable audio" button that retries from
 *   the user's click.
 * - The muted badge reflects the *signaled* media state, not media events.
 */
export function VideoTile({
  stream,
  name,
  mediaState,
  role,
  peerId,
  statusNote,
  isLocal = false,
  participant,
}: VideoTileProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [needsTap, setNeedsTap] = useState(false);
  const showVideo = mediaState.videoEnabled && stream !== null;
  const displayName = name.trim() || (isLocal ? "You" : "Guest");
  const scope = participant ?? (isLocal ? "local" : "remote");
  const tileTestId = peerId !== undefined ? `tile-${peerId}` : `tile-${scope}`;
  const videoTestId = peerId !== undefined ? `video-${peerId}` : `${scope}-video`;
  const badge = roleLabel(role);

  useEffect(() => {
    const video = videoRef.current;
    if (!showVideo || video === null) {
      setNeedsTap(false);
      return;
    }
    if (video.srcObject !== stream) {
      video.srcObject = stream;
    }

    let cancelled = false;
    const attempt = playVideo(video);
    if (attempt !== null) {
      attempt.then(
        () => {
          if (!cancelled) setNeedsTap(false);
        },
        () => {
          // Only remote audio needs a user gesture; the local preview is muted.
          if (!cancelled && !isLocal) setNeedsTap(true);
        },
      );
    } else if (!isLocal) {
      // Older browsers without a play() promise: nothing to await.
      setNeedsTap(false);
    }

    return () => {
      cancelled = true;
    };
  }, [showVideo, stream, isLocal]);

  const handleEnableAudio = useCallback(() => {
    const video = videoRef.current;
    if (video === null) return;
    const attempt = playVideo(video);
    if (attempt === null) {
      setNeedsTap(false);
      return;
    }
    attempt.then(
      () => setNeedsTap(false),
      () => setNeedsTap(true),
    );
  }, []);

  return (
    <div
      className={`video-tile${isLocal ? " video-tile--local" : " video-tile--remote"}`}
      data-participant={scope}
      data-testid={tileTestId}
      role="group"
      aria-label={`${displayName}'s tile`}
    >
      <div className="video-tile__media">
        {showVideo ? (
          <video
            ref={videoRef}
            className={`video-tile__video${isLocal ? " video-tile__video--mirror" : ""}`}
            data-testid={videoTestId}
            autoPlay
            playsInline
            muted={isLocal}
            aria-label={isLocal ? "Your camera preview" : `${displayName}'s camera`}
          />
        ) : (
          <div
            className="video-tile__placeholder"
            data-testid="camera-off-placeholder"
            role="img"
            aria-label={`${displayName}'s camera is off`}
          >
            <span className="video-tile__avatar" aria-hidden="true">
              {initialOf(displayName)}
            </span>
            <span className="video-tile__placeholder-text">
              <CameraOffIcon width={16} height={16} />
              Camera off
            </span>
          </div>
        )}

        {showVideo && !isLocal && needsTap && (
          <button type="button" className="video-tile__tap" onClick={handleEnableAudio}>
            Tap to enable audio
          </button>
        )}

        {statusNote && (
          <span className="video-tile__status" data-testid="tile-status">
            {statusNote}
          </span>
        )}

        <div className="video-tile__labels">
          <span className="video-tile__name">{displayName}</span>
          {isLocal && <span className="video-tile__tag">You</span>}
          {badge !== null && <span className="video-tile__tag video-tile__tag--role">{badge}</span>}
          {!mediaState.audioEnabled && (
            <span
              className="video-tile__muted"
              data-testid="muted-indicator"
              role="img"
              aria-label={`${displayName} is muted`}
              title="Muted"
            >
              <MicOffIcon width={15} height={15} />
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
