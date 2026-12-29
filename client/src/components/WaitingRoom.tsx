import type { ModerationPrompt as ModerationPromptData } from "../call/callSession";
import type { ChatMessage, MediaState, PeerInfo, RoomSettings, SelfInfo, WaitingInfo } from "../call/protocol";
import type { MeetingActions } from "./actions";
import { ControlBar } from "./ControlBar";
import { CopyLinkControl } from "./CopyLinkControl";
import { MeetingPanels } from "./MeetingPanels";
import { ModerationPrompt } from "./ModerationPrompt";
import { StatusNotice } from "./StatusNotice";
import { VideoTile } from "./VideoTile";

export interface WaitingRoomProps {
  /** Shareable meeting URL. */
  roomUrl: string;
  /** The admitted participant (self) with role. */
  self: SelfInfo;
  selfMediaState: MediaState;
  selfAudioLocked: boolean;
  selfVideoLocked: boolean;
  selfChatBlocked: boolean;
  localStream: MediaStream | null;
  hasAudio: boolean;
  hasVideo: boolean;
  /** Admitted remote peers: always empty in the solo waiting room. */
  peers: PeerInfo[];
  settings: RoomSettings;
  waiting: WaitingInfo[];
  chatMessages: ChatMessage[];
  /** Transient room notice, e.g. "<name> left the meeting". */
  notice: string | null;
  prompt: ModerationPromptData | null;
  actions: MeetingActions;
}

/**
 * Solo admitted view (no remote peers yet): share link + copy control, local
 * preview, controls, and the same participant/settings/waiting/chat panels as
 * the group call (settings and waiting list only for moderators).
 */
export function WaitingRoom({
  roomUrl,
  self,
  selfMediaState,
  selfAudioLocked,
  selfVideoLocked,
  selfChatBlocked,
  localStream,
  hasAudio,
  hasVideo,
  peers,
  settings,
  waiting,
  chatMessages,
  notice,
  prompt,
  actions,
}: WaitingRoomProps) {
  const selfName = self.name.trim() || "You";

  return (
    <section className="waiting-room" aria-labelledby="waiting-title">
      <div className="waiting-room__layout">
        <div className="waiting-room__main">
          <div className="waiting-room__top">
            <div className="waiting-room__preview">
              <VideoTile
                stream={localStream}
                name={selfName}
                mediaState={selfMediaState}
                role={self.role}
                isLocal
                participant="local"
              />
            </div>

            <div className="waiting-room__panel">
              <p className="eyebrow">You&rsquo;re in the room</p>
              <h1 id="waiting-title">Waiting for someone to join</h1>
              <p className="muted waiting-room__text">
                Share this link with the people you want to meet. They&rsquo;ll join you here
                automatically unless you turn on the waiting room.
              </p>

              <CopyLinkControl url={roomUrl} label="Invite link" />

              <StatusNotice notice={notice} onDismiss={actions.onDismissNotice} />
            </div>
          </div>

          {prompt !== null && (
            <ModerationPrompt
              prompt={prompt}
              onAccept={actions.onAcceptPrompt}
              onDismiss={actions.onDismissPrompt}
            />
          )}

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
