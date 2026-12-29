import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import {
  acquireLocalMedia,
  hasLiveTrack,
  stopAllTracks,
  type AcquiredMedia,
} from "../call/media";
import {
  loadSavedDisplayName,
  saveDisplayName,
  validateDisplayName,
} from "../lib/displayName";
import { roomShareUrl } from "../lib/roomLink";
import { CopyLinkControl } from "./CopyLinkControl";
import { CameraOffIcon } from "./icons";

export interface LobbyProps {
  roomId: string;
  /** External error (e.g. the server rejected the display name). */
  error?: string | null;
  onClearError?: () => void;
  /** Joining is in progress: disable the form and show a pending label. */
  joining?: boolean;
  /** Called with the validated display name and the acquired stream (ownership transfers). */
  onJoin: (displayName: string, localStream: MediaStream | null) => void;
  /** Test seam: replaces `acquireLocalMedia`. */
  acquireMedia?: () => Promise<AcquiredMedia>;
}

function initialOf(name: string): string {
  const first = Array.from(name.trim())[0];
  return first === undefined ? "?" : first.toUpperCase();
}

function playMuted(video: HTMLVideoElement): void {
  try {
    const result = video.play?.() as Promise<void> | undefined;
    if (result !== undefined && typeof result.catch === "function") {
      result.catch(() => {
        // The preview is muted; if playback still cannot start, the poster
        // placeholder remains and the visitor can still join.
      });
    }
  } catch {
    // Ignore playback failures for the muted preview.
  }
}

/**
 * Pre-join lobby: display-name form, live muted local preview, device
 * notices, invite link with copy control, Join, and Leave.
 *
 * Local media is acquired once on mount and released on unmount (leaving the
 * lobby) unless ownership was handed to the call session by `onJoin`.
 */
