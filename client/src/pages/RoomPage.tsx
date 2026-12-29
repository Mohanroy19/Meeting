import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { useCallSession, type UseCallSessionOptions } from "../call/useCallSession";
import { hasLiveTrack } from "../call/media";
import { CallView } from "../components/CallView";
import { EndedScreen } from "../components/EndedScreen";
import { Lobby } from "../components/Lobby";
import { WaitingRoom } from "../components/WaitingRoom";
import { ApiError, apiErrorMessage, getRoom, type RoomInfo } from "../lib/api";
import { getAppName } from "../lib/config";
import { EMPTY_DISPLAY_NAME_MESSAGE } from "../lib/displayName";
import { roomShareUrl } from "../lib/roomLink";
import { useStartNewMeeting } from "../lib/useStartNewMeeting";
import { Brand } from "./LandingPage";

type EntryPhase =
  | { status: "checking" }
  | { status: "not-found" }
  | { status: "full" }
  | { status: "unreachable"; message: string }
  | { status: "available"; room: RoomInfo };

interface EntryState {
  roomId: string | undefined;
  /** Which room-check attempt produced this phase (guards against stale lobby renders). */
  attempt: number;
  phase: EntryPhase;
}

const CHECKING: EntryPhase = { status: "checking" };

export interface RoomPageProps {
  /** Test seam forwarded to `useCallSession` (real `CallSession` by default). */
  createSession?: UseCallSessionOptions["createSession"];
}

/**
 * Room page: REST check → lobby (name, preview, invite link) → live session
 * (waiting / calling) → ended screen. The non-React `CallSession` owns media,
 * signaling, and the peer connection; this page maps its snapshot to screens.
 */
export default function RoomPage({ createSession }: RoomPageProps = {}) {
  const { roomId } = useParams<{ roomId: string }>();
  const [entry, setEntry] = useState<EntryState>({ roomId, attempt: 0, phase: CHECKING });
  const [attempt, setAttempt] = useState(0);
  const [lobbyError, setLobbyError] = useState<string | null>(null);
  const { session: rawSession, snapshot: rawSnapshot, start, stop } = useCallSession({
    createSession,
  });

  // Ignore a session that belongs to a previous room while navigation settles.
  const session = rawSession !== null && rawSession.roomId === roomId ? rawSession : null;
  const snapshot = session !== null && rawSnapshot !== null ? rawSnapshot : null;
  const rejection = snapshot?.rejection ?? null;

  // While a re-check of the same room is pending (or after a session ends and
  // Rejoin bumps the attempt), show the spinner immediately instead of briefly
  // re-mounting the old lobby.
  const phase: EntryPhase =
    entry.roomId === roomId && entry.attempt === attempt ? entry.phase : CHECKING;

  useEffect(() => {
    let cancelled = false;
    // Starting a check (mount, room change, Rejoin, Retry) always disposes any
    // previous session so fresh lobby media is acquired and no socket lingers.
    stop();

    if (roomId === undefined || roomId === "") {
      setEntry({ roomId, attempt, phase: { status: "not-found" } });
      return () => {
        cancelled = true;
      };
    }

    setEntry({ roomId, attempt, phase: CHECKING });
    getRoom(roomId)
      .then((room) => {
        if (cancelled) return;
        setEntry({
          roomId,
          attempt,
          phase: room.full ? { status: "full" } : { status: "available", room },
        });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        if (error instanceof ApiError && (error.code === "room-not-found" || error.status === 404)) {
          setEntry({ roomId, attempt, phase: { status: "not-found" } });
          return;
        }
        setEntry({
          roomId,
          attempt,
          phase: {
            status: "unreachable",
            message: apiErrorMessage(
              error,
              "Could not check this meeting right now. Please try again.",
            ),
          },
        });
      });

    return () => {
      cancelled = true;
    };
  }, [roomId, attempt, stop]);

  // A different room starts with a clean error state.
  useEffect(() => {
    setLobbyError(null);
  }, [roomId]);

  // Turn join rejections into page states: the server's answer is authoritative.
  useEffect(() => {
    if (rejection === null) return;
    if (rejection.code === "room-full") {
      stop();
      setEntry({ roomId, attempt, phase: { status: "full" } });
      return;
    }
    if (rejection.code === "room-not-found") {
      stop();
      setEntry({ roomId, attempt, phase: { status: "not-found" } });
      return;
    }
    // invalid-name should be caught by lobby validation; recover to a fresh lobby.
    stop();
    setLobbyError(rejection.message || EMPTY_DISPLAY_NAME_MESSAGE);
    setAttempt((value) => value + 1);
  }, [rejection, roomId, attempt, stop]);

  const handleLobbyJoin = useCallback(
    (displayName: string, localStream: MediaStream | null) => {
      if (roomId === undefined || roomId === "") return;
      setLobbyError(null);
      start({ roomId, displayName, localStream });
    },
    [roomId, start],
  );

  const handleRejoin = useCallback(() => {
    setLobbyError(null);
    stop();
    setAttempt((value) => value + 1);
  }, [stop]);

  let content: ReactNode;

  if (session !== null && snapshot !== null) {
    if (rejection !== null) {
      // One render before the rejection effect swaps in the entry state.
      if (rejection.code === "room-full") content = <FullScreen />;
      else if (rejection.code === "room-not-found") content = <NotFoundScreen />;
      else content = <CheckingScreen />;
    } else if (snapshot.phase === "joining") {
      content = <JoiningScreen />;
    } else if (snapshot.phase === "waiting") {
      content = (
        <WaitingRoom
          roomUrl={roomShareUrl(roomId ?? "")}
          selfName={snapshot.self?.name ?? ""}
          localStream={snapshot.localStream}
          mediaState={snapshot.mediaState}
          hasAudio={hasLiveTrack(snapshot.localStream, "audio")}
          hasVideo={hasLiveTrack(snapshot.localStream, "video")}
          notice={snapshot.notice}
          onDismissNotice={() => session.dismissNotice()}
          onToggleAudio={() => session.toggleAudio()}
          onToggleVideo={() => session.toggleVideo()}
          onLeave={() => session.leave()}
        />
      );
    } else if (snapshot.phase === "calling" && snapshot.peer !== null) {
      content = (
        <CallView
          selfName={snapshot.self?.name ?? ""}
          peerName={snapshot.peer.name}
          status={snapshot.status}
          localStream={snapshot.localStream}
          remoteStream={snapshot.remoteStream}
          localMediaState={snapshot.mediaState}
          peerMediaState={snapshot.peer.mediaState}
          hasAudio={hasLiveTrack(snapshot.localStream, "audio")}
          hasVideo={hasLiveTrack(snapshot.localStream, "video")}
          onToggleAudio={() => session.toggleAudio()}
          onToggleVideo={() => session.toggleVideo()}
          onRetry={() => session.retry()}
          onLeave={() => session.leave()}
        />
      );
    } else if (snapshot.phase === "calling") {
      content = <JoiningScreen />;
    } else {
      content = <EndedScreen reason={snapshot.endedReason ?? "left"} onRejoin={handleRejoin} />;
    }
  } else {
    switch (phase.status) {
      case "checking":
        content = <CheckingScreen />;
        break;
      case "not-found":
        content = <NotFoundScreen />;
        break;
      case "full":
        content = <FullScreen />;
        break;
      case "unreachable":
        content = (
          <UnreachableScreen
            message={phase.message}
            onRetry={() => setAttempt((value) => value + 1)}
          />
        );
        break;
      case "available":
        content = (
          <Lobby
            roomId={phase.room.roomId}
            error={lobbyError}
            onClearError={() => setLobbyError(null)}
            onJoin={handleLobbyJoin}
          />
        );
        break;
    }
  }

  return (
    <div className="room-page">
      <header className="topbar">
        <Brand name={getAppName()} />
      </header>
      <main className="room-page__main">{content}</main>
    </div>
  );
}

