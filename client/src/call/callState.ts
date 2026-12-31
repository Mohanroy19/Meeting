/**
 * Connection-status and recovery state machine for a single peer link.
 *
 * Pure logic plus timers (no DOM/WebRTC), driven by normalized signals from
 * `PeerLink`. See design D7 "Connection status and recovery".
 *
 * Status flow:
 *   connecting ──connected──▶ connected ──disconnected/failed──▶ interrupted
 *   interrupted ──connected──▶ connected
 *   interrupted/connecting ──window without reconnecting──▶ lost
 *   lost ──retry()──▶ connecting (fresh window) ──window──▶ lost
 *
 * The lost window is 15 s once a link has connected, but 45 s for a link
 * that has never connected: initial ICE gathering (especially TURN
 * allocation on mobile networks) can legitimately take longer than 15 s,
 * and declaring loss early stops automatic recovery while it is still
 * likely to succeed.
 */

export type CallStatus = "connecting" | "connected" | "interrupted" | "lost";

export type RecoveryRole = "initiator" | "answerer";

export type PeerStateSignal = "connecting" | "connected" | "disconnected" | "failed" | "closed";

export const CONNECTION_LOST_MS = 15_000;
/** Lost window for a link that has never connected yet (slow initial ICE/TURN gathering). */
export const INITIAL_CONNECTION_LOST_MS = 45_000;
export const INITIATOR_DISCONNECTED_DEBOUNCE_MS = 2_000;
export const RESTART_MIN_INTERVAL_MS = 3_000;
export const ANSWERER_RESTART_DELAY_MS = 3_000;

/**
 * Normalize the two RTCPeerConnection state properties into one signal.
 * Explicit failure/disconnection wins over "connected-ish" values so a stale
 * ICE `completed` state cannot mask a dropped connection.
 */
export function signalFromPeerStates(
  pcState: RTCPeerConnectionState | null | undefined,
  iceState: RTCIceConnectionState | null | undefined,
): PeerStateSignal {
  if (pcState === "closed" || iceState === "closed") return "closed";
  if (pcState === "failed" || iceState === "failed") return "failed";
  if (pcState === "disconnected" || iceState === "disconnected") return "disconnected";
  if (pcState === "connected" || iceState === "connected" || iceState === "completed") {
    return "connected";
  }
  return "connecting";
}

export interface ConnectionRecoveryOptions {
  role: RecoveryRole;
  onStatusChange?: (status: CallStatus) => void;
  /** Initiator only: create and send an ICE-restart offer. */
  onInitiatorRestart?: () => void;
  /** Answerer only: send a `restart-request` to the initiator. */
  onAnswererRestartRequest?: () => void;
}

export class ConnectionRecovery {
  private readonly role: RecoveryRole;
  private readonly onStatusChange: ((status: CallStatus) => void) | undefined;
  private readonly onInitiatorRestart: (() => void) | undefined;
  private readonly onAnswererRestartRequest: (() => void) | undefined;

  private currentStatus: CallStatus = "connecting";
  private lostTimer: ReturnType<typeof setTimeout> | null = null;
  private disconnectedTimer: ReturnType<typeof setTimeout> | null = null;
  private throttleTimer: ReturnType<typeof setTimeout> | null = null;
  private lastActionAt: number | null = null;
  private everConnected = false;
  private destroyed = false;

  constructor(options: ConnectionRecoveryOptions) {
    this.role = options.role;
    this.onStatusChange = options.onStatusChange;
    this.onInitiatorRestart = options.onInitiatorRestart;
    this.onAnswererRestartRequest = options.onAnswererRestartRequest;
  }

  get status(): CallStatus {
    return this.currentStatus;
  }

  /** Feed a connection-state signal from the peer connection. */
  update(signal: PeerStateSignal): void {
    if (this.destroyed) return;

    switch (signal) {
      case "connected":
        this.everConnected = true;
        this.cancelDisconnectedTimer();
        this.cancelThrottleTimer();
        this.cancelLostTimer();
        this.lastActionAt = null;
        this.setStatus("connected");
        return;
      case "disconnected":
      case "failed":
        this.handleInterruption(signal === "failed");
        return;
      case "connecting":
      case "closed":
        // "connecting" keeps whatever status is already shown; "closed" is
        // handled by destroying the PeerLink.
        return;
    }
  }

