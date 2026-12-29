import type { CallStatus } from "../call/callState";

export interface StatusPillProps {
  status: CallStatus;
}

const STATUS_LABELS: Record<CallStatus, string> = {
  connecting: "Connecting…",
  connected: "Connected",
  interrupted: "Reconnecting…",
  lost: "Reconnecting…",
};

/** Announces the current peer-connection status ("Connecting…", "Connected", "Reconnecting…"). */
export function StatusPill({ status }: StatusPillProps) {
  return (
    <span
      className={`status-pill status-pill--${status}`}
      data-status={status}
      role="status"
      aria-live="polite"
    >
      <span className="status-pill__dot" aria-hidden="true" />
      {STATUS_LABELS[status]}
    </span>
  );
}
