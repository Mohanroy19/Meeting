import { canPerformTargetAction } from "../call/permissions";
import type { MediaState, PeerInfo, SelfInfo } from "../call/protocol";
import { CameraOffIcon, MicOffIcon } from "./icons";

export interface ParticipantListProps {
  self: SelfInfo;
  selfMediaState: MediaState;
  selfAudioLocked: boolean;
  selfVideoLocked: boolean;
  selfChatBlocked: boolean;
  peers: PeerInfo[];
  onMute(participantId: string): void;
  onAskUnmute(participantId: string): void;
  onCameraOff(participantId: string): void;
  onAskCameraOn(participantId: string): void;
  onChatBlock(participantId: string, blocked: boolean): void;
  onSetCohost(participantId: string, enabled: boolean): void;
  onKick(participantId: string): void;
}

interface RowParticipant {
  id: string;
  name: string;
  role: SelfInfo["role"];
  mediaState: MediaState;
  chatBlocked: boolean;
  isSelf: boolean;
}

function RoleBadge({ role }: { role: SelfInfo["role"] }) {
  if (role === "host") return <span className="badge badge--host">Host</span>;
  if (role === "co-host") return <span className="badge badge--co-host">Co-host</span>;
  return null;
}

function Indicators({ participant }: { participant: RowParticipant }) {
  const { name, mediaState, chatBlocked } = participant;
  const muted = !mediaState.audioEnabled;
  const cameraOff = !mediaState.videoEnabled;
  if (!muted && !cameraOff && !chatBlocked) return null;
  return (
    <span className="participant__indicators">
      {muted && (
        <span
          className="participant__indicator"
          data-testid="participant-muted"
          role="img"
          aria-label="Muted"
          title={`${name} is muted`}
        >
          <MicOffIcon width={14} height={14} />
        </span>
      )}
      {cameraOff && (
        <span
          className="participant__indicator"
          data-testid="participant-camera-off"
          role="img"
          aria-label="Camera off"
          title={`${name}'s camera is off`}
        >
          <CameraOffIcon width={14} height={14} />
        </span>
      )}
      {chatBlocked && (
        <span
          className="participant__indicator participant__indicator--text"
          data-testid="participant-chat-blocked"
          title={`${name}'s chat is blocked`}
        >
          Chat blocked
        </span>
      )}
    </span>
  );
}

/**
 * Every admitted participant with role badges, "You" tag, media/chat
 * indicators, and — only where the permission matrix allows it — moderation
 * actions for the local role. The server still authorizes every command.
 */
export function ParticipantList({
  self,
  selfMediaState,
  selfAudioLocked,
  selfVideoLocked,
  selfChatBlocked,
  peers,
  onMute,
  onAskUnmute,
  onCameraOff,
  onAskCameraOn,
  onChatBlock,
  onSetCohost,
  onKick,
}: ParticipantListProps) {
  const selfName = self.name.trim() || "You";

  const selfRow: RowParticipant = {
    id: self.id,
    name: selfName,
    role: self.role,
    mediaState: selfMediaState,
    chatBlocked: selfChatBlocked,
    isSelf: true,
  };

  return (
    <section className="panel participant-list" aria-labelledby="participants-title">
      <header className="panel__header">
        <h2 id="participants-title" className="panel__title">
          Participants
        </h2>
        <span className="panel__count" aria-label={`${peers.length + 1} in the meeting`}>
          {peers.length + 1}
        </span>
      </header>
      <ul className="participant-list__items">
        <ParticipantRow
          participant={selfRow}
          self={self}
          audioLocked={selfAudioLocked}
          videoLocked={selfVideoLocked}
          onMute={onMute}
          onAskUnmute={onAskUnmute}
          onCameraOff={onCameraOff}
          onAskCameraOn={onAskCameraOn}
          onChatBlock={onChatBlock}
          onSetCohost={onSetCohost}
          onKick={onKick}
        />
        {peers.map((peer) => (
          <ParticipantRow
            key={peer.id}
            participant={{
              id: peer.id,
              name: peer.name.trim() || "Guest",
              role: peer.role,
              mediaState: peer.mediaState,
              chatBlocked: peer.chatBlocked,
              isSelf: false,
            }}
            self={self}
            audioLocked={peer.audioLocked}
            videoLocked={peer.videoLocked}
            onMute={onMute}
            onAskUnmute={onAskUnmute}
            onCameraOff={onCameraOff}
            onAskCameraOn={onAskCameraOn}
            onChatBlock={onChatBlock}
            onSetCohost={onSetCohost}
            onKick={onKick}
          />
        ))}
      </ul>
    </section>
  );
}

