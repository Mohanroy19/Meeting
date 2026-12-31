import type { MediaState } from "../call/protocol";
import { CameraIcon, CameraOffIcon, LeaveIcon, MicIcon, MicOffIcon } from "./icons";

export interface ControlBarProps {
  /** Local signaled media state. */
  mediaState: MediaState;
  /** False when no live microphone track exists yet. The control stays enabled: clicking acquires the device on demand (unless locked). */
  hasAudio: boolean;
  /** False when no live camera track exists yet. The control stays enabled: clicking acquires the device on demand (unless locked). */
  hasVideo: boolean;
  /** True while a moderator has force-muted the local microphone. */
  audioLocked?: boolean;
  /** True while a moderator has turned off the local camera. */
  videoLocked?: boolean;
  onToggleAudio: () => void;
  onToggleVideo: () => void;
  onLeave: () => void;
}

/**
 * Microphone, camera, and Leave controls shared by the waiting room and call.
 *
 * Each toggle is a `<button aria-pressed>`: pressed means the device is off
 * (muted / camera off). The accessible name flips between the action it will
 * perform. A device that was not acquired in the lobby (busy/denied) keeps
 * its toggle enabled so clicking it acquires the device on demand; only a
 * moderator's force-mute / camera-off lock disables the matching toggle
 * until the moderator asks the participant to turn it back on.
 */
export function ControlBar({
  mediaState,
  audioLocked = false,
  videoLocked = false,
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
        className={`control-btn${audioOff ? " control-btn--off" : ""}${audioLocked ? " control-btn--locked" : ""}`}
        aria-label={audioOff ? "Unmute microphone" : "Mute microphone"}
        aria-pressed={audioOff}
        disabled={audioLocked}
        onClick={onToggleAudio}
      >
        {audioOff ? <MicOffIcon /> : <MicIcon />}
        <span className="control-btn__text">{audioOff ? "Unmute" : "Mute"}</span>
      </button>

      <button
        type="button"
        className={`control-btn${videoOff ? " control-btn--off" : ""}${videoLocked ? " control-btn--locked" : ""}`}
        aria-label={videoOff ? "Turn on camera" : "Turn off camera"}
        aria-pressed={videoOff}
        disabled={videoLocked}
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

      {(audioLocked || videoLocked) && (
        <div className="control-bar__locks" data-testid="control-locks">
          {audioLocked && <span className="control-lock">Muted by host</span>}
          {videoLocked && <span className="control-lock">Camera turned off by host</span>}
        </div>
      )}
    </div>
  );
}
