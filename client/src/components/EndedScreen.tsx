import { Link } from "react-router-dom";
import type { EndedReason } from "../call/callSession";

export interface EndedScreenProps {
  reason: EndedReason;
  /** Moderation-driven detail from the server, e.g. "Ada removed you from the meeting". */
  message?: string | null;
  /** Re-run the room check and return to the lobby with a fresh preview. */
  onRejoin: () => void;
}

const REJOINABLE: ReadonlySet<EndedReason> = new Set<EndedReason>(["left", "connection-lost"]);

const COPY: Record<EndedReason, { eyebrow: string; title: string; body: string }> = {
  left: {
    eyebrow: "Meeting ended",
    title: "You left",
    body: "You left the meeting and your camera and microphone were released. Rejoin to come back, or head home.",
  },
  "connection-lost": {
    eyebrow: "Disconnected",
    title: "Connection lost",
    body: "The connection to the meeting was lost and your camera and microphone were released — the signaling server may be unreachable. Check your connection, then Rejoin to try again, or head home.",
  },
  kicked: {
    eyebrow: "Removed",
    title: "You were removed from the meeting",
    body: "A host or co-host removed you from this meeting. Your camera and microphone were released.",
  },
  "meeting-ended": {
    eyebrow: "Meeting ended",
    title: "The meeting has ended",
    body: "The meeting was ended for everyone and the room link no longer works. Your camera and microphone were released.",
  },
  "waiting-rejected": {
    eyebrow: "Not admitted",
    title: "Your join request was declined",
    body: "A host or co-host declined your request to join this meeting. Your camera and microphone were released.",
  },
};

/** Post-call screen shown after Leave, a disconnect, or a moderation removal. */
export function EndedScreen({ reason, message, onRejoin }: EndedScreenProps) {
  const copy = COPY[reason];
  const canRejoin = REJOINABLE.has(reason);
  const attributed = message !== null && message !== undefined && message.trim() !== "";

  // For meeting-ended the attributed message ("Ada ended the meeting for
  // everyone" / "You ended the meeting for everyone") is itself the headline;
  // for removals it is the explanation under the fixed title.
  const title = reason === "meeting-ended" && attributed ? message : copy.title;
  const body =
    (reason === "kicked" || reason === "waiting-rejected") && attributed ? message : copy.body;

  return (
    <section className="stage__panel" aria-labelledby="ended-title">
      <p className="eyebrow">{copy.eyebrow}</p>
      <h1 id="ended-title">{title}</h1>
      <p className="muted">{body}</p>
      <div className="stage__actions">
        {canRejoin && (
          <button type="button" className="btn btn--primary" onClick={onRejoin}>
            Rejoin
          </button>
        )}
        <Link to="/" className={canRejoin ? "btn btn--secondary" : "btn btn--primary"}>
          Home
        </Link>
      </div>
    </section>
  );
}