interface ParticipantRowProps {
  participant: RowParticipant;
  self: SelfInfo;
  audioLocked: boolean;
  videoLocked: boolean;
  onMute(participantId: string): void;
  onAskUnmute(participantId: string): void;
  onCameraOff(participantId: string): void;
  onAskCameraOn(participantId: string): void;
  onChatBlock(participantId: string, blocked: boolean): void;
  onSetCohost(participantId: string, enabled: boolean): void;
  onKick(participantId: string): void;
}

function ParticipantRow({
  participant,
  self,
  audioLocked,
  videoLocked,
  onMute,
  onAskUnmute,
  onCameraOff,
  onAskCameraOn,
  onChatBlock,
  onSetCohost,
  onKick,
}: ParticipantRowProps) {
  const { id, name, role, isSelf } = participant;
  const actor = { id: self.id, role: self.role };
  const target = { id, role };

  const allow = (action: Parameters<typeof canPerformTargetAction>[2]): boolean =>
    canPerformTargetAction(actor, target, action);

  const buttons: Array<{ key: string; label: string; short: string; run: () => void; danger?: boolean }> =
    [];

  if (allow("ask-unmute") || allow("mute")) {
    if (audioLocked) {
      if (allow("ask-unmute")) {
        buttons.push({
          key: "ask-unmute",
          label: `Ask ${name} to unmute`,
          short: "Ask to unmute",
          run: () => onAskUnmute(id),
        });
      }
    } else if (allow("mute")) {
      buttons.push({
        key: "mute",
        label: `Mute ${name}`,
        short: "Mute",
        run: () => onMute(id),
      });
    }
  }

  // A forced camera-off is not a lock: the participant may turn their camera
  // back on themselves at any time, so the moderator action becomes "ask"
  // (a prompt only they can accept) whenever their camera is off.
  if (videoLocked || !participant.mediaState.videoEnabled) {
    if (allow("ask-camera-on")) {
      buttons.push({
        key: "ask-camera-on",
        label: `Ask ${name} to turn on camera`,
        short: "Ask for camera",
        run: () => onAskCameraOn(id),
      });
    }
  } else if (allow("camera-off")) {
    buttons.push({
      key: "camera-off",
      label: `Turn off ${name}'s camera`,
      short: "Turn off camera",
      run: () => onCameraOff(id),
    });
  }

  if (participant.chatBlocked) {
    if (allow("chat-unblock")) {
      buttons.push({
        key: "chat-unblock",
        label: `Unblock ${name}'s chat`,
        short: "Unblock chat",
        run: () => onChatBlock(id, false),
      });
    }
  } else if (allow("chat-block")) {
    buttons.push({
      key: "chat-block",
      label: `Block ${name}'s chat`,
      short: "Block chat",
      run: () => onChatBlock(id, true),
    });
  }

  if (allow("set-cohost")) {
    if (role === "co-host") {
      buttons.push({
        key: "demote",
        label: `Remove ${name} as co-host`,
        short: "Remove co-host",
        run: () => onSetCohost(id, false),
      });
    } else {
      buttons.push({
        key: "promote",
        label: `Make ${name} a co-host`,
        short: "Make co-host",
        run: () => onSetCohost(id, true),
      });
    }
  }

  if (allow("kick")) {
    buttons.push({
      key: "kick",
      label: `Remove ${name} from the meeting`,
      short: "Remove",
      run: () => onKick(id),
      danger: true,
    });
  }

  return (
    <li
      className={`participant${isSelf ? " participant--self" : ""}`}
      data-testid={`participant-${id}`}
      aria-label={`${name}${isSelf ? " (you)" : ""}`}
    >
      <div className="participant__main">
        <span className="participant__name">{name}</span>
        {isSelf && <span className="participant__you">You</span>}
        <RoleBadge role={role} />
        <Indicators participant={participant} />
      </div>
      {buttons.length > 0 && (
        <div className="participant__actions" role="group" aria-label={`Actions for ${name}`}>
          {buttons.map((button) => (
            <button
              key={button.key}
              type="button"
              className={`chip${button.danger ? " chip--danger" : ""}`}
              aria-label={button.label}
              onClick={button.run}
            >
              {button.short}
            </button>
          ))}
        </div>
      )}
    </li>
  );
}