export function Lobby({
  roomId,
  error = null,
  onClearError,
  joining = false,
  onJoin,
  acquireMedia,
}: LobbyProps) {
  const [name, setName] = useState(() => loadSavedDisplayName());
  const [nameError, setNameError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [acquiring, setAcquiring] = useState(true);
  const [media, setMedia] = useState<AcquiredMedia | null>(null);

  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const handedOffRef = useRef(false);
  const acquireRef = useRef(acquireMedia ?? acquireLocalMedia);
  const errorId = useId();

  const shareUrl = roomShareUrl(roomId);
  const hasVideo = media !== null && hasLiveTrack(media.stream, "video");

  useEffect(() => {
    let cancelled = false;
    let acquired: MediaStream | null = null;
    setAcquiring(true);

    acquireRef
      .current()
      .then((result) => {
        if (cancelled) {
          // The visitor left while the permission prompt was open.
          stopAllTracks(result.stream);
          return;
        }
        acquired = result.stream;
        streamRef.current = result.stream;
        setMedia(result);
        setAcquiring(false);
      })
      .catch(() => {
        if (cancelled) return;
        streamRef.current = null;
        setMedia({
          stream: null,
          mode: "receive-only",
          notice:
            "Camera and microphone couldn't be accessed. You can still join in receive-only mode, but the other participant won't see or hear you.",
        });
        setAcquiring(false);
      });

    return () => {
      cancelled = true;
      if (!handedOffRef.current) {
        stopAllTracks(acquired);
        if (streamRef.current === acquired) streamRef.current = null;
      }
    };
  }, []);

  // Release the camera/mic when the page is hidden or unloaded before joining.
  useEffect(() => {
    const handleUnload = (): void => {
      if (handedOffRef.current) return;
      stopAllTracks(streamRef.current);
      streamRef.current = null;
    };
    window.addEventListener("pagehide", handleUnload);
    window.addEventListener("beforeunload", handleUnload);
    return () => {
      window.removeEventListener("pagehide", handleUnload);
      window.removeEventListener("beforeunload", handleUnload);
    };
  }, []);

  // Attach the acquired stream to the preview video (always muted).
  useEffect(() => {
    const video = videoRef.current;
    if (video === null) return;
    const stream = media?.stream ?? null;
    if (video.srcObject !== stream) video.srcObject = stream;
    if (stream !== null) playMuted(video);
  }, [media, hasVideo]);

  function handleNameChange(value: string): void {
    setName(value);
    if (nameError !== null) setNameError(null);
    if (submitError !== null) setSubmitError(null);
    if (error !== null) onClearError?.();
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (joining || acquiring || media === null) return;

    const validation = validateDisplayName(name);
    if (!validation.ok) {
      setNameError(validation.message);
      nameInputRef.current?.focus();
      return;
    }

    setNameError(null);
    setSubmitError(null);
    onClearError?.();
    saveDisplayName(validation.name);

    try {
      handedOffRef.current = true;
      onJoin(validation.name, streamRef.current);
    } catch (caught) {
      handedOffRef.current = false;
      setSubmitError(
        caught instanceof Error && caught.message.length > 0
          ? caught.message
          : "Could not join the meeting. Please try again.",
      );
    }
  }

  const joinDisabled = joining || acquiring || media === null;

  return (
    <section className="lobby" aria-labelledby="lobby-title">
      <div className="lobby__header">
        <p className="eyebrow">You&rsquo;re invited</p>
        <h1 id="lobby-title">Ready to join?</h1>
        <p className="lobby__lede">
          Room <code className="room-code">{roomId}</code> is open. Check your camera, pick a
          name, and join.
        </p>
      </div>

      <div className="lobby__grid">
        <div className="lobby__preview-card">
          <div className="lobby__preview" data-testid="lobby-preview">
            {acquiring ? (
              <div className="lobby__preview-placeholder" aria-busy="true">
                <span className="spinner spinner--small" aria-hidden="true" />
                <p>Requesting camera and microphone…</p>
              </div>
            ) : hasVideo ? (
              <video
                ref={videoRef}
                className="lobby__video"
                data-testid="lobby-preview-video"
                muted
                autoPlay
                playsInline
                aria-label="Camera preview"
              />
            ) : (
              <div className="lobby__preview-placeholder" data-testid="lobby-preview-placeholder">
                <span className="lobby__avatar" aria-hidden="true">
                  {initialOf(name)}
                </span>
                <p className="lobby__placeholder-label">
                  <CameraOffIcon width={18} height={18} />
                  Camera off
                </p>
                {media?.stream === null && (
                  <p className="lobby__placeholder-hint">Joining without camera and microphone</p>
                )}
              </div>
            )}
          </div>

          {media?.notice !== null && media?.notice !== undefined && (
            <p className="notice" role="status">
              {media.notice}
            </p>
          )}
        </div>

        <div className="lobby__side">
          <form className="lobby__form" onSubmit={handleSubmit} noValidate>
            <label className="field-label" htmlFor="lobby-display-name">
              Display name
            </label>
            <input
              ref={nameInputRef}
              id="lobby-display-name"
              name="displayName"
              className="input"
              type="text"
              autoComplete="name"
              placeholder="e.g. Ada Lovelace"
              value={name}
              onChange={(event) => handleNameChange(event.target.value)}
              aria-invalid={nameError !== null ? true : undefined}
              aria-describedby={nameError !== null ? errorId : undefined}
            />

            {nameError !== null && (
              <p id={errorId} className="field-error" role="alert">
                {nameError}
              </p>
            )}
            {nameError === null && (submitError ?? error) !== null && (
              <p className="banner banner--error" role="alert">
                {submitError ?? error}
              </p>
            )}

            <button
              type="submit"
              className="btn btn--primary btn--large lobby__join"
              disabled={joinDisabled}
              aria-busy={joining || acquiring || undefined}
            >
              {joining ? "Joining…" : "Join meeting"}
            </button>
          </form>

          <div className="lobby__share">
            <CopyLinkControl url={shareUrl} label="Invite link" />
          </div>
        </div>
      </div>

      <div className="lobby__footer">
        <Link to="/" className="btn btn--secondary">
          Leave
        </Link>
        <p className="lobby__footnote">
          Leaving returns you to the home page without joining.
        </p>
      </div>
    </section>
  );
}
