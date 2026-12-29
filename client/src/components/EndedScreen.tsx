import { Link } from "react-router-dom";
import type { EndedReason } from "../call/callSession";

export interface EndedScreenProps {
  reason: EndedReason;
  /** Re-run the room check and return to the lobby with a fresh preview. */
  onRejoin: () => void;
}

const COPY: Record<EndedReason, { eyebrow: string; title: string; body: string }> = {
  left: {
    eyebrow: "Meeting ended",
    title: "You left",
    body: "You left the meeting and your camera and microphone were released. Rejoin to come back, or head home.",
  },
  "connection-lost": {
    eyebrow: "Disconnected",
    title: "Connection lost",
    body: "The connection to the meeting was lost and your camera and microphone were released. Rejoin to get back in, or head home.",
  },
};

/** Post-call screen shown after Leave or an unexpected signaling disconnect. */
export function EndedScreen({ reason, onRejoin }: EndedScreenProps) {
  const copy = COPY[reason];
  return (
    <section className="stage__panel" aria-labelledby="ended-title">
      <p className="eyebrow">{copy.eyebrow}</p>
      <h1 id="ended-title">{copy.title}</h1>
      <p className="muted">{copy.body}</p>
      <div className="stage__actions">
        <button type="button" className="btn btn--primary" onClick={onRejoin}>
          Rejoin
        </button>
        <Link to="/" className="btn btn--secondary">
          Home
        </Link>
      </div>
    </section>
  );
}
