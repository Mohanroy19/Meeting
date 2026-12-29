import { isModeratorRole } from "../call/permissions";
import type {
  ChatMessage,
  MediaState,
  PeerInfo,
  RoomSettings,
  SelfInfo,
  WaitingInfo,
} from "../call/protocol";
import type { MeetingActions } from "./actions";
import { ChatPanel } from "./ChatPanel";
import { MeetingSettings } from "./MeetingSettings";
import { ParticipantList } from "./ParticipantList";
import { WaitingList } from "./WaitingList";

export interface MeetingPanelsProps {
  self: SelfInfo;
  selfMediaState: MediaState;
  selfAudioLocked: boolean;
  selfVideoLocked: boolean;
  selfChatBlocked: boolean;
  peers: PeerInfo[];
  settings: RoomSettings;
  waiting: WaitingInfo[];
  chatMessages: ChatMessage[];
  actions: MeetingActions;
}

/**
 * Side column shared by the solo waiting room and the group call: participant
 * list, moderator settings, waiting list (moderators, when relevant), and chat.
 */
export function MeetingPanels({
  self,
  selfMediaState,
  selfAudioLocked,
  selfVideoLocked,
  selfChatBlocked,
  peers,
  settings,
  waiting,
  chatMessages,
  actions,
}: MeetingPanelsProps) {
  const moderator = isModeratorRole(self.role);
  const showWaiting = moderator && (waiting.length > 0 || settings.waitingRoomEnabled);

  return (
    <aside className="meeting-panels" aria-label="Meeting panels">
      <ParticipantList
        self={self}
        selfMediaState={selfMediaState}
        selfAudioLocked={selfAudioLocked}
        selfVideoLocked={selfVideoLocked}
        selfChatBlocked={selfChatBlocked}
        peers={peers}
        onMute={actions.onMuteParticipant}
        onAskUnmute={actions.onAskUnmuteParticipant}
        onCameraOff={actions.onCameraOffParticipant}
        onAskCameraOn={actions.onAskCameraOnParticipant}
        onChatBlock={actions.onChatBlockParticipant}
        onSetCohost={actions.onSetCohost}
        onKick={actions.onKickParticipant}
      />

      {moderator && (
        <MeetingSettings
          self={self}
          settings={settings}
          onSetLocked={actions.onSetLocked}
          onSetWaitingRoom={actions.onSetWaitingRoom}
          onSetChatEnabled={actions.onSetChatEnabled}
          onMuteAll={actions.onMuteAll}
          onEndMeeting={actions.onEndMeeting}
        />
      )}

      {showWaiting && (
        <WaitingList
          waiting={waiting}
          onAdmit={actions.onAdmitWaiting}
          onReject={actions.onRejectWaiting}
        />
      )}

      <ChatPanel
        messages={chatMessages}
        selfId={self.id}
        chatEnabled={settings.chatEnabled}
        chatBlocked={selfChatBlocked}
        onSend={actions.onSendChat}
      />
    </aside>
  );
}
