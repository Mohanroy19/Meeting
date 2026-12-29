import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { CallSession, CallSessionOptions, SessionSnapshot } from "../src/call/callSession";
import { useCallSession, type UseCallSessionOptions } from "../src/call/useCallSession";
import { FakeMediaStream, FakeMediaStreamTrack } from "./fakes/webrtc";

const ROOM_ID = "AbCdEfGhIjKlMnOpQrStUv";

function baseSnapshot(): SessionSnapshot {
  return {
    phase: "joining",
    status: "connecting",
    self: null,
    peers: [],
    peerStreams: {},
    peerStatuses: {},
    localStream: null,
    mediaState: { audioEnabled: false, videoEnabled: false },
    settings: { locked: false, waitingRoomEnabled: false, chatEnabled: true },
    waiting: [],
    chatMessages: [],
    notice: null,
    prompt: null,
    audioLocked: false,
    videoLocked: false,
    chatBlocked: false,
    rejection: null,
    endedReason: null,
    endedMessage: null,
  };
}

class FakeSession {
  readonly options: CallSessionOptions;
  snapshot: SessionSnapshot = baseSnapshot();
  readonly listeners = new Set<(snapshot: SessionSnapshot) => void>();
  disposeCalls = 0;

  constructor(options: CallSessionOptions) {
    this.options = options;
  }

  getSnapshot = (): SessionSnapshot => this.snapshot;

  subscribe = (listener: (snapshot: SessionSnapshot) => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  dispose = (): void => {
    this.disposeCalls += 1;
    this.listeners.clear();
  };

  emit(patch: Partial<SessionSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of [...this.listeners]) listener(this.snapshot);
  }
}

type CreateSession = NonNullable<UseCallSessionOptions["createSession"]>;

function setup(factory?: (options: CallSessionOptions, fake: FakeSession) => void) {
  const created: FakeSession[] = [];
  const createSession: CreateSession = (options) => {
    const fake = new FakeSession(options);
    factory?.(options, fake);
    created.push(fake);
    return fake as unknown as CallSession;
  };
  const hook = renderHook(() => useCallSession({ createSession }));
  return { ...hook, created };
}

function localStream(): MediaStream {
  return new FakeMediaStream([new FakeMediaStreamTrack("audio")]) as unknown as MediaStream;
}

