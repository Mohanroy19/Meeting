import type { CallStatus } from "../call/callState";
import type { ModerationPrompt as ModerationPromptData } from "../call/callSession";
import type {
  ChatMessage,
  MediaState,
  PeerInfo,
  RoomSettings,
  SelfInfo,
  WaitingInfo,
} from "../call/protocol";
import type { MeetingActions } from "./actions";
import { ControlBar } from "./ControlBar";
import { MeetingPanels } from "./MeetingPanels";
import { ModerationPrompt } from "./ModerationPrompt";
import { StatusNotice } from "./StatusNotice";
import { StatusPill } from "./StatusPill";
import { VideoTile } from "./VideoTile";

export interface CallViewProps {
  self: SelfInfo;
  selfMediaState: MediaState;
  selfAudioLocked: boolean;
  selfVideoLocked: boolean;
  selfChatBlocked: boolean;
  /** Aggregate mesh connection status. */
  status: CallStatus;
  localStream: MediaStream | null;
  /** Admitted remote participants in admission order. */
  peers: PeerInfo[];
  peerStreams: Record<string, MediaStream>;
  peerStatuses: Record<string, CallStatus>;
  settings: RoomSettings;
  waiting: WaitingInfo[];
  chatMessages: ChatMessage[];
  notice: string | null;
  prompt: ModerationPromptData | null;
  hasAudio: boolean;
  hasVideo: boolean;
  actions: MeetingActions;
}

function peerStatusNote(status: CallStatus | undefined): string | null {
  if (status === "interrupted" || status === "lost") return "Reconnecting…";
  if (status === "connecting") return "Connecting…";
  return null;
}

/**
 * Group call view: header with aggregate status, responsive grid of remote
 * tiles plus the local preview, moderation prompt/notice, control bar, and
 * the participant list / settings / waiting list / chat side panels. The
 * connection-lost overlay appears only when every remote link is lost.
 */
export function CallView({
  self,
  selfMediaState,
  selfAudioLocked,
  selfVideoLocked,
  selfChatBlocked,
  status,
  localStream,
  peers,
  peerStreams,
  peerStatuses,
  settings,
  waiting,
  chatMessages,
  notice,
  prompt,
  hasAudio,
  hasVideo,
  actions,
}: CallViewProps) {
  const selfDisplayName = self.name.trim() || "You";
  const peerNames = peers.map((peer) => peer.name.trim() || "Guest");
  const title =
    peerNames.length === 1
      ? `You're with ${peerNames[0]}`
      : peerNames.length > 1
        ? `You're with ${peerNames.join(", ")}`
        : "You're in the meeting";
  const lost = status === "lost" && peers.length > 0;
  const gridCount = peers.length + 1;

  return (
    <section className="call-view" aria-labelledby="call-title">
      <header className="call-view__header">
        <div>
          <p className="eyebrow">Live meeting</p>
          <h1 id="call-title" className="call-view__title">
            {title}
          </h1>
        </div>
        <StatusPill status={status} />
      </header>

      <div className="call-view__layout">
        <div className="call-view__main">
          <StatusNotice notice={notice} onDismiss={actions.onDismissNotice} />

          {prompt !== null && (
            <ModerationPrompt
              prompt={prompt}
              onAccept={actions.onAcceptPrompt}
              onDismiss={actions.onDismissPrompt}
            />
          )}

          <div className="call-view__stage">
            <div className="call-view__grid" data-count={gridCount}>
              {peers.map((peer) => (
                <VideoTile
                  key={peer.id}
                  stream={peerStreams[peer.id] ?? null}
                  name={peer.name}
                  mediaState={peer.mediaState}
                  role={peer.role}
                  peerId={peer.id}
                  statusNote={peerStatusNote(peerStatuses[peer.id])}
                  participant="remote"
                />
              ))}
              <VideoTile
                stream={localStream}
                name={selfDisplayName}
                mediaState={selfMediaState}
                role={self.role}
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
                    The connection to everyone in this meeting dropped. Retry to reconnect, or
                    leave the call.
                  </p>
                  <div className="call-overlay__actions">
                    <button type="button" className="btn btn--primary" onClick={actions.onRetry}>
                      Retry
                    </button>
                    <button type="button" className="btn btn--danger" onClick={actions.onLeave}>
                      Leave
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          {!lost && (
            <ControlBar
              mediaState={selfMediaState}
              hasAudio={hasAudio}
              hasVideo={hasVideo}
              audioLocked={selfAudioLocked}
              videoLocked={selfVideoLocked}
              onToggleAudio={actions.onToggleAudio}
              onToggleVideo={actions.onToggleVideo}
              onLeave={actions.onLeave}
            />
          )}
        </div>

        <MeetingPanels
          self={self}
          selfMediaState={selfMediaState}
          selfAudioLocked={selfAudioLocked}
          selfVideoLocked={selfVideoLocked}
          selfChatBlocked={selfChatBlocked}
          peers={peers}
          settings={settings}
          waiting={waiting}
          chatMessages={chatMessages}
          actions={actions}
        />
      </div>
    </section>
  );
}
