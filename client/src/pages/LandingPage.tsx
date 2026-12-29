import { useId, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { getAppName } from "../lib/config";
import { parseRoomInput, roomPath } from "../lib/roomLink";
import { useStartNewMeeting } from "../lib/useStartNewMeeting";

export function Brand({ name = getAppName() }: { name?: string }) {
  return (
    <Link to="/" className="brand" aria-label={`${name} home`}>
      <span className="brand__mark" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <rect x="2.5" y="6" width="13" height="12" rx="3" />
          <path d="M15.5 10.5 21 8v8l-5.5-2.5" />
        </svg>
      </span>
      <span>{name}</span>
    </Link>
  );
}

export default function LandingPage() {
  const appName = getAppName();
  const navigate = useNavigate();
  const { starting, error: newMeetingError, startNewMeeting } = useStartNewMeeting();
  const [joinInput, setJoinInput] = useState("");
  const [joinError, setJoinError] = useState<string | null>(null);
  const inputId = useId();
  const errorId = useId();

  function handleJoinSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = parseRoomInput(joinInput);
    if (!result.ok) {
      setJoinError(result.message);
      return;
    }
    setJoinError(null);
    navigate(roomPath(result.roomId));
  }

  return (
    <div className="landing">
      <header className="landing__header">
        <Brand name={appName} />
        <span className="landing__tagline">Peer-to-peer video calls</span>
      </header>

      <main className="landing__main">
        <section className="landing__hero" aria-labelledby="hero-title">
          <p className="eyebrow">No account · No install · Groups welcome</p>
          <h1 id="hero-title">Meet face to face, straight from your browser.</h1>
          <p className="lede">
            Start a meeting, send the link, and talk over direct, encrypted video connections.
            Camera and microphone stay between the people in the call — with host controls to
            mute, moderate, and manage who joins.
          </p>
          <ul className="landing__points" aria-label="How it works">
            <li>Create a room in one click</li>
            <li>Share the private link</li>
            <li>Talk live in your browser</li>
          </ul>
        </section>

        <div className="landing__actions">
          <section className="card" aria-labelledby="start-title">
            <h2 id="start-title">Start a meeting</h2>
            <p className="card__text">
              Create a room and send its link to the people you want to talk to. As the creator
              you&rsquo;re the host: you can mute or remove people, lock the room, use a waiting
              room, and end the call for everyone.
            </p>
            <button
              type="button"
              className="btn btn--primary btn--large"
              onClick={() => void startNewMeeting()}
              disabled={starting}
              aria-busy={starting || undefined}
            >
              {starting ? "Creating meeting…" : "New meeting"}
            </button>
            {newMeetingError && (
              <p className="banner banner--error" role="alert">
                {newMeetingError}
              </p>
            )}
          </section>

          <section className="card" aria-labelledby="join-title">
            <h2 id="join-title">Join a meeting</h2>
            <p className="card__text">
              Paste the meeting link someone sent you, or type the room code from it.
            </p>
            <form className="join-form" onSubmit={handleJoinSubmit} noValidate>
              <label className="field-label" htmlFor={inputId}>
                Meeting link or room code
              </label>
              <div className="join-form__row">
                <input
                  id={inputId}
                  name="meeting"
                  className="input"
                  type="text"
                  inputMode="url"
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  placeholder="https://…/room/… or room code"
                  value={joinInput}
                  onChange={(event) => {
                    setJoinInput(event.target.value);
                    if (joinError) setJoinError(null);
                  }}
                  aria-invalid={joinError ? true : undefined}
                  aria-describedby={joinError ? errorId : undefined}
                />
                <button type="submit" className="btn btn--secondary btn--large">
                  Join
                </button>
              </div>
              {joinError && (
                <p id={errorId} className="field-error" role="alert">
                  {joinError}
                </p>
              )}
            </form>
          </section>
        </div>
      </main>

      <footer className="landing__footer">
        <p>
          Rooms are ephemeral: empty meetings expire automatically. Media is sent directly between
          participants, never through the server. Browser-to-browser calling works best in small
          groups; there is no fixed participant cap by default.
        </p>
      </footer>
    </div>
  );
}
