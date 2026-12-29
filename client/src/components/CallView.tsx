import type { CallStatus } from "../call/callState";
import type { MediaState } from "../call/protocol";
import { ControlBar } from "./ControlBar";
import { StatusPill } from "./StatusPill";
import { VideoTile } from "./VideoTile";

export interface CallViewProps {
  selfName: string;
  peerName: string;
  status: CallStatus;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  localMediaState: MediaState;
  peerMediaState: MediaState;
  hasAudio: boolean;
  hasVideo: boolean;
  onToggleAudio: () => void;
  onToggleVideo: () => void;
  onRetry: () => void;
  onLeave: () => void;
}

/** Two-participant call: status pill, two video tiles, controls, and lost overlay. */
export function CallView({
  selfName,
  peerName,
  status,
  localStream,
  remoteStream,
  localMediaState,
  peerMediaState,
  hasAudio,
  hasVideo,
  onToggleAudio,
  onToggleVideo,
  onRetry,
  onLeave,
}: CallViewProps) {
  const peerDisplayName = peerName.trim() || "Guest";
  const selfDisplayName = selfName.trim() || "You";
  const lost = status === "lost";

  return (
    <section className="call-view" aria-labelledby="call-title">
      <header className="call-view__header">
        <div>
          <p className="eyebrow">Live meeting</p>
          <h1 id="call-title" className="call-view__title">
            You&rsquo;re with {peerDisplayName}
          </h1>
        </div>
        <StatusPill status={status} />
      </header>

      <div className="call-view__stage">
        <div className="call-view__grid">
          <VideoTile
            stream={remoteStream}
            name={peerDisplayName}
            mediaState={peerMediaState}
            participant="remote"
          />
          <VideoTile
            stream={localStream}
            name={selfDisplayName}
            mediaState={localMediaState}
            isLocal
            participant="local"
          />
        </div>

        {lost && (
          <div className="call-overlay" role="alert" aria-labelledby="lost-title">
            <div className="call-overlay__card">
              <p className="eyebrow">Connection problem</p>
              <h2 id="lost-title">Connection lost</h2>
              <p className="call-overlay__text">
                The connection to {peerDisplayName} dropped. Retry to reconnect, or leave the
                call.
              </p>
              <div className="call-overlay__actions">
                <button type="button" className="btn btn--primary" onClick={onRetry}>
                  Retry
                </button>
                <button type="button" className="btn btn--danger" onClick={onLeave}>
                  Leave
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {!lost && (
        <ControlBar
          mediaState={localMediaState}
          hasAudio={hasAudio}
          hasVideo={hasVideo}
          onToggleAudio={onToggleAudio}
          onToggleVideo={onToggleVideo}
          onLeave={onLeave}
        />
      )}
    </section>
  );
}
