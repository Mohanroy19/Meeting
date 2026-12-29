import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { CallSession, type CallSessionOptions, type SessionSnapshot } from "./callSession";

export interface StartCallOptions {
  roomId: string;
  displayName: string;
  /** Stored host token for this room, or null/undefined for a guest join. */
  hostToken?: string | null;
  /** Stream acquired in the lobby (or null for receive-only). Owned by the session afterwards. */
  localStream: MediaStream | null;
}

export interface UseCallSessionOptions {
  /** Test seam: build the session with fake signaling/media instead of the real CallSession. */
  createSession?: (options: CallSessionOptions) => CallSession;
}

export interface UseCallSessionResult {
  /** Active session, or null before the first start / after stop. */
  session: CallSession | null;
  /** Latest snapshot of the active session, or null. */
  snapshot: SessionSnapshot | null;
  /** Create a session for the given room/name/stream (disposes any previous one). */
  start: (options: StartCallOptions) => CallSession;
  /** Dispose the active session and return to the "no session" state (Rejoin flow). */
  stop: () => void;
}

function defaultCreateSession(options: CallSessionOptions): CallSession {
  return new CallSession(options);
}

const NOOP_UNSUBSCRIBE = (): void => {};

/**
 * Bind a `CallSession` to React: the non-React session owns the WebSocket,
 * media, and timers; this hook exposes its immutable snapshot through
 * `useSyncExternalStore`, starts it from the lobby, and disposes it on unmount.
 */
export function useCallSession(options: UseCallSessionOptions = {}): UseCallSessionResult {
  const createSessionRef = useRef(options.createSession ?? defaultCreateSession);
  createSessionRef.current = options.createSession ?? defaultCreateSession;

  const [session, setSession] = useState<CallSession | null>(null);
  const activeRef = useRef<CallSession | null>(null);

  // Dispose whatever is active when the component unmounts.
  useEffect(() => {
    return () => {
      const active = activeRef.current;
      activeRef.current = null;
      active?.dispose();
    };
  }, []);

  const start = useCallback((startOptions: StartCallOptions): CallSession => {
    const previous = activeRef.current;
    if (previous !== null) {
      activeRef.current = null;
      previous.dispose();
    }
    const next = createSessionRef.current({
      roomId: startOptions.roomId,
      displayName: startOptions.displayName,
      hostToken: startOptions.hostToken ?? null,
      localStream: startOptions.localStream,
    });
    activeRef.current = next;
    setSession(next);
    return next;
  }, []);

  const stop = useCallback(() => {
    const active = activeRef.current;
    activeRef.current = null;
    if (active !== null) active.dispose();
    setSession(null);
  }, []);

  const subscribe = useCallback(
    (onStoreChange: () => void): (() => void) => {
      if (session === null) return NOOP_UNSUBSCRIBE;
      return session.subscribe(() => {
        // Ignore late notifications from a session that has been replaced or stopped.
        if (activeRef.current === session) onStoreChange();
      });
    },
    [session],
  );

  const getSnapshot = useCallback((): SessionSnapshot | null => {
    return session === null ? null : session.getSnapshot();
  }, [session]);

  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  return { session, snapshot, start, stop };
}
