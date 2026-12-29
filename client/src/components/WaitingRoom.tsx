import type { MediaState } from "../call/protocol";
import { ControlBar } from "./ControlBar";
import { CopyLinkControl } from "./CopyLinkControl";
import { VideoTile } from "./VideoTile";

export interface WaitingRoomProps {
  /** Shareable meeting URL. */
  roomUrl: string;
  /** The admitted participant's display name. */
  selfName: string;
  localStream: MediaStream | null;
  mediaState: MediaState;
  hasAudio: boolean;
  hasVideo: boolean;
  /** Transient room notice, e.g. "<name> left the meeting". */
  notice: string | null;
  onDismissNotice: () => void;
  onToggleAudio: () => void;
  onToggleVideo: () => void;
  onLeave: () => void;
}

/** Alone-in-the-room view: share link + copy control, local preview, and controls. */
export function WaitingRoom({
  roomUrl,
  selfName,
  localStream,
  mediaState,
  hasAudio,
  hasVideo,
  notice,
  onDismissNotice,
  onToggleAudio,
  onToggleVideo,
  onLeave,
}: WaitingRoomProps) {
  return (
    <section className="waiting-room" aria-labelledby="waiting-title">
      <div className="waiting-room__layout">
        <div className="waiting-room__preview">
          <VideoTile
            stream={localStream}
            name={selfName}
            mediaState={mediaState}
            isLocal
            participant="local"
          />
        </div>

        <div className="waiting-room__panel">
          <p className="eyebrow">You&rsquo;re in the room</p>
          <h1 id="waiting-title">Waiting for someone to join</h1>
          <p className="muted waiting-room__text">
            Share this link with the person you want to meet. They&rsquo;ll join you here
            automatically.
          </p>

          <CopyLinkControl url={roomUrl} label="Invite link" />

          {notice !== null && (
            <div className="notice" role="status">
              <span>{notice}</span>
              <button
                type="button"
                className="notice__dismiss"
                onClick={onDismissNotice}
                aria-label="Dismiss notification"
              >
                Dismiss
              </button>
            </div>
          )}
        </div>
      </div>

      <ControlBar
        mediaState={mediaState}
        hasAudio={hasAudio}
        hasVideo={hasVideo}
        onToggleAudio={onToggleAudio}
        onToggleVideo={onToggleVideo}
        onLeave={onLeave}
      />
    </section>
  );
}