describe("useCallSession", () => {
  it("exposes no session or snapshot before start", () => {
    const { result, created } = setup();

    expect(result.current.session).toBeNull();
    expect(result.current.snapshot).toBeNull();
    expect(created).toEqual([]);
  });

  it("start builds a CallSession with the room, display name, and local stream, and exposes its snapshot", () => {
    const { result, created } = setup();
    const stream = localStream();
    let returned: CallSession | null = null;

    act(() => {
      returned = result.current.start({ roomId: ROOM_ID, displayName: "Ada", localStream: stream });
    });

    expect(created).toHaveLength(1);
    const fake = created[0];
    expect(fake.options).toEqual({
      roomId: ROOM_ID,
      displayName: "Ada",
      hostToken: null,
      localStream: stream,
    });
    expect(returned).toBe(fake);
    expect(result.current.session).toBe(fake);
    expect(result.current.snapshot).toEqual(fake.snapshot);
    expect(fake.listeners.size).toBe(1);
  });

  it("re-renders with each snapshot emitted by the active session", () => {
    const { result, created } = setup();
    act(() => {
      result.current.start({ roomId: ROOM_ID, displayName: "Ada", localStream: null });
    });
    const fake = created[0];

    act(() => {
      fake.emit({ phase: "waiting", self: { id: "p1", name: "Ada", role: "host" }, notice: null });
    });
    expect(result.current.snapshot?.phase).toBe("waiting");
    expect(result.current.snapshot?.self).toEqual({ id: "p1", name: "Ada", role: "host" });

    act(() => {
      fake.emit({
        phase: "calling",
        status: "connected",
        peers: [
          {
            id: "p2",
            name: "Grace",
            role: "participant",
            mediaState: { audioEnabled: true, videoEnabled: true },
            audioLocked: false,
            videoLocked: false,
            chatBlocked: false,
          },
        ],
      });
    });
    expect(result.current.snapshot).toMatchObject({
      phase: "calling",
      status: "connected",
      peers: [{ id: "p2", name: "Grace" }],
    });

    act(() => {
      fake.emit({ mediaState: { audioEnabled: false, videoEnabled: true } });
    });
    expect(result.current.snapshot?.mediaState).toEqual({ audioEnabled: false, videoEnabled: true });

    act(() => {
      fake.emit({ phase: "ended", endedReason: "kicked", localStream: null, peerStreams: {} });
    });
    expect(result.current.snapshot).toMatchObject({ phase: "ended", endedReason: "kicked" });
  });

  it("passes the host token through to the session when starting", () => {
    const { result, created } = setup();

    act(() => {
      result.current.start({
        roomId: ROOM_ID,
        displayName: "Ada",
        hostToken: "host-secret",
        localStream: null,
      });
    });

    expect(created[0].options.hostToken).toBe("host-secret");
  });

  it("picks up a snapshot change that happened before React subscribed", () => {
    const { result } = setup((_options, fake) => {
      // Simulate a server response arriving immediately after construction.
      fake.emit({ phase: "waiting", self: { id: "p1", name: "Ada", role: "host" } });
    });

    act(() => {
      result.current.start({ roomId: ROOM_ID, displayName: "Ada", localStream: null });
    });

    expect(result.current.snapshot?.phase).toBe("waiting");
    expect(result.current.snapshot?.self).toEqual({ id: "p1", name: "Ada", role: "host" });
  });

  it("stop disposes the session, unsubscribes, and clears session and snapshot", () => {
    const { result, created } = setup();
    act(() => {
      result.current.start({ roomId: ROOM_ID, displayName: "Ada", localStream: null });
    });
    const fake = created[0];

    act(() => {
      result.current.stop();
    });

    expect(fake.disposeCalls).toBe(1);
    expect(fake.listeners.size).toBe(0);
    expect(result.current.session).toBeNull();
    expect(result.current.snapshot).toBeNull();

    // Calling stop again is harmless.
    act(() => {
      result.current.stop();
    });
    expect(fake.disposeCalls).toBe(1);
  });

  it("disposes the active session on unmount and ignores later emissions", () => {
    const { result, created, unmount } = setup();
    act(() => {
      result.current.start({ roomId: ROOM_ID, displayName: "Ada", localStream: null });
    });
    const fake = created[0];

    unmount();

    expect(fake.disposeCalls).toBe(1);
    expect(fake.listeners.size).toBe(0);
    expect(() => fake.emit({ status: "connected" })).not.toThrow();
  });

  it("does nothing on unmount when no session was started", () => {
    const { unmount, created } = setup();
    expect(() => unmount()).not.toThrow();
    expect(created).toEqual([]);
  });

  it("starting again (Rejoin) disposes the previous session and follows only the new one", () => {
    const { result, created } = setup();
    const stream1 = localStream();
    const stream2 = localStream();

    act(() => {
      result.current.start({ roomId: ROOM_ID, displayName: "Ada", localStream: stream1 });
    });
    const first = created[0];

    act(() => {
      result.current.start({ roomId: ROOM_ID, displayName: "Ada", localStream: stream2 });
    });
    const second = created[1];

    expect(first.disposeCalls).toBe(1);
    expect(second.disposeCalls).toBe(0);
    expect(first.listeners.size).toBe(0);
    expect(second.listeners.size).toBe(1);
    expect(result.current.session).toBe(second);
    expect(result.current.snapshot).toEqual(second.snapshot);
    expect(second.options.localStream).toBe(stream2);

    act(() => {
      second.emit({ phase: "waiting", self: { id: "p9", name: "Ada", role: "host" } });
    });
    expect(result.current.snapshot?.phase).toBe("waiting");

    // The replaced session can no longer affect the hook.
    first.emit({ phase: "ended", endedReason: "left" });
    expect(result.current.session).toBe(second);
    expect(result.current.snapshot?.phase).toBe("waiting");

    act(() => {
      result.current.stop();
    });
    expect(first.disposeCalls).toBe(1);
    expect(second.disposeCalls).toBe(1);
    expect(result.current.snapshot).toBeNull();
  });

  it("keeps start and stop identities stable across re-renders and after state changes", () => {
    const { result, rerender } = setup();
    const firstStart = result.current.start;
    const firstStop = result.current.stop;

    rerender();
    expect(result.current.start).toBe(firstStart);
    expect(result.current.stop).toBe(firstStop);

    act(() => {
      result.current.start({ roomId: ROOM_ID, displayName: "Ada", localStream: null });
    });
    expect(result.current.start).toBe(firstStart);
    expect(result.current.stop).toBe(firstStop);
  });
});
