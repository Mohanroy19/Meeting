import type { WaitingInfo } from "../call/protocol";

export interface WaitingListProps {
  /** Waiting visitors in arrival order (only sent to hosts/co-hosts). */
  waiting: WaitingInfo[];
  onAdmit(waitingId: string): void;
  onReject(waitingId: string): void;
}

/** Moderator view of visitors waiting to be let in. */
export function WaitingList({ waiting, onAdmit, onReject }: WaitingListProps) {
  return (
    <section className="panel waiting-list" aria-labelledby="waiting-list-title">
      <header className="panel__header">
        <h2 id="waiting-list-title" className="panel__title">
          Waiting to join
        </h2>
        <span className="panel__count" aria-label={`${waiting.length} waiting`}>
          {waiting.length}
        </span>
      </header>
      {waiting.length === 0 ? (
        <p className="muted waiting-list__empty">No one is waiting right now.</p>
      ) : (
        <ul className="waiting-list__items">
          {waiting.map((entry) => (
            <li key={entry.id} className="waiting-list__item" data-testid={`waiting-${entry.id}`}>
              <span className="waiting-list__name">{entry.name}</span>
              <span className="waiting-list__actions">
                <button
                  type="button"
                  className="btn btn--primary btn--small"
                  aria-label={`Admit ${entry.name}`}
                  onClick={() => onAdmit(entry.id)}
                >
                  Admit
                </button>
                <button
                  type="button"
                  className="btn btn--secondary btn--small"
                  aria-label={`Reject ${entry.name}`}
                  onClick={() => onReject(entry.id)}
                >
                  Reject
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
