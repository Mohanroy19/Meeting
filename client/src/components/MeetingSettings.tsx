import { useState } from "react";
import { isModeratorRole } from "../call/permissions";
import type { RoomSettings, SelfInfo } from "../call/protocol";

export interface MeetingSettingsProps {
  self: SelfInfo;
  settings: RoomSettings;
  onSetLocked(locked: boolean): void;
  onSetWaitingRoom(enabled: boolean): void;
  onSetChatEnabled(enabled: boolean): void;
  onMuteAll(): void;
  onEndMeeting(): void;
}

/**
 * Moderator-only room settings: lock, waiting room, global chat, and the
 * host-only Mute all / End meeting for everyone actions. Regular participants
 * get nothing (the server would reject every command anyway), and co-hosts
 * do not see the host-only controls.
 */
export function MeetingSettings({
  self,
  settings,
  onSetLocked,
  onSetWaitingRoom,
  onSetChatEnabled,
  onMuteAll,
  onEndMeeting,
}: MeetingSettingsProps) {
  const [confirmingEnd, setConfirmingEnd] = useState(false);

  if (!isModeratorRole(self.role)) return null;
  const isHost = self.role === "host";

  return (
    <section className="panel meeting-settings" aria-labelledby="meeting-settings-title">
      <header className="panel__header">
        <h2 id="meeting-settings-title" className="panel__title">
          Meeting settings
        </h2>
      </header>

      <div className="meeting-settings__toggles">
        <button
          type="button"
          className="toggle"
          aria-pressed={settings.locked}
          onClick={() => onSetLocked(!settings.locked)}
        >
          {settings.locked ? "Unlock meeting" : "Lock meeting"}
        </button>
        <button
          type="button"
          className="toggle"
          aria-pressed={settings.waitingRoomEnabled}
          onClick={() => onSetWaitingRoom(!settings.waitingRoomEnabled)}
        >
          Waiting room
        </button>
        <button
          type="button"
          className="toggle"
          aria-pressed={!settings.chatEnabled}
          onClick={() => onSetChatEnabled(!settings.chatEnabled)}
        >
          {settings.chatEnabled ? "Disable chat" : "Enable chat"}
        </button>
      </div>

      {isHost && (
        <div className="meeting-settings__host">
          <button type="button" className="btn btn--secondary btn--small" onClick={onMuteAll}>
            Mute all
          </button>
          {confirmingEnd ? (
            <div
              className="meeting-settings__confirm"
              role="group"
              aria-label="Confirm ending the meeting"
            >
              <p className="meeting-settings__confirm-text">
                End the meeting for everyone? Everyone will be disconnected and the room link
                will stop working.
              </p>
              <div className="meeting-settings__confirm-actions">
                <button
                  type="button"
                  className="btn btn--danger btn--small"
                  onClick={() => {
                    setConfirmingEnd(false);
                    onEndMeeting();
                  }}
                >
                  End for everyone
                </button>
                <button
                  type="button"
                  className="btn btn--secondary btn--small"
                  onClick={() => setConfirmingEnd(false)}
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              className="btn btn--danger btn--small"
              onClick={() => setConfirmingEnd(true)}
            >
              End meeting for everyone
            </button>
          )}
        </div>
      )}
    </section>
  );
}
