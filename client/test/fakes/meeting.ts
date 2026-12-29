import { vi } from "vitest";
import type { MeetingActions } from "../../src/components/actions";
import type {
  MediaState,
  PeerInfo,
  Role,
  RoomSettings,
  SelfInfo,
  WaitingInfo,
} from "../../src/call/protocol";

export const MEDIA_ON: MediaState = { audioEnabled: true, videoEnabled: true };
export const MEDIA_OFF: MediaState = { audioEnabled: false, videoEnabled: false };

export const DEFAULT_SETTINGS: RoomSettings = {
  locked: false,
  waitingRoomEnabled: false,
  chatEnabled: true,
};

export function selfInfo(
  overrides: Partial<SelfInfo> & { id?: string; name?: string; role?: Role } = {},
): SelfInfo {
  return { id: "p1", name: "Ada", role: "host", ...overrides };
}

export function peerInfo(
  id: string,
  name: string,
  overrides: Partial<PeerInfo> = {},
): PeerInfo {
  return {
    id,
    name,
    role: "participant",
    mediaState: MEDIA_ON,
    audioLocked: false,
    videoLocked: false,
    chatBlocked: false,
    ...overrides,
  };
}

export function waitingInfo(id: string, name: string): WaitingInfo {
  return { id, name };
}

/** All MeetingActions as fresh vi.fn() mocks; override individual callbacks as needed. */
export function mockActions(overrides: Partial<MeetingActions> = {}): MeetingActions {
  return {
    onToggleAudio: vi.fn(),
    onToggleVideo: vi.fn(),
    onRetry: vi.fn(),
    onLeave: vi.fn(),
    onDismissNotice: vi.fn(),
    onAcceptPrompt: vi.fn(),
    onDismissPrompt: vi.fn(),
    onSendChat: vi.fn(() => true),
    onMuteParticipant: vi.fn(),
    onAskUnmuteParticipant: vi.fn(),
    onCameraOffParticipant: vi.fn(),
    onAskCameraOnParticipant: vi.fn(),
    onChatBlockParticipant: vi.fn(),
    onSetCohost: vi.fn(),
    onKickParticipant: vi.fn(),
    onSetLocked: vi.fn(),
    onSetWaitingRoom: vi.fn(),
    onSetChatEnabled: vi.fn(),
    onMuteAll: vi.fn(),
    onEndMeeting: vi.fn(),
    onAdmitWaiting: vi.fn(),
    onRejectWaiting: vi.fn(),
    ...overrides,
  };
}