  /**
   * Manual retry (from the connection-lost overlay): go back to "connecting",
   * restart the 15-second lost timer, and perform the role's recovery action
   * immediately (bypassing the automatic throttle).
   */
  retry(): void {
    if (this.destroyed || this.currentStatus === "connected") return;

    this.cancelLostTimer();
    this.cancelDisconnectedTimer();
    this.cancelThrottleTimer();
    this.lastActionAt = Date.now();
    this.setStatus("connecting");
    this.armLostTimer();
    this.performAction();
  }

  /** Clear every timer and ignore all future signals/callbacks. */
  destroy(): void {
    this.destroyed = true;
    this.cancelLostTimer();
    this.cancelDisconnectedTimer();
    this.cancelThrottleTimer();
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private handleInterruption(failed: boolean): void {
    // Once lost, only a manual retry() or an actual reconnect changes state.
    if (this.currentStatus === "lost") return;

    if (this.currentStatus !== "interrupted") {
      this.setStatus("interrupted");
    }
    // Start the 15 s window at the first interruption / retry; it is only
    // restarted by connected or retry(), not by repeated signals.
    this.armLostTimer();

    if (failed) {
      // Failed: attempt recovery immediately (subject to the 3 s throttle).
      this.cancelDisconnectedTimer();
      this.attemptAction();
      return;
    }

    // Disconnected: wait out the role-specific debounce before acting.
    this.scheduleDisconnectedAction();
  }

  private scheduleDisconnectedAction(): void {
    if (this.disconnectedTimer !== null || this.throttleTimer !== null) return;
    const delay =
      this.role === "initiator"
        ? INITIATOR_DISCONNECTED_DEBOUNCE_MS
        : ANSWERER_RESTART_DELAY_MS;
    this.disconnectedTimer = setTimeout(() => {
      this.disconnectedTimer = null;
      this.attemptAction();
    }, delay);
  }

  private attemptAction(): void {
    if (this.destroyed || this.currentStatus === "connected" || this.currentStatus === "lost") {
      return;
    }

    const now = Date.now();
    if (this.lastActionAt !== null) {
      const elapsed = now - this.lastActionAt;
      if (elapsed < RESTART_MIN_INTERVAL_MS) {
        // Throttled: run the action as soon as the 3 s window opens, unless
        // another action is already scheduled.
        if (this.throttleTimer === null) {
          this.cancelDisconnectedTimer();
          this.throttleTimer = setTimeout(() => {
            this.throttleTimer = null;
            this.attemptAction();
          }, RESTART_MIN_INTERVAL_MS - elapsed);
        }
        return;
      }
    }

    this.cancelDisconnectedTimer();
    this.cancelThrottleTimer();
    this.lastActionAt = now;
    this.performAction();
  }

  private performAction(): void {
    if (this.role === "initiator") {
      this.onInitiatorRestart?.();
    } else {
      this.onAnswererRestartRequest?.();
    }
  }

  private armLostTimer(): void {
    if (this.lostTimer !== null) return;
    const windowMs = this.everConnected ? CONNECTION_LOST_MS : INITIAL_CONNECTION_LOST_MS;
    this.lostTimer = setTimeout(() => {
      this.lostTimer = null;
      if (this.destroyed || this.currentStatus === "connected" || this.currentStatus === "lost") {
        return;
      }
      this.cancelDisconnectedTimer();
      this.cancelThrottleTimer();
      this.setStatus("lost");
    }, windowMs);
  }

  private setStatus(next: CallStatus): void {
    if (this.currentStatus === next) return;
    this.currentStatus = next;
    this.onStatusChange?.(next);
  }

  private cancelLostTimer(): void {
    if (this.lostTimer !== null) {
      clearTimeout(this.lostTimer);
      this.lostTimer = null;
    }
  }

  private cancelDisconnectedTimer(): void {
    if (this.disconnectedTimer !== null) {
      clearTimeout(this.disconnectedTimer);
      this.disconnectedTimer = null;
    }
  }

  private cancelThrottleTimer(): void {
    if (this.throttleTimer !== null) {
      clearTimeout(this.throttleTimer);
      this.throttleTimer = null;
    }
  }
}
