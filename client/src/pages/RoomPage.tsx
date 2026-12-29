import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { useCallSession, type UseCallSessionOptions } from "../call/useCallSession";
import { hasLiveTrack } from "../call/media";
import type { ModerationPrompt } from "../call/callSession";
import type { SelfInfo } from "../call/protocol";
import { meetingActionsFromSession, type MeetingActions } from "../components/actions";
import { CallView } from "../components/CallView";
import { EndedScreen } from "../components/EndedScreen";
import { Lobby } from "../components/Lobby";
import { WaitingApproval } from "../components/WaitingApproval";
import { WaitingRoom } from "../components/WaitingRoom";
import { ApiError, apiErrorMessage, getRoom, type RoomInfo } from "../lib/api";
import { getAppName } from "../lib/config";
import { EMPTY_DISPLAY_NAME_MESSAGE } from "../lib/displayName";
import { clearHostToken, loadHostToken } from "../lib/hostToken";
import { roomShareUrl } from "../lib/roomLink";
import { useStartNewMeeting } from "../lib/useStartNewMeeting";
import { Brand } from "./LandingPage";

type EntryPhase =
  | { status: "checking" }
  | { status: "not-found" }
  | { status: "full"; maxParticipants: number | null }
  | { status: "locked" }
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
 * (waiting-approval / waiting / calling) → ended screen. The non-React
 * `CallSession` owns media, signaling, and every peer link; this page maps its
 * snapshot to screens and forwards moderation/chat commands.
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
  const actions = useMemo<MeetingActions | null>(
    () => (session !== null ? meetingActionsFromSession(session) : null),
    [session],
  );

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
        if (room.full) {
          setEntry({
            roomId,
            attempt,
            phase: { status: "full", maxParticipants: room.maxParticipants },
          });
          return;
        }
        // The host token bypasses the lock and the waiting room (never the
        // optional capacity), so a locked room is only an early stop for guests.
        if (room.locked && loadHostToken(roomId) === null) {
          setEntry({ roomId, attempt, phase: { status: "locked" } });
          return;
        }
        setEntry({ roomId, attempt, phase: { status: "available", room } });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        if (error instanceof ApiError && (error.code === "room-not-found" || error.status === 404)) {
          clearHostToken(roomId);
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
    if (rejection === null || roomId === undefined) return;
    if (rejection.code === "room-full") {
      stop();
      setEntry({ roomId, attempt, phase: { status: "full", maxParticipants: null } });
      return;
    }
    if (rejection.code === "room-not-found") {
      stop();
      clearHostToken(roomId);
      setEntry({ roomId, attempt, phase: { status: "not-found" } });
      return;
    }
    if (rejection.code === "room-locked") {
      stop();
      clearHostToken(roomId);
      setEntry({ roomId, attempt, phase: { status: "locked" } });
      return;
    }
    // invalid-name should be caught by lobby validation; recover to a fresh lobby.
    stop();
    setLobbyError(rejection.message || EMPTY_DISPLAY_NAME_MESSAGE);
    setAttempt((value) => value + 1);
  }, [rejection, roomId, attempt, stop]);

  // The room was deleted by End Meeting for everyone: its host token is dead.
  const endedReason = snapshot?.phase === "ended" ? snapshot.endedReason : null;
  useEffect(() => {
    if (endedReason === "meeting-ended" && roomId !== undefined) {
      clearHostToken(roomId);
    }
  }, [endedReason, roomId]);

  const handleLobbyJoin = useCallback(
    (displayName: string, localStream: MediaStream | null) => {
      if (roomId === undefined || roomId === "") return;
      setLobbyError(null);
      // Read at join time: the token was stored by "New meeting" before navigating.
      start({ roomId, displayName, localStream, hostToken: loadHostToken(roomId) });
    },
    [roomId, start],
  );

  const handleRejoin = useCallback(() => {
    setLobbyError(null);
    stop();
    setAttempt((value) => value + 1);
  }, [stop]);

  let content: ReactNode;

  if (session !== null && snapshot !== null && actions !== null) {
    if (rejection !== null) {
      // One render before the rejection effect swaps in the entry state.
      if (rejection.code === "room-full") content = <FullScreen maxParticipants={null} />;
      else if (rejection.code === "room-not-found") content = <NotFoundScreen />;
      else if (rejection.code === "room-locked") content = <LockedScreen />;
      else content = <CheckingScreen />;
    } else if (snapshot.phase === "joining") {
      content = <JoiningScreen />;
    } else if (snapshot.phase === "waiting-approval") {
      content = (
        <WaitingApproval
          selfName={snapshot.self?.name ?? ""}
          localStream={snapshot.localStream}
          mediaState={snapshot.mediaState}
          onLeave={actions.onLeave}
        />
      );
    } else if (snapshot.phase === "waiting" || snapshot.phase === "calling") {
      const self: SelfInfo = snapshot.self ?? {
        id: "self",
        name: "",
        role: "participant",
      };
      content = (
        <AdmittedView
          roomId={roomId ?? ""}
          self={self}
          snapshot={snapshot}
          actions={actions}
        />
      );
    } else {
      content = (
        <EndedScreen
          reason={snapshot.endedReason ?? "left"}
          message={snapshot.endedMessage}
          onRejoin={handleRejoin}
        />
      );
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
        content = <FullScreen maxParticipants={phase.maxParticipants} />;
        break;
      case "locked":
        content = <LockedScreen />;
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

interface AdmittedViewProps {
  roomId: string;
  self: SelfInfo;
  snapshot: NonNullable<ReturnType<typeof useCallSession>["snapshot"]>;
  actions: MeetingActions;
}

/** Admitted solo waiting room or group call, mapped from one session snapshot. */
function AdmittedView({ roomId, self, snapshot, actions }: AdmittedViewProps) {
  const prompt: ModerationPrompt | null = snapshot.prompt;
  const shared = {
    self,
    selfMediaState: snapshot.mediaState,
    selfAudioLocked: snapshot.audioLocked,
    selfVideoLocked: snapshot.videoLocked,
    selfChatBlocked: snapshot.chatBlocked,
    peers: snapshot.peers,
    settings: snapshot.settings,
    waiting: snapshot.waiting,
    chatMessages: snapshot.chatMessages,
    notice: snapshot.notice,
    prompt,
    actions,
  };

  if (snapshot.peers.length === 0) {
    return (
      <WaitingRoom
        roomUrl={roomShareUrl(roomId)}
        {...shared}
        localStream={snapshot.localStream}
        hasAudio={hasLiveTrack(snapshot.localStream, "audio")}
        hasVideo={hasLiveTrack(snapshot.localStream, "video")}
      />
    );
  }

  return (
    <CallView
      {...shared}
      status={snapshot.status}
      localStream={snapshot.localStream}
      peerStreams={snapshot.peerStreams}
      peerStatuses={snapshot.peerStatuses}
      hasAudio={hasLiveTrack(snapshot.localStream, "audio")}
      hasVideo={hasLiveTrack(snapshot.localStream, "video")}
    />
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

function FullScreen({ maxParticipants }: { maxParticipants: number | null }) {
  const { starting, error, startNewMeeting } = useStartNewMeeting();
  return (
    <section className="stage__panel" aria-labelledby="room-state-title">
      <p className="eyebrow">At capacity</p>
      <h1 id="room-state-title">Meeting is full</h1>
      <p className="muted">
        {maxParticipants !== null
          ? `This meeting has reached its limit of ${maxParticipants} participants. Try again once someone leaves, or start a new meeting of your own.`
          : "This meeting has reached its participant limit. Try again once someone leaves, or start a new meeting of your own."}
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

function LockedScreen() {
  const { starting, error, startNewMeeting } = useStartNewMeeting();
  return (
    <section className="stage__panel" aria-labelledby="room-state-title">
      <p className="eyebrow">Locked</p>
      <h1 id="room-state-title">Meeting is locked</h1>
      <p className="muted">
        This meeting is locked, so new guests can&rsquo;t join right now. Ask the host to unlock
        it, or start a new meeting of your own.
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
