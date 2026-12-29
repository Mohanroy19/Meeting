import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { apiErrorMessage, createRoom } from "./api";
import { roomPath } from "./roomLink";

export interface StartNewMeeting {
  /** True while the room-creation request is in flight. */
  starting: boolean;
  /** Message from a failed attempt, or null. */
  error: string | null;
  /** Create a room and navigate to its page. Safe to call twice (ignored while pending). */
  startNewMeeting: () => Promise<void>;
}

/**
 * Shared "New meeting" action used on the landing page and the not-found
 * screen: POST /api/rooms, then navigate to `/room/<roomId>`.
 */
export function useStartNewMeeting(): StartNewMeeting {
  const navigate = useNavigate();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const startNewMeeting = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setStarting(true);
    setError(null);
    try {
      const { roomId } = await createRoom();
      if (!mounted.current) return;
      navigate(roomPath(roomId));
    } catch (caught) {
      if (!mounted.current) return;
      setError(apiErrorMessage(caught, "Could not start a meeting right now. Please try again."));
    } finally {
      inFlight.current = false;
      if (mounted.current) setStarting(false);
    }
  }, [navigate]);

  return { starting, error, startNewMeeting };
}
