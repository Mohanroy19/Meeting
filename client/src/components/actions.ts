import type { CallSession } from "../call/callSession";

/**
 * UI-facing command surface shared by the admitted views (solo waiting room,
 * group call, side panels). Every callback sends a signaling command through
 * the session; the server validates and enforces the permission matrix.
 */
export interface MeetingActions {
  onToggleAudio(): void;
  onToggleVideo(): void;
  onRetry(): void;
  onLeave(): void;
  onDismissNotice(): void;
  onAcceptPrompt(): void;
  onDismissPrompt(): void;
  onSendChat(text: string): boolean;
  onMuteParticipant(participantId: string): void;
  onAskUnmuteParticipant(participantId: string): void;
  onCameraOffParticipant(participantId: string): void;
  onAskCameraOnParticipant(participantId: string): void;
  onChatBlockParticipant(participantId: string, blocked: boolean): void;
  onSetCohost(participantId: string, enabled: boolean): void;
  onKickParticipant(participantId: string): void;
  onSetLocked(locked: boolean): void;
  onSetWaitingRoom(enabled: boolean): void;
  onSetChatEnabled(enabled: boolean): void;
  onMuteAll(): void;
  onEndMeeting(): void;
  onAdmitWaiting(waitingId: string): void;
  onRejectWaiting(waitingId: string): void;
}

/** Build the MeetingActions object that forwards to a live CallSession. */
export function meetingActionsFromSession(session: CallSession): MeetingActions {
  return {
    onToggleAudio: () => void session.toggleAudio(),
    onToggleVideo: () => void session.toggleVideo(),
    onRetry: () => session.retry(),
    onLeave: () => session.leave(),
    onDismissNotice: () => session.dismissNotice(),
    onAcceptPrompt: () => session.acceptPrompt(),
    onDismissPrompt: () => session.dismissPrompt(),
    onSendChat: (text) => session.sendChat(text),
    onMuteParticipant: (participantId) => session.muteParticipant(participantId),
    onAskUnmuteParticipant: (participantId) => session.askUnmuteParticipant(participantId),
    onCameraOffParticipant: (participantId) => session.turnOffParticipantCamera(participantId),
    onAskCameraOnParticipant: (participantId) => session.askParticipantCameraOn(participantId),
    onChatBlockParticipant: (participantId, blocked) =>
      session.setChatBlocked(participantId, blocked),
    onSetCohost: (participantId, enabled) => session.setCohost(participantId, enabled),
    onKickParticipant: (participantId) => session.kickParticipant(participantId),
    onSetLocked: (locked) => session.setLocked(locked),
    onSetWaitingRoom: (enabled) => session.setWaitingRoomEnabled(enabled),
    onSetChatEnabled: (enabled) => session.setChatEnabled(enabled),
    onMuteAll: () => session.muteAll(),
    onEndMeeting: () => session.endMeeting(),
    onAdmitWaiting: (waitingId) => session.admitWaiting(waitingId),
    onRejectWaiting: (waitingId) => session.rejectWaiting(waitingId),
  };
}
