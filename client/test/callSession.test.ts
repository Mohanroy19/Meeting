import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CallSession,
  FALLBACK_ICE_SERVERS,
  MAX_CHAT_MESSAGES,
  type CallSessionOptions,
  type PeerLinkLike,
  type SignalingLike,
} from "../src/call/callSession";
import type { CallStatus, RecoveryRole } from "../src/call/callState";
import type { PeerLinkOptions } from "../src/call/peerLink";
import type {
  ChatMessage,
  ClientMessage,
  IceCandidateData,
  PeerInfo,
  Role,
  RoomSettings,
  SelfInfo,
  ServerMessage,
  WaitingInfo,
} from "../src/call/protocol";
import type { SignalingCloseInfo, SignalingHandlers } from "../src/call/signaling";
import { FakeMediaStream, FakeMediaStreamTrack, flushMicrotasks } from "./fakes/webrtc";

const ROOM_ID = "AbCdEfGhIjKlMnOpQrStUv";
const ICE_SERVERS: RTCIceServer[] = [{ urls: "stun:stun.example.test" }];

const DEFAULT_SETTINGS: RoomSettings = {
  locked: false,
  waitingRoomEnabled: false,
  chatEnabled: true,
};

function peer(
  id: string,
  name: string,
  role: Role = "participant",
  overrides: Partial<PeerInfo> = {},
): PeerInfo {
  return {
    id,
    name,
    role,
    mediaState: { audioEnabled: true, videoEnabled: true },
    audioLocked: false,
    videoLocked: false,
    chatBlocked: false,
    ...overrides,
  };
}

function self(id = "p1", name = "Ada", role: Role = "host"): SelfInfo {
  return { id, name, role };
}

type ParticipantInput = PeerInfo | SelfInfo;

function toPeer(participant: ParticipantInput): PeerInfo {
  if ("mediaState" in participant) return participant;
  return {
    ...participant,
    mediaState: { audioEnabled: true, videoEnabled: true },
    audioLocked: false,
    videoLocked: false,
    chatBlocked: false,
  };
}

function joined(
  me: SelfInfo,
  participants: ParticipantInput[] = [peer(me.id, me.name, me.role)],
  extras: { settings?: Partial<RoomSettings>; waiting?: WaitingInfo[]; roomId?: string } = {},
): Extract<ServerMessage, { type: "joined" }> {
  return {
    type: "joined",
    roomId: extras.roomId ?? ROOM_ID,
    self: me,
    participants: participants.map(toPeer),
    settings: { ...DEFAULT_SETTINGS, ...extras.settings },
    waiting: extras.waiting ?? [],
  };
}

function roomState(
  me: SelfInfo,
  participants: ParticipantInput[],
  extras: { settings?: Partial<RoomSettings>; waiting?: WaitingInfo[] } = {},
): Extract<ServerMessage, { type: "room-state" }> {
  return {
    type: "room-state",
    self: me,
    participants: participants.map(toPeer),
    settings: { ...DEFAULT_SETTINGS, ...extras.settings },
    waiting: extras.waiting ?? [],
  };
}

class FakeSignaling implements SignalingLike {
  readonly sent: ClientMessage[] = [];
  leaveCalls = 0;

  constructor(readonly handlers: SignalingHandlers) {}

  send(message: ClientMessage): boolean {
    this.sent.push(message);
    return true;
  }

  leave(): void {
    this.leaveCalls += 1;
  }

  emit(message: ServerMessage): void {
    this.handlers.onMessage(message);
  }

  emitClose(info: Partial<SignalingCloseInfo> = {}): void {
    this.handlers.onClose({
      code: info.code ?? 1006,
      reason: info.reason ?? "",
      expected: info.expected ?? false,
    });
  }
}

class FakePeerLink implements PeerLinkLike {
  readonly role: RecoveryRole;
  readonly options: PeerLinkOptions;
  readonly remoteStream: MediaStream;
  status: CallStatus = "connecting";
  isDestroyed = false;
  destroyed = 0;
  retries = 0;
  iceServerUpdates: RTCIceServer[][] = [];
  readonly offers: string[] = [];
  readonly answers: string[] = [];
  readonly candidates: IceCandidateData[] = [];
  restartRequests = 0;

  constructor(options: PeerLinkOptions) {
    this.options = options;
    this.role = options.role;
    this.remoteStream = new FakeMediaStream() as unknown as MediaStream;
  }

  handleOffer(sdp: string): void {
    this.offers.push(sdp);
  }

  handleAnswer(sdp: string): void {
    this.answers.push(sdp);
  }

  addRemoteCandidate(candidate: IceCandidateData): void {
    this.candidates.push(candidate);
  }

  handleRestartRequest(): void {
    this.restartRequests += 1;
  }

  retry(): void {
    this.retries += 1;
  }

  updateIceServers(iceServers: RTCIceServer[]): void {
    this.iceServerUpdates.push(iceServers);
  }

  readonly addedLocalTracks: Array<{ kind: string; track: MediaStreamTrack; stream: MediaStream }> =
    [];

  addLocalTrack(kind: string, track: MediaStreamTrack, stream: MediaStream): void {
    this.addedLocalTracks.push({ kind, track, stream });
  }

  getDiagnostics(): string {
    return "ICE disconnected; local candidates: host 1; remote candidates: srflx 1, relay 0";
  }

  destroy(): void {
    this.destroyed += 1;
    this.isDestroyed = true;
  }

  // --- simulation helpers ---

  sendOffer(sdp: string): void {
    this.options.sendOffer(sdp);
  }

  sendAnswer(sdp: string): void {
    this.options.sendAnswer(sdp);
  }

  sendIce(candidate: IceCandidateData): void {
    this.options.sendIceCandidate(candidate);
  }

  sendRestartRequest(): void {
    this.options.sendRestartRequest();
  }

  setStatus(status: CallStatus): void {
    this.status = status;
    this.options.onStatusChange?.(status);
  }

  addRemoteTrack(kind: "audio" | "video" = "video"): FakeMediaStreamTrack {
    const track = new FakeMediaStreamTrack(kind);
    (this.remoteStream as unknown as FakeMediaStream).addTrack(track);
    this.options.onRemoteStream?.(this.remoteStream);
    return track;
  }
}