function CheckingScreen() {
  return (
    <section className="stage__panel" role="status">
      <span className="spinner" aria-hidden="true" />
      <h1>Checking meeting…</h1>
      <p className="muted">Hang tight while we look up this room.</p>
    </section>
  );
}

function JoiningScreen() {
  return (
    <section className="stage__panel" role="status">
      <span className="spinner" aria-hidden="true" />
      <h1>Joining meeting…</h1>
      <p className="muted">Connecting you to the room. This only takes a moment.</p>
    </section>
  );
}

function NotFoundScreen() {
  const { starting, error, startNewMeeting } = useStartNewMeeting();
  return (
    <section className="stage__panel" aria-labelledby="room-state-title">
      <p className="eyebrow">Unavailable</p>
      <h1 id="room-state-title">Meeting not found</h1>
      <p className="muted">
        This meeting doesn&rsquo;t exist or has already ended. Double-check the link, or start a
        new meeting of your own.
      </p>
      {error && (
        <p className="banner banner--error" role="alert">
          {error}
        </p>
      )}
      <div className="stage__actions">
        <button
          type="button"
          className="btn btn--primary"
          onClick={() => void startNewMeeting()}
          disabled={starting}
          aria-busy={starting || undefined}
        >
          {starting ? "Creating meeting…" : "New meeting"}
        </button>
        <Link to="/" className="btn btn--secondary">
          Home
        </Link>
      </div>
    </section>
  );
}

function FullScreen() {
  const { starting, error, startNewMeeting } = useStartNewMeeting();
  return (
    <section className="stage__panel" aria-labelledby="room-state-title">
      <p className="eyebrow">Two seats taken</p>
      <h1 id="room-state-title">Meeting is full</h1>
      <p className="muted">
        This meeting already has two participants. Try again once someone leaves, or start a new
        meeting of your own.
      </p>
      {error && (
        <p className="banner banner--error" role="alert">
          {error}
        </p>
      )}
      <div className="stage__actions">
        <Link to="/" className="btn btn--primary">
          Home
        </Link>
        <button
          type="button"
          className="btn btn--secondary"
          onClick={() => void startNewMeeting()}
          disabled={starting}
          aria-busy={starting || undefined}
        >
          {starting ? "Creating meeting…" : "New meeting"}
        </button>
      </div>
    </section>
  );
}

function UnreachableScreen({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <section className="stage__panel" aria-labelledby="room-state-title">
      <p className="eyebrow">Connection problem</p>
      <h1 id="room-state-title">Couldn&rsquo;t check this meeting</h1>
      <p className="banner banner--error" role="alert">
        {message}
      </p>
      <div className="stage__actions">
        <button type="button" className="btn btn--primary" onClick={onRetry}>
          Retry
        </button>
        <Link to="/" className="btn btn--secondary">
          Home
        </Link>
      </div>
    </section>
  );
}
