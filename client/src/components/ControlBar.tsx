import type { MediaState } from "../call/protocol";
import { CameraIcon, CameraOffIcon, LeaveIcon, MicIcon, MicOffIcon } from "./icons";

export interface ControlBarProps {
  /** Local signaled media state. */
  mediaState: MediaState;
  /** False when no live microphone track was acquired (control is disabled). */
  hasAudio: boolean;
  /** False when no live camera track was acquired (control is disabled). */
  hasVideo: boolean;
  onToggleAudio: () => void;
  onToggleVideo: () => void;
  onLeave: () => void;
}

/**
 * Microphone, camera, and Leave controls shared by the waiting room and call.
 *
 * Each toggle is a `<button aria-pressed>`: pressed means the device is off
 * (muted / camera off). The accessible name flips between the action it will
 * perform. Toggles without an acquired track are disabled.
 */
export function ControlBar({
  mediaState,
  hasAudio,
  hasVideo,
  onToggleAudio,
  onToggleVideo,
  onLeave,
}: ControlBarProps) {
  const audioOff = !mediaState.audioEnabled;
  const videoOff = !mediaState.videoEnabled;

  return (
    <div className="control-bar" role="group" aria-label="Call controls">
      <button
        type="button"
        className={`control-btn${audioOff ? " control-btn--off" : ""}`}
        aria-label={audioOff ? "Unmute microphone" : "Mute microphone"}
        aria-pressed={audioOff}
        disabled={!hasAudio}
        onClick={onToggleAudio}
      >
        {audioOff ? <MicOffIcon /> : <MicIcon />}
        <span className="control-btn__text">{audioOff ? "Unmute" : "Mute"}</span>
      </button>

      <button
        type="button"
        className={`control-btn${videoOff ? " control-btn--off" : ""}`}
        aria-label={videoOff ? "Turn on camera" : "Turn off camera"}
        aria-pressed={videoOff}
        disabled={!hasVideo}
        onClick={onToggleVideo}
      >
        {videoOff ? <CameraOffIcon /> : <CameraIcon />}
        <span className="control-btn__text">{videoOff ? "Start video" : "Stop video"}</span>
      </button>

      <button
        type="button"
        className="control-btn control-btn--leave"
        aria-label="Leave"
        onClick={onLeave}
      >
        <LeaveIcon />
        <span className="control-btn__text">Leave</span>
      </button>
    </div>
  );
}
