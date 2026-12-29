import type { MediaState } from "../call/protocol";
import { VideoTile } from "./VideoTile";

export interface WaitingApprovalProps {
  /** The waiting visitor's display name. */
  selfName: string;
  localStream: MediaStream | null;
  mediaState: MediaState;
  onLeave(): void;
}

/**
 * Waiting-room screen for a visitor who is not admitted yet. They see only
 * their own (muted) preview and a Leave action: no peer media, participant
 * list, settings, or chat is exposed before a moderator admits them.
 */
export function WaitingApproval({ selfName, localStream, mediaState, onLeave }: WaitingApprovalProps) {
  const displayName = selfName.trim() || "Guest";
  return (
    <section
      className="waiting-approval"
      aria-labelledby="waiting-approval-title"
      data-testid="waiting-approval"
    >
      <div className="waiting-approval__preview">
        <VideoTile
          stream={localStream}
          name={displayName}
          mediaState={mediaState}
          isLocal
          participant="local"
        />
      </div>
      <div className="waiting-approval__panel">
        <p className="eyebrow">Waiting room</p>
        <h1 id="waiting-approval-title">Waiting for the host to let you in</h1>
        <p className="muted">
          <span className="waiting-approval__name">{displayName}</span>, your request to join has
          been sent. Keep this page open — you&rsquo;ll be connected as soon as a host or co-host
          admits you.
        </p>
        <div className="waiting-approval__actions">
          <button type="button" className="btn btn--danger" onClick={onLeave}>
            Leave
          </button>
        </div>
      </div>
    </section>
  );
}