interface Harness {
  session: CallSession;
  signaling: FakeSignaling;
  links: FakePeerLink[];
  fetchIceServers: ReturnType<typeof vi.fn<() => Promise<RTCIceServer[]>>>;
  stream: MediaStream;
  audio: FakeMediaStreamTrack;
  video: FakeMediaStreamTrack;
  linkFor(peerId: string): FakePeerLink;
  emit(message: ServerMessage): Promise<void>;
}

function setup(
  options: Partial<CallSessionOptions> & { withTracks?: boolean } = {},
): Harness {
  const audio = new FakeMediaStreamTrack("audio");
  const video = new FakeMediaStreamTrack("video");
  const stream =
    options.withTracks === false
      ? null
      : (new FakeMediaStream([audio, video]) as unknown as MediaStream);
  let signaling!: FakeSignaling;
  const links: FakePeerLink[] = [];
  const fetchIceServers = vi.fn<() => Promise<RTCIceServer[]>>(() =>
    Promise.resolve(ICE_SERVERS),
  );
  const session = new CallSession({
    roomId: ROOM_ID,
    displayName: "Ada",
    localStream: stream,
    createSignaling: (handlers: SignalingHandlers) => {
      signaling = new FakeSignaling(handlers);
      return signaling;
    },
    fetchIceServers,
    createPeerLink: (linkOptions: PeerLinkOptions) => {
      const link = new FakePeerLink(linkOptions);
      links.push(link);
      return link;
    },
    windowTarget: null,
    ...options,
  });
  const linkFor = (peerId: string): FakePeerLink => {
    for (const link of links) {
      if (link.isDestroyed) continue;
      // The send callbacks are target-bound closures; probe the target once.
      link.options.sendOffer("__probe__");
      const probe = signaling.sent.pop();
      if (probe !== undefined && probe.type === "offer" && probe.to === peerId) return link;
    }
    throw new Error(`No live PeerLink for ${peerId}`);
  };
  const emit = async (message: ServerMessage): Promise<void> => {
    signaling.emit(message);
    await flushMicrotasks();
  };
  return {
    session,
    signaling,
    links,
    fetchIceServers,
    stream: stream as MediaStream,
    audio,
    video,
    linkFor,
    emit,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Joining and mesh negotiation
// ---------------------------------------------------------------------------

describe("CallSession: joining", () => {
  it("sends join immediately with the room ID and display name", () => {
    const { signaling, session } = setup();
    expect(signaling.sent).toEqual([{ type: "join", roomId: ROOM_ID, name: "Ada" }]);
    expect(session.getSnapshot().phase).toBe("joining");
    expect(session.getSnapshot().self).toBeNull();
    expect(session.getSnapshot().peers).toEqual([]);
  });

  it("includes the host token when one was provided", () => {
    const { signaling } = setup({ hostToken: "secret-token" });
    expect(signaling.sent).toEqual([
      { type: "join", roomId: ROOM_ID, name: "Ada", hostToken: "secret-token" },
    ]);
  });

  it("joined alone → waiting, stores self role, and sends the initial media-state", async () => {
    const { session, signaling, emit } = setup();
    const me = self("p1", "Ada", "host");
    await emit(joined(me));

    expect(session.getSnapshot()).toMatchObject({
      phase: "waiting",
      status: "connecting",
      self: me,
      peers: [],
      notice: null,
    });
    expect(signaling.sent).toEqual([
      { type: "join", roomId: ROOM_ID, name: "Ada" },
      { type: "media-state", audioEnabled: true, videoEnabled: true },
    ]);
  });

  it("initial media-state reflects audio-only and receive-only lobbies", async () => {
    function sessionWithStream(stream: MediaStream | null): {
      session: CallSession;
      signaling: FakeSignaling;
    } {
      let signaling!: FakeSignaling;
      const session = new CallSession({
        roomId: ROOM_ID,
        displayName: "Ada",
        localStream: stream,
        createSignaling: (handlers) => {
          signaling = new FakeSignaling(handlers);
          return signaling;
        },
        fetchIceServers: () => Promise.resolve(ICE_SERVERS),
        createPeerLink: (o) => new FakePeerLink(o),
        windowTarget: null,
      });
      return { session, signaling };
    }

    const audioTrack = new FakeMediaStreamTrack("audio");
    const audioStream = new FakeMediaStream([audioTrack]) as unknown as MediaStream;
    const audioOnly = sessionWithStream(audioStream);
    audioOnly.signaling.emit(joined(self()));
    await flushMicrotasks();
    expect(audioOnly.signaling.sent.at(-1)).toEqual({
      type: "media-state",
      audioEnabled: true,
      videoEnabled: false,
    });

    const receiveOnly = sessionWithStream(null);
    receiveOnly.signaling.emit(joined(self()));
    await flushMicrotasks();
    expect(receiveOnly.signaling.sent.at(-1)).toEqual({
      type: "media-state",
      audioEnabled: false,
      videoEnabled: false,
    });
  });

  it("joined with existing peers → calling and creates an answerer link per peer", async () => {
    // Self id "p2" is lexicographically larger than "p1" → answerer.
    const harness = setup();
    const me = self("p2", "Ada", "participant");
    const host = peer("p1", "Grace", "host");
    await harness.emit(joined(me, [host, peer("p2", "Ada", "participant")]));

    expect(harness.session.getSnapshot().phase).toBe("calling");
    expect(harness.session.getSnapshot().peers).toEqual([host]);
    expect(harness.links).toHaveLength(1);
    expect(harness.links[0].role).toBe("answerer");
    expect(harness.links[0].options.iceServers).toEqual(ICE_SERVERS);
    expect(harness.links[0].options.localStream).toBe(harness.stream);
    expect(harness.fetchIceServers).toHaveBeenCalledTimes(1);

    await harness.emit({ type: "offer", from: "p1", sdp: "v=0 offer" });
    expect(harness.links[0].offers).toEqual(["v=0 offer"]);

    harness.links[0].sendAnswer("v=0 answer");
    expect(harness.signaling.sent.at(-1)).toEqual({
      type: "answer",
      to: "p1",
      sdp: "v=0 answer",
    });
  });

  it("ignores duplicate joined messages", async () => {
    const harness = setup();
    await harness.emit(joined(self()));
    const before = harness.signaling.sent.length;
    await harness.emit(joined(self(), [peer("p1", "Ada", "host"), peer("p2", "Grace")]));
    expect(harness.session.getSnapshot().peers).toEqual([]);
    expect(harness.links).toHaveLength(0);
    expect(harness.signaling.sent).toHaveLength(before);
  });

  it("uses fallback ICE servers when the fetch fails, and leaves them uncached", async () => {
    const harness = setup();
    harness.fetchIceServers.mockRejectedValueOnce(new Error("offline"));
    await harness.emit(joined(self(), [peer("p1", "Ada", "host"), peer("p2", "Grace")]));
    expect(harness.links).toHaveLength(1);
    expect(harness.links[0].options.iceServers).toEqual(FALLBACK_ICE_SERVERS);

    // A later link retries the fetch (failure was not cached).
    await harness.emit(
      roomState(self(), [
        peer("p1", "Ada", "host"),
        peer("p2", "Grace"),
        peer("p3", "Linus"),
      ]),
    );
    expect(harness.fetchIceServers).toHaveBeenCalledTimes(2);
    expect(harness.links[1].options.iceServers).toEqual(ICE_SERVERS);
  });
});

// ---------------------------------------------------------------------------
// Mesh sync
// ---------------------------------------------------------------------------

describe("CallSession: mesh peers", () => {
  it("creates one linked peer per remote participant with lexicographic initiator roles", async () => {
    // Self "p2": initiator over "p3" (p2 < p3), answerer under "p1" (p1 < p2).
    const harness = setup();
    const me = self("p2", "Ada", "host");
    const p1 = peer("p1", "Grace");
    const p3 = peer("p3", "Linus");
    await harness.emit(joined(me, [p1, peer("p2", "Ada", "host"), p3]));

    expect(harness.links).toHaveLength(2);
    expect(harness.linkFor("p1").role).toBe("answerer");
    expect(harness.linkFor("p3").role).toBe("initiator");

    // Target-bound callbacks.
    const link = harness.linkFor("p3");
    link.sendOffer("v=0 offer");
    link.sendIce({ candidate: "c1", sdpMid: "0", sdpMLineIndex: 0 });
    link.sendRestartRequest();
    expect(harness.signaling.sent.slice(-3)).toEqual([
      { type: "offer", to: "p3", sdp: "v=0 offer" },
      {
        type: "ice-candidate",
        to: "p3",
        candidate: { candidate: "c1", sdpMid: "0", sdpMLineIndex: 0 },
      },
      { type: "restart-request", to: "p3" },
    ]);
  });

  it("a three-party call tracks per-peer streams and statuses and aggregates status", async () => {
    const harness = setup();
    const me = self("p1", "Ada", "host");
    const grace = peer("p2", "Grace");
    const linus = peer("p3", "Linus");
    await harness.emit(joined(me, [me, grace, linus]));
    const g = harness.linkFor("p2");
    const l = harness.linkFor("p3");

    expect(harness.session.getSnapshot().status).toBe("connecting");

    g.setStatus("connected");
    expect(harness.session.getSnapshot().status).toBe("connecting");
    expect(harness.session.getSnapshot().peerStatuses).toEqual({
      p2: "connected",
      p3: "connecting",
    });

    l.setStatus("connected");
    expect(harness.session.getSnapshot().status).toBe("connected");

    g.setStatus("interrupted");
    expect(harness.session.getSnapshot().status).toBe("interrupted");

    // One lost but not all lost is still interrupted (not the full lost overlay).
    g.setStatus("lost");
    l.setStatus("connected");
    expect(harness.session.getSnapshot().status).toBe("interrupted");

    l.setStatus("lost");
    expect(harness.session.getSnapshot().status).toBe("lost");

    // The lost notice carries the link's ICE diagnostics for troubleshooting.
    expect(harness.session.getSnapshot().notice).toContain("Connection to Linus was lost");
    expect(harness.session.getSnapshot().notice).toContain("ICE disconnected");

    // Remote streams are tracked per peer id.
    expect(harness.session.getSnapshot().peerStreams.p2).toBe(g.remoteStream);
    expect(harness.session.getSnapshot().peerStreams.p3).toBe(l.remoteStream);
  });

  it("retry() retries only non-connected links", async () => {
    const harness = setup();
    await harness.emit(joined(self(), [self(), peer("p2", "Grace"), peer("p3", "Linus")]));
    const g = harness.linkFor("p2");
    const l = harness.linkFor("p3");
    g.setStatus("connected");
    l.setStatus("lost");

    harness.session.retry();

    expect(g.retries).toBe(0);
    expect(l.retries).toBe(1);
    expect(harness.fetchIceServers).toHaveBeenCalledTimes(1);
  });

  it("retry() re-fetches ICE servers when the initial fetch failed and applies them", async () => {
    const harness = setup();
    harness.fetchIceServers.mockRejectedValueOnce(new Error("offline"));
    await harness.emit(joined(self(), [self(), peer("p2", "Grace")]));
    const link = harness.linkFor("p2");
    link.setStatus("lost");

    harness.session.retry();
    await flushMicrotasks();

    expect(harness.fetchIceServers).toHaveBeenCalledTimes(2);
    expect(link.iceServerUpdates).toEqual([ICE_SERVERS]);
    expect(link.retries).toBe(1);
  });

  it("does not block link creation on a slow ICE-server fetch; applies the real list when it lands", async () => {
    vi.useFakeTimers();
    try {
      const harness = setup();
      let resolveFetch!: (servers: RTCIceServer[]) => void;
      harness.fetchIceServers.mockImplementationOnce(
        () =>
          new Promise<RTCIceServer[]>((resolve) => {
            resolveFetch = resolve;
          }),
      );
      await harness.emit(joined(self(), [self(), peer("p2", "Grace")]));
      expect(harness.links).toHaveLength(0);

      await vi.advanceTimersByTimeAsync(3_000);
      await flushMicrotasks();
      const link = harness.linkFor("p2");
      expect(link.options.iceServers).toEqual(FALLBACK_ICE_SERVERS);
      expect(link.iceServerUpdates).toEqual([]);

      resolveFetch(ICE_SERVERS);
      await flushMicrotasks();
      expect(link.iceServerUpdates).toEqual([ICE_SERVERS]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a newcomer creates a fresh link for that peer while existing links stay intact", async () => {
    const harness = setup();
    const me = self("p1", "Ada", "host");
    const grace = peer("p2", "Grace");
    await harness.emit(joined(me, [me, grace]));
    const graceLink = harness.linkFor("p2");
    graceLink.setStatus("connected");

    await harness.emit(roomState(me, [me, grace, peer("p3", "Linus")]));

    expect(harness.links).toHaveLength(2);
    expect(harness.linkFor("p2")).toBe(graceLink);
    expect(graceLink.destroyed).toBe(0);
    expect(harness.linkFor("p3").role).toBe("initiator");
    expect(harness.session.getSnapshot().peers.map((p) => p.id)).toEqual(["p2", "p3"]);
    expect(harness.session.getSnapshot().notice).toBe("Linus joined the meeting");
  });

  it("a departing peer destroys only that link and drops its stream/status", async () => {
    const harness = setup();
    const me = self("p1", "Ada", "host");
    const grace = peer("p2", "Grace");
    const linus = peer("p3", "Linus");
    await harness.emit(joined(me, [me, grace, linus]));
    const g = harness.linkFor("p2");
    const l = harness.linkFor("p3");
    g.setStatus("connected");
    l.setStatus("connected");

    await harness.emit(roomState(me, [me, linus]));

    expect(g.destroyed).toBe(1);
    expect(l.destroyed).toBe(0);
    const snap = harness.session.getSnapshot();
    expect(snap.peers.map((p) => p.id)).toEqual(["p3"]);
    expect(snap.peerStreams.p2).toBeUndefined();
    expect(snap.peerStreams.p3).toBe(l.remoteStream);
    expect(snap.peerStatuses.p2).toBeUndefined();
    expect(snap.status).toBe("connected");
    expect(snap.notice).toBe("Grace left the meeting");

    // Late callbacks from the destroyed link are ignored.
    g.setStatus("lost");
    g.addRemoteTrack();
    expect(harness.session.getSnapshot().peerStreams.p2).toBeUndefined();
    expect(harness.session.getSnapshot().status).toBe("connected");
  });

  it("drops signals from non-peers and ignores signals for a peer whose link was removed", async () => {
    const harness = setup();
    const me = self("p1", "Ada", "host");
    await harness.emit(joined(me, [me, peer("p2", "Grace")]));
    const link = harness.linkFor("p2");

    await harness.emit({ type: "offer", from: "stranger", sdp: "v=0 bad" });
    await harness.emit({ type: "ice-candidate", from: "stranger", candidate: { candidate: "x", sdpMid: null, sdpMLineIndex: null } });
    expect(link.offers).toEqual([]);
    expect(link.candidates).toEqual([]);

    link.setStatus("connected");
    await harness.emit(roomState(me, [me]));
    await harness.emit({ type: "offer", from: "p2", sdp: "v=0 late" });
    expect(link.offers).toEqual([]);
  });

  it("destroys stale async link setup when the peer leaves before ICE servers resolve", async () => {
    let resolveIce!: (servers: RTCIceServer[]) => void;
    const harness = setup();
    harness.fetchIceServers.mockImplementationOnce(
      () =>
        new Promise<RTCIceServer[]>((resolve) => {
          resolveIce = resolve;
        }),
    );
    const me = self("p1", "Ada", "host");
    await harness.emit(joined(me, [me, peer("p2", "Grace")]));
    expect(harness.links).toHaveLength(0);

    await harness.emit(roomState(me, [me]));
    resolveIce(ICE_SERVERS);
    await flushMicrotasks();
    expect(harness.links).toHaveLength(0);
    expect(harness.session.getSnapshot().peers).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Room state, roles, settings, waiting room
// ---------------------------------------------------------------------------

describe("CallSession: room state sync", () => {
  it("announces role changes, setting changes, and host transfers", async () => {
    const harness = setup();
    const me = self("p1", "Ada", "host");
    const grace = peer("p2", "Grace");
    await harness.emit(joined(me, [me, grace]));
    harness.linkFor("p2").setStatus("connected");

    // Promote Grace → notice names the peer.
    await harness.emit(
      roomState(me, [me, peer("p2", "Grace", "co-host")]),
    );
    expect(harness.session.getSnapshot().notice).toBe("Grace is now a co-host");
    expect(harness.session.getSnapshot().peers[0].role).toBe("co-host");

    // Host transferred to Grace.
    const hostGrace = peer("p2", "Grace", "host");
    const cohostMe = self("p1", "Ada", "co-host");
    await harness.emit(roomState(cohostMe, [cohostMe, hostGrace]));
    expect(harness.session.getSnapshot().self).toEqual(cohostMe);
    expect(harness.session.getSnapshot().notice).toBe("Grace is now the host");

    // Settings changes.
    await harness.emit(
      roomState(cohostMe, [cohostMe, hostGrace], { settings: { locked: true } }),
    );
    expect(harness.session.getSnapshot().settings.locked).toBe(true);
    expect(harness.session.getSnapshot().notice).toBe("Meeting locked");

    await harness.emit(
      roomState(cohostMe, [cohostMe, hostGrace], {
        settings: { locked: true, waitingRoomEnabled: true },
      }),
    );
    expect(harness.session.getSnapshot().notice).toBe("Waiting room enabled");

    await harness.emit(
      roomState(cohostMe, [cohostMe, hostGrace], {
        settings: { locked: true, waitingRoomEnabled: true, chatEnabled: false },
      }),
    );
    expect(harness.session.getSnapshot().settings.chatEnabled).toBe(false);
    expect(harness.session.getSnapshot().notice).toBe("Chat disabled");
  });

  it("mirrors self locks, chat-blocked flag, waiting list, and notice for self role changes", async () => {
    const harness = setup();
    const me = self("p1", "Ada", "participant");
    const host = peer("p0", "Grace", "host");
    await harness.emit(
      joined(me, [host, me], { waiting: [{ id: "w1", name: "Linus" }] }),
    );
    harness.linkFor("p0").setStatus("connected");

    await harness.emit(
      roomState(
        me,
        [
          host,
          peer("p1", "Ada", "participant", {
            mediaState: { audioEnabled: false, videoEnabled: false },
            audioLocked: true,
            videoLocked: true,
            chatBlocked: true,
          }),
        ],
        { waiting: [{ id: "w1", name: "Linus" }, { id: "w2", name: "Margaret" }] },
      ),
    );

    const snap = harness.session.getSnapshot();
    expect(snap.audioLocked).toBe(true);
    expect(snap.videoLocked).toBe(true);
    expect(snap.chatBlocked).toBe(true);
    expect(snap.waiting).toEqual([
      { id: "w1", name: "Linus" },
      { id: "w2", name: "Margaret" },
    ]);

    // Self promoted to co-host.
    await harness.emit(
      roomState(self("p1", "Ada", "co-host"), [host, peer("p1", "Ada", "co-host")]),
    );
    expect(harness.session.getSnapshot().self?.role).toBe("co-host");
    expect(harness.session.getSnapshot().notice).toBe("You are now a co-host");
    // Locks cleared because the new snapshot no longer carries them.
    expect(harness.session.getSnapshot().audioLocked).toBe(false);
    expect(harness.session.getSnapshot().chatBlocked).toBe(false);
  });

  it("waiting message switches to waiting-approval without admitting or creating links", async () => {
    const harness = setup();
    await harness.emit({ type: "waiting", roomId: ROOM_ID, self: { id: "w1", name: "Ada" } });

    const snap = harness.session.getSnapshot();
    expect(snap.phase).toBe("waiting-approval");
    expect(snap.self).toEqual({ id: "w1", name: "Ada", role: "participant" });
    expect(snap.peers).toEqual([]);
    expect(harness.links).toHaveLength(0);

    // A stray room-state is ignored while waiting; offer signals are ignored too.
    await harness.emit(roomState(self(), [self(), peer("p2", "Grace")]));
    await harness.emit({ type: "offer", from: "p2", sdp: "v=0 offer" });
    expect(harness.session.getSnapshot().phase).toBe("waiting-approval");
    expect(harness.links).toHaveLength(0);
  });

  it("admits a waiter on joined with the same id and starts the call", async () => {
    const harness = setup();
    await harness.emit({ type: "waiting", roomId: ROOM_ID, self: { id: "w1", name: "Ada" } });
    const host = peer("p1", "Grace", "host");
    const me = self("w1", "Ada", "participant");
    await harness.emit(joined(me, [host, me]));

    const snap = harness.session.getSnapshot();
    expect(snap.phase).toBe("calling");
    expect(snap.self).toEqual(me);
    expect(harness.links).toHaveLength(1);
    // "w1" > "p1", so the admitted waiter is the answerer for that pair.
    expect(harness.links[0].role).toBe("answerer");
    expect(harness.signaling.sent.at(-1)).toEqual({
      type: "media-state",
      audioEnabled: true,
      videoEnabled: true,
    });
  });

  it("leave() from waiting-approval ends with 'left' and closes the socket", async () => {
    const harness = setup();
    await harness.emit({ type: "waiting", roomId: ROOM_ID, self: { id: "w1", name: "Ada" } });
    harness.session.leave();

    expect(harness.session.getSnapshot()).toMatchObject({
      phase: "ended",
      endedReason: "left",
      endedMessage: null,
    });
    expect(harness.signaling.leaveCalls).toBe(1);
    expect(harness.audio.stop).toHaveBeenCalledTimes(1);
    expect(harness.video.stop).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Moderation
// ---------------------------------------------------------------------------

describe("CallSession: moderation events", () => {
  async function admitted(meRole: Role = "participant"): Promise<Harness> {
    const harness = setup();
    const host = peer("p0", "Grace", "host");
    const me = self("p1", "Ada", meRole);
    await harness.emit(joined(me, [host, me]));
    harness.linkFor("p0").setStatus("connected");
    return harness;
  }

  it("force mute disables the local audio track immediately and shows the moderator's message", async () => {
    const harness = await admitted();
    await harness.emit({
      type: "moderation",
      action: "mute",
      byName: "Grace",
      message: "Grace muted you",
    });
    expect(harness.audio.enabled).toBe(false);
    expect(harness.video.enabled).toBe(true);
    expect(harness.session.getSnapshot().mediaState).toEqual({
      audioEnabled: false,
      videoEnabled: true,
    });
    expect(harness.session.getSnapshot().notice).toBe("Grace muted you");
  });

  it("force camera-off disables the local video track and uses a fallback message", async () => {
    const harness = await admitted();
    await harness.emit({ type: "moderation", action: "camera-off", byName: "Grace" });
    expect(harness.video.enabled).toBe(false);
    expect(harness.audio.enabled).toBe(true);
    expect(harness.session.getSnapshot().mediaState.videoEnabled).toBe(false);
    expect(harness.session.getSnapshot().notice).toBe("Grace turned off your camera");
  });

  it("locked audio/video refuse local re-enable until the lock is cleared", async () => {
    const harness = await admitted();
    // The server sends the forced mute/camera-off moderation first, then the
    // room-state carrying the locks.
    await harness.emit({ type: "moderation", action: "mute", byName: "Grace" });
    await harness.emit({ type: "moderation", action: "camera-off", byName: "Grace" });
    const lockState = roomState(
      self("p1", "Ada", "participant"),
      [
        peer("p0", "Grace", "host"),
        peer("p1", "Ada", "participant", {
          mediaState: { audioEnabled: false, videoEnabled: false },
          audioLocked: true,
          videoLocked: true,
        }),
      ],
    );
    await harness.emit(lockState);
    const sentBefore = harness.signaling.sent.length;

    expect(harness.session.setAudioEnabled(true)).toBe(false);
    expect(harness.session.setVideoEnabled(true)).toBe(false);
    expect(harness.session.toggleAudio()).toBe(false);
    expect(harness.session.toggleVideo()).toBe(false);
    expect(harness.audio.enabled).toBe(false);
    expect(harness.video.enabled).toBe(false);
    expect(harness.signaling.sent).toHaveLength(sentBefore);

    // After the moderator asks (lock cleared), our own toggle works again.
    await harness.emit(
      roomState(self("p1", "Ada", "participant"), [
        peer("p0", "Grace", "host"),
        peer("p1", "Ada", "participant", {
          mediaState: { audioEnabled: false, videoEnabled: false },
        }),
      ]),
    );
    expect(harness.session.setAudioEnabled(true)).toBe(true);
    expect(harness.audio.enabled).toBe(true);
    expect(harness.signaling.sent.at(-1)).toEqual({
      type: "media-state",
      audioEnabled: true,
      videoEnabled: false,
    });
  });

  it("ask-unmute sets a prompt; accept enables the acquired track, signals media-state, and clears the prompt", async () => {
    const harness = await admitted();
    harness.audio.enabled = false;
    harness.session.setAudioEnabled(false);
    const before = harness.signaling.sent.length;

    await harness.emit({ type: "moderation", action: "ask-unmute", byName: "Grace" });
    expect(harness.session.getSnapshot().prompt).toEqual({
      action: "ask-unmute",
      byName: "Grace",
      message: "Grace asked you to unmute",
    });
    // Nothing is enabled until the target accepts.
    expect(harness.audio.enabled).toBe(false);
    expect(harness.signaling.sent).toHaveLength(before);

    harness.session.acceptPrompt();
    expect(harness.session.getSnapshot().prompt).toBeNull();
    expect(harness.audio.enabled).toBe(true);
    expect(harness.session.getSnapshot().mediaState.audioEnabled).toBe(true);
    expect(harness.signaling.sent.at(-1)).toEqual({
      type: "media-state",
      audioEnabled: true,
      videoEnabled: true,
    });
  });

  it("ask-camera-on sets a prompt; accept enables the camera; dismiss leaves the device off", async () => {
    const harness = await admitted();
    await harness.emit({
      type: "moderation",
      action: "camera-off",
      byName: "Grace",
      message: "Grace turned off your camera",
    });
    await harness.emit({
      type: "moderation",
      action: "ask-camera-on",
      byName: "Grace",
      message: "Grace asked you to turn on your camera",
    });
    const prompt = harness.session.getSnapshot().prompt;
    expect(prompt?.action).toBe("ask-camera-on");
    expect(prompt?.message).toBe("Grace asked you to turn on your camera");

    harness.session.dismissPrompt();
    expect(harness.session.getSnapshot().prompt).toBeNull();
    expect(harness.video.enabled).toBe(false);

    await harness.emit({ type: "moderation", action: "ask-camera-on", byName: "Grace" });
    harness.session.acceptPrompt();
    expect(harness.video.enabled).toBe(true);
    expect(harness.session.getSnapshot().mediaState.videoEnabled).toBe(true);
    expect(harness.signaling.sent.at(-1)).toMatchObject({
      type: "media-state",
      videoEnabled: true,
    });
  });

  it("ask prompts do not enable a device when no track was acquired", async () => {
    const harness = setup({ withTracks: false });
    const host = peer("p0", "Grace", "host");
    const me = self("p1", "Ada", "participant");
    await harness.emit(joined(me, [host, me]));
    await harness.emit({ type: "moderation", action: "ask-unmute", byName: "Grace" });
    const before = harness.signaling.sent.length;
    harness.session.acceptPrompt();
    expect(harness.session.getSnapshot().prompt).toBeNull();
    expect(harness.signaling.sent).toHaveLength(before);
  });

  it("chat-blocked/unblocked set a notice", async () => {
    const harness = await admitted();
    await harness.emit({ type: "moderation", action: "chat-blocked", byName: "Grace" });
    expect(harness.session.getSnapshot().notice).toBe("Grace blocked your chat");
    await harness.emit({
      type: "moderation",
      action: "chat-unblocked",
      byName: "Grace",
      message: "Grace unblocked your chat",
    });
    expect(harness.session.getSnapshot().notice).toBe("Grace unblocked your chat");
  });

  it("server errors while admitted become dismissible notices", async () => {
    const harness = await admitted();
    await harness.emit({
      type: "error",
      code: "permission-denied",
      message: "You do not have permission to do that",
    });
    expect(harness.session.getSnapshot().notice).toBe(
      "You do not have permission to do that",
    );
    harness.session.dismissNotice();
    expect(harness.session.getSnapshot().notice).toBeNull();
  });

  it("the 200-message chat history keeps only the most recent messages", async () => {
    const harness = await admitted();
    const total = MAX_CHAT_MESSAGES + 5;
    for (let i = 0; i < total; i += 1) {
      const message: ChatMessage = {
        id: `m${i}`,
        from: "p0",
        name: "Grace",
        text: `message ${i}`,
        sentAt: 1700000000000 + i,
      };
      await harness.emit({ type: "chat", message });
    }
    const messages = harness.session.getSnapshot().chatMessages;
    expect(messages).toHaveLength(MAX_CHAT_MESSAGES);
    expect(messages[0].id).toBe("m5");
    expect(messages.at(-1)?.id).toBe(`m${total - 1}`);
  });
});

// ---------------------------------------------------------------------------
// Chat sending
// ---------------------------------------------------------------------------

describe("CallSession: chat sending", () => {
  async function admitted(): Promise<Harness> {
    const harness = setup();
    const me = self("p1", "Ada", "host");
    await harness.emit(joined(me, [me]));
    return harness;
  }

  it("sends trimmed chat text and ignores blank input", async () => {
    const harness = await admitted();
    expect(harness.session.sendChat("   ")).toBe(false);
    expect(harness.session.sendChat("  hello there  ")).toBe(true);
    expect(harness.signaling.sent.at(-1)).toEqual({ type: "chat", text: "hello there" });
  });

  it("refuses to send while chat is disabled, while blocked, or before admission", async () => {
    const harness = await admitted();
    const me = self("p1", "Ada", "host");
    const sent = harness.signaling.sent.length;

    await harness.emit(roomState(me, [me], { settings: { chatEnabled: false } }));
    expect(harness.session.sendChat("hi")).toBe(false);

    await harness.emit(
      roomState(me, [me], { settings: { chatEnabled: true } }),
    );
    await harness.emit(
      roomState(me, [
        peer("p1", "Ada", "host", { chatBlocked: true }),
      ]),
    );
    expect(harness.session.sendChat("hi")).toBe(false);
    expect(harness.signaling.sent).toHaveLength(sent);

    const joining = setup();
    expect(joining.session.sendChat("too early")).toBe(false);
    expect(joining.signaling.sent).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Removed and ended states
// ---------------------------------------------------------------------------

describe("CallSession: removal and ended states", () => {
  async function calling(): Promise<Harness> {
    const harness = setup();
    const me = self("p1", "Ada", "host");
    const grace = peer("p2", "Grace");
    await harness.emit(joined(me, [me, grace]));
    harness.linkFor("p2").setStatus("connected");
    return harness;
  }

  it("kicked ends the session with the moderator's name and stops media; a later close is ignored", async () => {
    const harness = await calling();
    const link = harness.linkFor("p2");
    await harness.emit({ type: "removed", reason: "kicked", byId: "p2", byName: "Grace" });

    const snap = harness.session.getSnapshot();
    expect(snap.phase).toBe("ended");
    expect(snap.endedReason).toBe("kicked");
    expect(snap.endedMessage).toBe("Grace removed you from the meeting");
    expect(snap.peers).toEqual([]);
    expect(snap.peerStreams).toEqual({});
    expect(snap.localStream).toBeNull();
    expect(link.destroyed).toBe(1);
    expect(harness.audio.stop).toHaveBeenCalledTimes(1);
    expect(harness.video.stop).toHaveBeenCalledTimes(1);
    expect(harness.signaling.leaveCalls).toBe(0);

    // The server closes the socket right after `removed`; that is a no-op.
    harness.signaling.emitClose({ code: 4006, reason: "kicked" });
    expect(harness.session.getSnapshot().endedReason).toBe("kicked");
    expect(harness.session.getSnapshot().endedMessage).toBe("Grace removed you from the meeting");
  });

  it("meeting-ended with byId === self.id reads as the host ending it themselves", async () => {
    const harness = await calling();
    await harness.emit({ type: "removed", reason: "meeting-ended", byId: "p1", byName: "Ada" });

    expect(harness.session.getSnapshot()).toMatchObject({
      phase: "ended",
      endedReason: "meeting-ended",
      endedMessage: "You ended the meeting for everyone",
    });
    expect(harness.signaling.leaveCalls).toBe(0);
  });

  it("meeting-ended for another participant names the host", async () => {
    const harness = setup();
    const grace = peer("p1", "Grace", "host");
    const me = self("p2", "Ada", "participant");
    await harness.emit(joined(me, [grace, me]));
    await harness.emit({ type: "removed", reason: "meeting-ended", byId: "p1", byName: "Grace" });
    expect(harness.session.getSnapshot()).toMatchObject({
      phase: "ended",
      endedReason: "meeting-ended",
      endedMessage: "Grace ended the meeting for everyone",
    });
  });

  it("waiting-rejected ends a waiter's session with the moderator's name", async () => {
    const harness = setup();
    await harness.emit({ type: "waiting", roomId: ROOM_ID, self: { id: "w1", name: "Ada" } });
    await harness.emit({ type: "removed", reason: "waiting-rejected", byId: "p0", byName: "Grace" });

    expect(harness.session.getSnapshot()).toMatchObject({
      phase: "ended",
      endedReason: "waiting-rejected",
      endedMessage: "Grace declined your request to join",
    });
    expect(harness.audio.stop).toHaveBeenCalledTimes(1);
  });

  it("an unexpected signaling close ends the call as connection-lost and releases everything", async () => {
    const harness = await calling();
    const link = harness.linkFor("p2");
    harness.signaling.emitClose({ code: 1006, reason: "network lost", expected: false });

    expect(harness.session.getSnapshot()).toMatchObject({
      phase: "ended",
      endedReason: "connection-lost",
      endedMessage: null,
    });
    expect(link.destroyed).toBe(1);
    expect(harness.audio.stop).toHaveBeenCalledTimes(1);
    expect(harness.video.stop).toHaveBeenCalledTimes(1);
  });

  it("an expected close does not end the session", async () => {
    const harness = await calling();
    harness.signaling.emitClose({ code: 1000, reason: "Left", expected: true });
    expect(harness.session.getSnapshot().phase).toBe("calling");
  });

  it.each([
    ["room-full", "This meeting is full"],
    ["room-locked", "This meeting is locked"],
    ["room-not-found", "Meeting not found"],
    ["invalid-name", "Display name must be between 1 and 40 characters"],
  ] as const)("join rejection %s stops media and exposes the rejection", async (code, message) => {
    const harness = setup();
    await harness.emit({ type: "error", code, message });

    expect(harness.session.getSnapshot().rejection).toEqual({ code, message });
    expect(harness.session.getSnapshot().endedReason).toBeNull();
    expect(harness.audio.stop).toHaveBeenCalledTimes(1);
    expect(harness.video.stop).toHaveBeenCalledTimes(1);
    expect(harness.signaling.leaveCalls).toBe(1);

    // Late events after a rejection cannot resurrect the session.
    await harness.emit(joined(self()));
    expect(harness.session.getSnapshot().phase).toBe("ended");
    expect(harness.session.getSnapshot().rejection).toEqual({ code, message });
  });

  it("non-join errors before admission wait for the server's close", async () => {
    const harness = setup();
    await harness.emit({ type: "error", code: "invalid-message", message: "Invalid message" });
    expect(harness.session.getSnapshot().rejection).toBeNull();
    expect(harness.session.getSnapshot().phase).toBe("joining");

    harness.signaling.emitClose({ code: 4000, reason: "invalid" });
    expect(harness.session.getSnapshot()).toMatchObject({
      phase: "ended",
      endedReason: "connection-lost",
    });
  });

  it("leave() stops tracks, destroys links, closes the socket, and reports 'left'", async () => {
    const harness = await calling();
    const link = harness.linkFor("p2");

    harness.session.leave();

    const snap = harness.session.getSnapshot();
    expect(snap).toMatchObject({ phase: "ended", endedReason: "left", endedMessage: null });
    expect(snap.localStream).toBeNull();
    expect(snap.mediaState).toEqual({ audioEnabled: false, videoEnabled: false });
    expect(link.destroyed).toBe(1);
    expect(harness.audio.stop).toHaveBeenCalledTimes(1);
    expect(harness.video.stop).toHaveBeenCalledTimes(1);
    expect(harness.signaling.leaveCalls).toBe(1);

    // Idempotent.
    harness.session.leave();
    expect(harness.signaling.leaveCalls).toBe(1);
    expect(harness.audio.stop).toHaveBeenCalledTimes(1);
  });

  it("dispose() releases everything, sends leave once, and stops notifying listeners", async () => {
    const harness = await calling();
    const listener = vi.fn();
    harness.session.subscribe(listener);
    harness.session.dispose();

    expect(harness.audio.stop).toHaveBeenCalledTimes(1);
    expect(harness.links[0].destroyed).toBe(1);
    expect(harness.signaling.leaveCalls).toBe(1);
    expect(listener).not.toHaveBeenCalled();

    // Disposing an already-ended session does not send leave again.
    harness.session.dispose();
    expect(harness.signaling.leaveCalls).toBe(1);
  });

  it("dispose() after leave() does not send a second leave", async () => {
    const harness = await calling();
    harness.session.leave();
    harness.session.dispose();
    expect(harness.signaling.leaveCalls).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Command helpers
// ---------------------------------------------------------------------------

describe("CallSession: moderation and settings commands", () => {
  it("sends each command as the exact protocol message once admitted", async () => {
    const harness = setup();
    const me = self("p1", "Ada", "host");
    await harness.emit(joined(me, [me, peer("p2", "Grace")]));
    const s = harness.session;

    s.muteParticipant("p2");
    s.askUnmuteParticipant("p2");
    s.turnOffParticipantCamera("p2");
    s.askParticipantCameraOn("p2");
    s.muteAll();
    s.setCohost("p2", true);
    s.setCohost("p2", false);
    s.setChatBlocked("p2", true);
    s.setChatBlocked("p2", false);
    s.kickParticipant("p2");
    s.setLocked(true);
    s.setWaitingRoomEnabled(true);
    s.admitWaiting("w1");
    s.rejectWaiting("w2");
    s.setChatEnabled(false);
    s.endMeeting();

    expect(harness.signaling.sent.slice(2)).toEqual([
      { type: "participant-mute", participantId: "p2" },
      { type: "participant-ask-unmute", participantId: "p2" },
      { type: "participant-camera-off", participantId: "p2" },
      { type: "participant-ask-camera-on", participantId: "p2" },
      { type: "mute-all" },
      { type: "set-cohost", participantId: "p2", enabled: true },
      { type: "set-cohost", participantId: "p2", enabled: false },
      { type: "participant-chat-block", participantId: "p2", blocked: true },
      { type: "participant-chat-block", participantId: "p2", blocked: false },
      { type: "kick", participantId: "p2" },
      { type: "lock", locked: true },
      { type: "waiting-room", enabled: true },
      { type: "admit", waitingId: "w1" },
      { type: "reject", waitingId: "w2" },
      { type: "chat-enabled", enabled: false },
      { type: "end-meeting" },
    ]);
  });

  it("sends nothing after the session ended", async () => {
    const harness = setup();
    await harness.emit(joined(self()));
    harness.session.leave();
    const count = harness.signaling.sent.length;

    harness.session.muteAll();
    harness.session.setLocked(true);
    harness.session.endMeeting();
    harness.session.sendChat("hello");

    expect(harness.signaling.sent).toHaveLength(count);
  });
});

// ---------------------------------------------------------------------------
// Local media toggles
// ---------------------------------------------------------------------------

describe("CallSession: local media state", () => {
  let harness: Harness;
  beforeEach(() => {
    harness = setup();
  });

  it("toggles audio and video and signals media-state only after admission", async () => {
    expect(harness.session.toggleAudio()).toBe(true);
    expect(harness.audio.enabled).toBe(false);
    // Before admission the snapshot updates locally but nothing else is sent.
    expect(harness.signaling.sent).toHaveLength(1);
    expect(harness.session.getSnapshot().mediaState.audioEnabled).toBe(false);
    expect(harness.session.toggleAudio()).toBe(true);

    await harness.emit(joined(self()));
    const before = harness.signaling.sent.length;

    expect(harness.session.setAudioEnabled(false)).toBe(true);
    expect(harness.signaling.sent.at(-1)).toEqual({
      type: "media-state",
      audioEnabled: false,
      videoEnabled: true,
    });
    expect(harness.session.setVideoEnabled(false)).toBe(true);
    expect(harness.signaling.sent.at(-1)).toEqual({
      type: "media-state",
      audioEnabled: false,
      videoEnabled: false,
    });

    // Setting the same value is a no-op.
    const count = harness.signaling.sent.length;
    expect(harness.session.setAudioEnabled(false)).toBe(false);
    expect(harness.signaling.sent).toHaveLength(count);
    expect(count).toBe(before + 2);
  });

  it("reports missing or ended tracks as unavailable; enabling acquires the device on demand", async () => {
    const acquireLocalTrack = vi.fn(async () => ({
      track: null,
      notice: "The camera couldn't be started — it may be in use by another app.",
    }));
    const empty = setup({ withTracks: false, acquireLocalTrack });
    expect(empty.session.hasTrack("audio")).toBe(false);

    // Start video with no camera track: acquisition begins (and reports why it failed).
    expect(empty.session.toggleVideo()).toBe(true);
    await flushMicrotasks();
    expect(acquireLocalTrack).toHaveBeenCalledWith("video");
    expect(empty.session.getSnapshot().notice).toBe(
      "The camera couldn't be started — it may be in use by another app.",
    );
    expect(empty.session.getSnapshot().mediaState.videoEnabled).toBe(false);

    harness.audio.readyState = "ended";
    expect(harness.session.hasTrack("audio")).toBe(false);
  });

  it("acquires a camera mid-call, attaches it to peers, and signals media-state", async () => {
    const video = new FakeMediaStreamTrack("video");
    const empty = setup({
      withTracks: false,
      acquireLocalTrack: async () => ({ track: video as unknown as MediaStreamTrack, notice: null }),
      createMediaStream: () => new FakeMediaStream() as unknown as MediaStream,
    });
    const me = self("p1", "Ada", "host");
    await empty.emit(
      joined(me, [peer("p1", "Ada", "host"), peer("p2", "Grace")]),
    );
    const link = empty.linkFor("p2");
    const before = empty.signaling.sent.length;

    expect(empty.session.toggleVideo()).toBe(true);
    await flushMicrotasks();

    expect(empty.session.hasTrack("video")).toBe(true);
    expect(empty.session.getSnapshot().mediaState.videoEnabled).toBe(true);
    expect(empty.session.getSnapshot().localStream?.getVideoTracks()).toContain(video);
    expect(link.addedLocalTracks).toEqual([
      { kind: "video", track: video, stream: empty.session.getSnapshot().localStream },
    ]);
    expect(empty.signaling.sent.slice(before)).toContainEqual({
      type: "media-state",
      audioEnabled: false,
      videoEnabled: true,
    });
  });
});
