export interface StatusNoticeProps {
  /** Transient room notice (join/leave, role/settings changes, errors), or null. */
  notice: string | null;
  onDismiss(): void;
}

/** Dismissible `role="status"` notice banner shared by the admitted views. */
export function StatusNotice({ notice, onDismiss }: StatusNoticeProps) {
  if (notice === null) return null;
  return (
    <div className="notice" role="status">
      <span>{notice}</span>
      <button
        type="button"
        className="notice__dismiss"
        onClick={onDismiss}
        aria-label="Dismiss notification"
      >
        Dismiss
      </button>
    </div>
  );
}
