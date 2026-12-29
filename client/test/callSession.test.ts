import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CallSession,
  FALLBACK_ICE_SERVERS,
  type PeerLinkLike,
  type SessionSnapshot,
  type SignalingLike,
} from "../src/call/callSession";
import type { CallStatus, RecoveryRole } from "../src/call/callState";
import { PeerLink, type PeerLinkOptions } from "../src/call/peerLink";
import type {
  ClientMessage,
  IceCandidateData,
  PeerInfo,
  ServerMessage,
} from "../src/call/protocol";
import type { SignalingCloseInfo, SignalingHandlers } from "../src/call/signaling";
import {
  FakeIceCandidate,
  FakeMediaStream,
  FakeMediaStreamTrack,
  FakeRTCPeerConnection,
  flushMicrotasks,
} from "./fakes/webrtc";

const ROOM_ID = "AbCdEfGhIjKlMnOpQrStUv";
const ICE_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.example.test" },
  { urls: "turn:turn.example.test", username: "user", credential: "secret" },
];
const TURN_ONLY: RTCIceServer[] = [
  { urls: "turn:turn2.example.test", username: "u2", credential: "s2" },
];

const CANDIDATE: IceCandidateData = {
  candidate: "candidate:1 1 udp 2122260223 192.0.2.1 54400 typ host",
  sdpMid: "0",
  sdpMLineIndex: 0,
  usernameFragment: "abcd",
};

const SELF = { id: "p1", name: "Ada" };
const GRACE: PeerInfo = {
  id: "p2",
  name: "Grace",
  mediaState: { audioEnabled: true, videoEnabled: true },
};
const LINUS: PeerInfo = {
  id: "p3",
  name: "Linus",
  mediaState: { audioEnabled: false, videoEnabled: true },
};

function joinedMessage(peer: PeerInfo | null): ServerMessage {
  return { type: "joined", roomId: ROOM_ID, self: SELF, peer };
}

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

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

  readonly events: string[] = [];
  readonly offersSent: string[] = [];
  readonly answersSent: string[] = [];
  readonly candidatesSent: IceCandidateData[] = [];
  readonly remoteCandidates: IceCandidateData[] = [];
  restartsRequested = 0;
  restartRequestsHandled = 0;
  retries = 0;
  destroyed = 0;
  readonly iceServerUpdates: RTCIceServer[][] = [];

  constructor(options: PeerLinkOptions) {
    this.options = options;
    this.role = options.role;
    this.remoteStream = new FakeMediaStream() as unknown as MediaStream;
  }

  handleOffer(sdp: string): void {
    this.events.push(`handleOffer:${sdp}`);
  }

  handleAnswer(sdp: string): void {
    this.events.push(`handleAnswer:${sdp}`);
  }

  addRemoteCandidate(candidate: IceCandidateData): void {
    this.events.push(`addRemoteCandidate:${candidate.candidate}`);
    this.remoteCandidates.push(candidate);
  }

  handleRestartRequest(): void {
    this.events.push("handleRestartRequest");
    this.restartRequestsHandled += 1;
  }

  retry(): void {
    this.events.push("retry");
    this.retries += 1;
  }

  updateIceServers(iceServers: RTCIceServer[]): void {
    this.events.push("updateIceServers");
    this.iceServerUpdates.push(iceServers);
  }

  destroy(): void {
    this.events.push("destroy");
    this.destroyed += 1;
    this.isDestroyed = true;
  }

  // --- Simulate PeerLink → CallSession calls -------------------------------

  sendOffer(sdp: string): void {
    this.offersSent.push(sdp);
    this.options.sendOffer(sdp);
  }

  sendAnswer(sdp: string): void {
    this.answersSent.push(sdp);
    this.options.sendAnswer(sdp);
  }

  sendIceCandidate(candidate: IceCandidateData): void {
    this.candidatesSent.push(candidate);
    this.options.sendIceCandidate(candidate);
  }

  sendRestartRequest(): void {
    this.restartsRequested += 1;
    this.options.sendRestartRequest();
  }

  setStatus(status: CallStatus): void {
    this.status = status;
    this.options.onStatusChange?.(status);
  }

  addRemoteTrack(track: FakeMediaStreamTrack): void {
    (this.remoteStream as unknown as FakeMediaStream).addTrack(track);
    this.options.onRemoteStream?.(this.remoteStream);
  }
}

interface HarnessOptions {
  localStream?: FakeMediaStream | null;
  useWindow?: boolean;
}

function createHarness(options: HarnessOptions = {}) {
  const signals: FakeSignaling[] = [];
  const links: FakePeerLink[] = [];
  const fetchMock = vi.fn<() => Promise<RTCIceServer[]>>(() => Promise.resolve(ICE_SERVERS));
  const unloadTarget = new EventTarget();
  const snapshots: SessionSnapshot[] = [];
  const localStream =
    options.localStream === undefined ? avStream() : options.localStream;

  const session = new CallSession({
    roomId: ROOM_ID,
    displayName: "Ada",
    localStream: localStream as unknown as MediaStream | null,
    createSignaling: (handlers) => {
      const fake = new FakeSignaling(handlers);
      signals.push(fake);
      return fake;
    },
    fetchIceServers: fetchMock,
    createPeerLink: (linkOptions) => {
      const fake = new FakePeerLink(linkOptions);
      links.push(fake);
      return fake;
    },
    ...(options.useWindow === true
      ? {}
      : {
          windowTarget: unloadTarget as unknown as Pick<Window, "addEventListener" | "removeEventListener">,
        }),
  });

  const unsubscribe = session.subscribe((snapshot) => snapshots.push(snapshot));

  return {
    session,
    signals,
    links,
    fetchMock,
    unloadTarget,
    snapshots,
    localStream,
    unsubscribe,
    signaling: (): FakeSignaling => {
      const fake = signals[0];
      if (fake === undefined) throw new Error("No signaling client created");
      return fake;
    },
    link: (index = 0): FakePeerLink => {
      const fake = links[index];
      if (fake === undefined) throw new Error(`No PeerLink created at index ${index}`);
      return fake;
    },
  };
}

function avStream(): FakeMediaStream {
  return new FakeMediaStream([
    new FakeMediaStreamTrack("audio"),
    new FakeMediaStreamTrack("video"),
  ]);
}

function trackOf(stream: FakeMediaStream, kind: "audio" | "video"): FakeMediaStreamTrack {
  const track = kind === "audio" ? stream.getAudioTracks()[0] : stream.getVideoTracks()[0];
  if (track === undefined) throw new Error(`No ${kind} track`);
  return track;
}

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Joining and admission
// ---------------------------------------------------------------------------

describe("CallSession: joining", () => {
  it("connects signaling and sends join immediately with the room ID and display name", () => {
    const { session, signaling, fetchMock, links, snapshots } = createHarness();

    expect(signaling().sent).toEqual([{ type: "join", roomId: ROOM_ID, name: "Ada" }]);
    expect(session.getSnapshot()).toEqual({
      phase: "joining",
      status: "connecting",
      self: null,
      peer: null,
      localStream: expect.any(Object),
      remoteStream: null,
      mediaState: { audioEnabled: true, videoEnabled: true },
      notice: null,
      rejection: null,
      endedReason: null,
    });
    expect(snapshots).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(links).toEqual([]);
  });

  it("derives initial media state for audio-only and receive-only lobbies", () => {
    const audioOnly = createHarness({
      localStream: new FakeMediaStream([new FakeMediaStreamTrack("audio")]),
    });
    expect(audioOnly.session.getSnapshot().mediaState).toEqual({
      audioEnabled: true,
      videoEnabled: false,
    });

    const receiveOnly = createHarness({ localStream: null });
    expect(receiveOnly.session.getSnapshot().mediaState).toEqual({
      audioEnabled: false,
      videoEnabled: false,
    });
    expect(receiveOnly.session.getSnapshot().localStream).toBeNull();
  });

  it("joined with no peer → waiting and sends the initial media-state", () => {
    const { session, signaling, snapshots, links, fetchMock } = createHarness();

    signaling().emit(joinedMessage(null));

    expect(session.getSnapshot()).toMatchObject({
      phase: "waiting",
      status: "connecting",
      self: SELF,
      peer: null,
      remoteStream: null,
      notice: null,
    });
    expect(snapshotPhase(snapshots)).toEqual(["waiting"]);
    expect(signaling().sent).toEqual([
      { type: "join", roomId: ROOM_ID, name: "Ada" },
      { type: "media-state", audioEnabled: true, videoEnabled: true },
    ]);
    expect(links).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("initial media-state reflects audio-only and receive-only lobbies", () => {
    const audioOnly = createHarness({
      localStream: new FakeMediaStream([new FakeMediaStreamTrack("audio")]),
    });
    audioOnly.signaling().emit(joinedMessage(null));
    expect(audioOnly.signaling().sent[1]).toEqual({
      type: "media-state",
      audioEnabled: true,
      videoEnabled: false,
    });

    const receiveOnly = createHarness({ localStream: null });
    receiveOnly.signaling().emit(joinedMessage(null));
    expect(receiveOnly.signaling().sent[1]).toEqual({
      type: "media-state",
      audioEnabled: false,
      videoEnabled: false,
    });
  });

  it("joined with an existing peer → calling, creates an answerer PeerLink with cached ICE servers and the local stream", async () => {
    const { session, signaling, links, fetchMock } = createHarness();

    signaling().emit(joinedMessage(GRACE));
    expect(session.getSnapshot()).toMatchObject({
      phase: "calling",
      status: "connecting",
      self: SELF,
      peer: GRACE,
      remoteStream: null,
    });
    expect(signaling().sent[1]).toEqual({
      type: "media-state",
      audioEnabled: true,
      videoEnabled: true,
    });

    // PeerLink creation waits for the ICE-server fetch.
    expect(links).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await flushMicrotasks();

    expect(links).toHaveLength(1);
    const link = links[0];
    expect(link.role).toBe("answerer");
    expect(link.options.iceServers).toEqual(ICE_SERVERS);
    expect(link.options.localStream).toBe(session.getSnapshot().localStream);
    expect(session.getSnapshot().remoteStream).toBe(link.remoteStream);
    expect(session.getSnapshot().status).toBe("connecting");
  });

  it("ignores duplicate joined messages", () => {
    const { session, signaling, snapshots } = createHarness();
    signaling().emit(joinedMessage(null));
    const count = snapshots.length;

    signaling().emit(joinedMessage(GRACE));
    expect(session.getSnapshot().phase).toBe("waiting");
    expect(snapshots).toHaveLength(count);
  });
});

// ---------------------------------------------------------------------------
// PeerLink orchestration
// ---------------------------------------------------------------------------

describe("CallSession: peer connection orchestration", () => {
  it("peer-joined creates an initiator PeerLink and relays offers, answers, candidates, and restart-requests", async () => {
    const { session, signaling, links } = createHarness();
    signaling().emit(joinedMessage(null));

    signaling().emit({ type: "peer-joined", peer: GRACE });
    expect(session.getSnapshot()).toMatchObject({
      phase: "calling",
      peer: GRACE,
      status: "connecting",
      remoteStream: null,
      notice: null,
    });
    await flushMicrotasks();

    expect(links).toHaveLength(1);
    const link = links[0];
    expect(link.role).toBe("initiator");
    expect(link.options.iceServers).toEqual(ICE_SERVERS);

    link.sendOffer("v=0 offer-sdp");
    link.sendAnswer("v=0 answer-sdp");
    link.sendIceCandidate(CANDIDATE);
    link.sendRestartRequest();
    expect(signaling().sent.slice(2)).toEqual([
      { type: "offer", sdp: "v=0 offer-sdp" },
      { type: "answer", sdp: "v=0 answer-sdp" },
      { type: "ice-candidate", candidate: CANDIDATE },
      { type: "restart-request" },
    ]);
    expect(session.getSnapshot().remoteStream).toBe(link.remoteStream);
  });

  it("relays remote offer, answer, ICE candidates, and restart-requests to the current PeerLink only for the current peer", async () => {
    const { signaling, link } = await initiatorWithPeer();

    signaling().emit({ type: "answer", from: GRACE.id, sdp: "v=0 remote-answer" });
    signaling().emit({ type: "ice-candidate", from: GRACE.id, candidate: CANDIDATE });
    signaling().emit({ type: "restart-request", from: GRACE.id });
    signaling().emit({ type: "offer", from: GRACE.id, sdp: "v=0 remote-offer" });

    expect(link().events).toEqual([
      "handleAnswer:v=0 remote-answer",
      `addRemoteCandidate:${CANDIDATE.candidate}`,
      "handleRestartRequest",
      "handleOffer:v=0 remote-offer",
    ]);

    // Signals from anyone else are ignored.
    signaling().emit({ type: "answer", from: "intruder", sdp: "v=0 evil-answer" });
    signaling().emit({ type: "offer", from: "intruder", sdp: "v=0 evil-offer" });
    signaling().emit({ type: "ice-candidate", from: "intruder", candidate: CANDIDATE });
    signaling().emit({ type: "restart-request", from: "intruder" });
    expect(link().events).toHaveLength(4);
  });

  it("queues offer/answer/candidates that arrive while the PeerLink is still loading ICE servers, then replays them in order", async () => {
    let resolveFetch!: (servers: RTCIceServer[]) => void;
    const { session, signaling, fetchMock, links } = createHarness();
    fetchMock.mockReturnValueOnce(
      new Promise<RTCIceServer[]>((resolve) => {
        resolveFetch = resolve;
      }),
    );

    signaling().emit(joinedMessage(GRACE));
    // The offer and candidates beat the ICE-server response.
    signaling().emit({ type: "offer", from: GRACE.id, sdp: "v=0 offer-1" });
    signaling().emit({ type: "ice-candidate", from: GRACE.id, candidate: { ...CANDIDATE, candidate: "c1" } });
    signaling().emit({ type: "ice-candidate", from: GRACE.id, candidate: { ...CANDIDATE, candidate: "c2" } });
    signaling().emit({ type: "offer", from: "intruder", sdp: "v=0 evil" });
    expect(links).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    resolveFetch(ICE_SERVERS);
    await flushMicrotasks();

    expect(links).toHaveLength(1);
    const link = links[0];
    expect(link.role).toBe("answerer");
    expect(link.events).toEqual([
      "handleOffer:v=0 offer-1",
      "addRemoteCandidate:c1",
      "addRemoteCandidate:c2",
    ]);
    expect(session.getSnapshot().remoteStream).toBe(link.remoteStream);

    // Signals arriving after the link exists are dispatched immediately.
    signaling().emit({ type: "ice-candidate", from: GRACE.id, candidate: { ...CANDIDATE, candidate: "c3" } });
    expect(link.events[3]).toBe("addRemoteCandidate:c3");
  });

  it("ignores peer signals while alone", () => {
    const { signaling, links } = createHarness();
    signaling().emit(joinedMessage(null));

    signaling().emit({ type: "offer", from: GRACE.id, sdp: "v=0 offer" });
    signaling().emit({ type: "ice-candidate", from: GRACE.id, candidate: CANDIDATE });
    signaling().emit({ type: "restart-request", from: GRACE.id });
    expect(links).toEqual([]);
  });

  it("forwards PeerLink status changes and remote stream updates into snapshots", async () => {
    const { session, snapshots, link } = await initiatorWithPeer();

    link().setStatus("connected");
    expect(session.getSnapshot().status).toBe("connected");
    link().setStatus("interrupted");
    expect(session.getSnapshot().status).toBe("interrupted");
    link().setStatus("lost");
    expect(session.getSnapshot().status).toBe("lost");

    const track = new FakeMediaStreamTrack("video");
    link().addRemoteTrack(track);
    expect((session.getSnapshot().remoteStream as unknown as FakeMediaStream).getTracks()).toEqual([
      track,
    ]);
    expect(snapshots.at(-1)?.status).toBe("lost");
  });

  it("updates peer media state from media-state messages for the current peer", async () => {
    const { session, signaling } = await initiatorWithPeer();
    const statusBefore = session.getSnapshot().status;

    signaling().emit({ type: "media-state", from: GRACE.id, audioEnabled: false, videoEnabled: true });
    expect(session.getSnapshot().peer?.mediaState).toEqual({
      audioEnabled: false,
      videoEnabled: true,
    });

    signaling().emit({ type: "media-state", from: "intruder", audioEnabled: true, videoEnabled: false });
    expect(session.getSnapshot().peer?.mediaState).toEqual({
      audioEnabled: false,
      videoEnabled: true,
    });

    signaling().emit({ type: "media-state", from: GRACE.id, audioEnabled: true, videoEnabled: false });
    expect(session.getSnapshot().peer?.mediaState).toEqual({
      audioEnabled: true,
      videoEnabled: false,
    });
    expect(session.getSnapshot().status).toBe(statusBefore);
  });

  it("ignores media-state while alone and keeps the state received on peer-joined", () => {
    const { session, signaling } = createHarness();
    signaling().emit(joinedMessage(null));
    signaling().emit({ type: "media-state", from: GRACE.id, audioEnabled: false, videoEnabled: false });
    expect(session.getSnapshot().peer).toBeNull();

    signaling().emit({ type: "peer-joined", peer: GRACE });
    expect(session.getSnapshot().peer?.mediaState).toEqual({
      audioEnabled: true,
      videoEnabled: true,
    });
  });
});

// ---------------------------------------------------------------------------
// Media toggles
// ---------------------------------------------------------------------------

describe("CallSession: media toggles", () => {
  it("toggleAudio flips the local track, updates the snapshot, and signals the peer after admission", () => {
    const { session, signaling, localStream, snapshots } = createHarness();
    signaling().emit(joinedMessage(null));
    const audio = trackOf(localStream as FakeMediaStream, "audio");
    const video = trackOf(localStream as FakeMediaStream, "video");
    const sentBefore = signaling().sent.length;

    expect(session.toggleAudio()).toBe(true);
    expect(audio.enabled).toBe(false);
    expect(video.enabled).toBe(true);
    expect(session.getSnapshot().mediaState).toEqual({ audioEnabled: false, videoEnabled: true });
    expect(signaling().sent[sentBefore]).toEqual({
      type: "media-state",
      audioEnabled: false,
      videoEnabled: true,
    });

    expect(session.toggleAudio()).toBe(true);
    expect(audio.enabled).toBe(true);
    expect(signaling().sent[sentBefore + 1]).toEqual({
      type: "media-state",
      audioEnabled: true,
      videoEnabled: true,
    });

    expect(session.toggleVideo()).toBe(true);
    expect(video.enabled).toBe(false);
    expect(signaling().sent[sentBefore + 2]).toEqual({
      type: "media-state",
      audioEnabled: true,
      videoEnabled: false,
    });
    expect(snapshots.at(-1)?.mediaState).toEqual({ audioEnabled: true, videoEnabled: false });
  });

  it("setAudioEnabled / setVideoEnabled set explicit values and ignore no-ops", () => {
    const { session, signaling, localStream, snapshots } = createHarness();
    signaling().emit(joinedMessage(null));
    const video = trackOf(localStream as FakeMediaStream, "video");
    const snapshotsBefore = snapshots.length;
    const sentBefore = signaling().sent.length;

    // Already enabled: no change, no snapshot, no signal.
    expect(session.setVideoEnabled(true)).toBe(false);
    expect(session.setAudioEnabled(true)).toBe(false);
    expect(snapshots).toHaveLength(snapshotsBefore);
    expect(signaling().sent).toHaveLength(sentBefore);

    expect(session.setVideoEnabled(false)).toBe(true);
    expect(video.enabled).toBe(false);
    expect(session.getSnapshot().mediaState).toEqual({ audioEnabled: true, videoEnabled: false });
    expect(signaling().sent[sentBefore]).toEqual({
      type: "media-state",
      audioEnabled: true,
      videoEnabled: false,
    });

    // Disabling again is a no-op.
    expect(session.setVideoEnabled(false)).toBe(false);
    expect(snapshots).toHaveLength(snapshotsBefore + 1);
  });

  it("toggles before admission update the snapshot and are included in the initial media-state", () => {
    const { session, signaling } = createHarness();
    const sentBefore = signaling().sent.length;

    expect(session.toggleVideo()).toBe(true);
    expect(session.getSnapshot().mediaState).toEqual({ audioEnabled: true, videoEnabled: false });
    expect(signaling().sent).toHaveLength(sentBefore);

    signaling().emit(joinedMessage(null));
    expect(signaling().sent[sentBefore]).toEqual({
      type: "media-state",
      audioEnabled: true,
      videoEnabled: false,
    });
  });

  it("reports missing tracks: toggles return false and nothing is signaled", () => {
    const audioOnly = createHarness({
      localStream: new FakeMediaStream([new FakeMediaStreamTrack("audio")]),
    });
    audioOnly.signaling().emit(joinedMessage(null));
    const sentBefore = audioOnly.signaling().sent.length;
    const snapshotsBefore = audioOnly.snapshots.length;

    expect(audioOnly.session.hasTrack("audio")).toBe(true);
    expect(audioOnly.session.hasTrack("video")).toBe(false);
    expect(audioOnly.session.toggleVideo()).toBe(false);
    expect(audioOnly.session.setVideoEnabled(true)).toBe(false);
    expect(audioOnly.signaling().sent).toHaveLength(sentBefore);
    expect(audioOnly.snapshots).toHaveLength(snapshotsBefore);

    const receiveOnly = createHarness({ localStream: null });
    receiveOnly.signaling().emit(joinedMessage(null));
    expect(receiveOnly.session.hasTrack("audio")).toBe(false);
    expect(receiveOnly.session.toggleAudio()).toBe(false);
    expect(receiveOnly.session.toggleVideo()).toBe(false);
    expect(receiveOnly.signaling().sent).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// peer-left and new peers
// ---------------------------------------------------------------------------

describe("CallSession: peer-left and replacement peers", () => {
  it("peer-left destroys the link, returns to waiting with a notice, and clears the remote stream", async () => {
    const { session, signaling, links, link, snapshots } = await initiatorWithPeer();
    const first = link();
    first.addRemoteTrack(new FakeMediaStreamTrack("video"));
    first.setStatus("connected");
    expect(session.getSnapshot().status).toBe("connected");

    signaling().emit({ type: "peer-left", peerId: GRACE.id });

    expect(first.destroyed).toBe(1);
    expect(first.isDestroyed).toBe(true);
    expect(session.getSnapshot()).toEqual({
      phase: "waiting",
      status: "connecting",
      self: SELF,
      peer: null,
      localStream: session.getSnapshot().localStream,
      remoteStream: null,
      mediaState: { audioEnabled: true, videoEnabled: true },
      notice: "Grace left the meeting",
      rejection: null,
      endedReason: null,
    });
    expect(links).toHaveLength(1);
    expect(snapshots.at(-1)?.notice).toBe("Grace left the meeting");

    // Stale callbacks from the destroyed link are ignored.
    first.setStatus("connected");
    first.addRemoteTrack(new FakeMediaStreamTrack("audio"));
    expect(session.getSnapshot().status).toBe("connecting");
    expect(session.getSnapshot().remoteStream).toBeNull();

    // retry() has no link to retry now.
    session.retry();
    expect(first.retries).toBe(0);
  });

  it("dismissNotice clears the notice without touching anything else", async () => {
    const { session, signaling, snapshots } = await initiatorWithPeer();
    signaling().emit({ type: "peer-left", peerId: GRACE.id });
    const before = session.getSnapshot();

    session.dismissNotice();
    expect(session.getSnapshot()).toEqual({ ...before, notice: null });
    const count = snapshots.length;
    session.dismissNotice();
    expect(snapshots).toHaveLength(count);
  });

  it("ignores peer-left for an unknown peer or while not admitted", async () => {
    const fresh = createHarness();
    fresh.signaling().emit({ type: "peer-left", peerId: GRACE.id });
    expect(fresh.session.getSnapshot().phase).toBe("joining");
    expect(fresh.snapshots).toEqual([]);

    const { session, signaling, link } = await initiatorWithPeer();
    const snapshotsBefore = session.getSnapshot();
    signaling().emit({ type: "peer-left", peerId: "someone-else" });
    expect(session.getSnapshot()).toBe(snapshotsBefore);
    expect(link().destroyed).toBe(0);
  });

  it("a new peer after peer-left gets a fresh initiator PeerLink and clears the notice", async () => {
    const { session, signaling, links, fetchMock, link } = await initiatorWithPeer();
    signaling().emit({ type: "peer-left", peerId: GRACE.id });
    const first = link();

    signaling().emit({ type: "peer-joined", peer: LINUS });
    expect(session.getSnapshot()).toMatchObject({
      phase: "calling",
      peer: LINUS,
      status: "connecting",
      notice: null,
    });
    await flushMicrotasks();

    expect(links).toHaveLength(2);
    const second = links[1];
    expect(second).not.toBe(first);
    expect(second.role).toBe("initiator");
    expect(second.options.localStream).toBe(session.getSnapshot().localStream);
    expect(second.options.iceServers).toEqual(ICE_SERVERS);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(session.getSnapshot().remoteStream).toBe(second.remoteStream);

    second.sendOffer("v=0 offer-2");
    expect(signaling().sent.at(-1)).toEqual({ type: "offer", sdp: "v=0 offer-2" });
    expect(first.offersSent).toEqual(["v=0 offer-1"]);
  });

  it("peer-left before the PeerLink finished loading discards the pending link creation", async () => {
    let resolveFetch!: (servers: RTCIceServer[]) => void;
    const { session, signaling, fetchMock, links } = createHarness();
    fetchMock.mockReturnValueOnce(
      new Promise<RTCIceServer[]>((resolve) => {
        resolveFetch = resolve;
      }),
    );
    signaling().emit(joinedMessage(GRACE));
    signaling().emit({ type: "offer", from: GRACE.id, sdp: "v=0 offer" });
    signaling().emit({ type: "peer-left", peerId: GRACE.id });

    resolveFetch(ICE_SERVERS);
    await flushMicrotasks();

    expect(links).toEqual([]);
    expect(session.getSnapshot()).toMatchObject({
      phase: "waiting",
      peer: null,
      notice: "Grace left the meeting",
      remoteStream: null,
    });
  });
});

// ---------------------------------------------------------------------------
// Join rejections and errors
// ---------------------------------------------------------------------------

describe("CallSession: join rejections", () => {
  it.each([
    ["room-full", "This meeting is already full."],
    ["room-not-found", "Meeting not found."],
    ["invalid-name", "Please enter a display name."],
  ] as const)("error %s before admission stops media, leaves signaling, and exposes the rejection", (code, message) => {
    const { session, signaling, localStream, snapshots } = createHarness();
    const audio = trackOf(localStream as FakeMediaStream, "audio");
    const video = trackOf(localStream as FakeMediaStream, "video");

    signaling().emit({ type: "error", code, message });

    expect(session.getSnapshot()).toEqual({
      phase: "ended",
      status: "connecting",
      self: null,
      peer: null,
      localStream: null,
      remoteStream: null,
      mediaState: { audioEnabled: false, videoEnabled: false },
      notice: null,
      rejection: { code, message },
      endedReason: null,
    });
    expect(audio.stop).toHaveBeenCalledTimes(1);
    expect(video.stop).toHaveBeenCalledTimes(1);
    expect(audio.readyState).toBe("ended");
    expect(video.readyState).toBe("ended");
    expect(signaling().leaveCalls).toBe(1);

    // The server's follow-up close frame does not overwrite the rejection.
    const count = snapshots.length;
    signaling().emitClose({ code: 4002, reason: code, expected: false });
    expect(snapshots).toHaveLength(count);
    expect(session.getSnapshot().rejection).toEqual({ code, message });
    expect(session.getSnapshot().endedReason).toBeNull();

    // Nothing works after a rejection.
    expect(session.toggleAudio()).toBe(false);
    session.retry();
    session.leave();
    session.dismissNotice();
    expect(signaling().leaveCalls).toBe(1);
    expect(snapshots).toHaveLength(count);
  });

  it("ignores non-rejection errors before admission until the server closes the socket", () => {
    const { session, signaling, localStream, snapshots } = createHarness();
    const audio = trackOf(localStream as FakeMediaStream, "audio");

    signaling().emit({ type: "error", code: "invalid-message", message: "Bad message" });
    expect(session.getSnapshot().phase).toBe("joining");
    expect(session.getSnapshot().rejection).toBeNull();
    expect(audio.stop).not.toHaveBeenCalled();
    expect(snapshots).toHaveLength(0);

    signaling().emitClose({ code: 4000, reason: "invalid-message", expected: false });
    expect(session.getSnapshot()).toMatchObject({
      phase: "ended",
      endedReason: "connection-lost",
      rejection: null,
    });
    expect(audio.stop).toHaveBeenCalledTimes(1);
  });

  it("ignores errors after admission (e.g. no-peer races)", async () => {
    const { session, signaling, localStream, link } = await initiatorWithPeer();
    const snapshotsBefore = session.getSnapshot();

    signaling().emit({ type: "error", code: "no-peer", message: "No peer" });
    signaling().emit({ type: "error", code: "invalid-message", message: "Bad" });

    expect(session.getSnapshot()).toBe(snapshotsBefore);
    expect(session.getSnapshot().phase).toBe("calling");
    expect(trackOf(localStream as FakeMediaStream, "audio").stop).not.toHaveBeenCalled();
    expect(link().destroyed).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Unexpected close
// ---------------------------------------------------------------------------

describe("CallSession: unexpected signaling close", () => {
  it("ends the call with 'connection-lost', destroys the link, and releases local media", async () => {
    const { session, signaling, localStream, link, snapshots } = await initiatorWithPeer();
    const audio = trackOf(localStream as FakeMediaStream, "audio");
    const video = trackOf(localStream as FakeMediaStream, "video");
    link().addRemoteTrack(new FakeMediaStreamTrack("video"));
    link().setStatus("connected");

    signaling().emitClose({ code: 1006, reason: "network lost", expected: false });

    expect(session.getSnapshot()).toEqual({
      phase: "ended",
      status: "connecting",
      self: SELF,
      peer: null,
      localStream: null,
      remoteStream: null,
      mediaState: { audioEnabled: false, videoEnabled: false },
      notice: null,
      rejection: null,
      endedReason: "connection-lost",
    });
    expect(link().destroyed).toBe(1);
    expect(audio.stop).toHaveBeenCalledTimes(1);
    expect(video.stop).toHaveBeenCalledTimes(1);
    expect(signaling().leaveCalls).toBe(0);

    // Late events and link callbacks are ignored.
    const count = snapshots.length;
    signaling().emit({ type: "peer-joined", peer: LINUS });
    signaling().emit({ type: "error", code: "room-full", message: "full" });
    signaling().emitClose({ code: 1006, expected: false });
    link().setStatus("connected");
    link().addRemoteTrack(new FakeMediaStreamTrack("audio"));
    expect(snapshots).toHaveLength(count);
    expect(session.toggleAudio()).toBe(false);
    expect(link().retries).toBe(0);
  });

  it("ends with 'connection-lost' when the socket closes before admission", () => {
    const { session, signaling, localStream } = createHarness();
    const audio = trackOf(localStream as FakeMediaStream, "audio");

    signaling().emitClose({ code: 1006, expected: false });

    expect(session.getSnapshot()).toMatchObject({
      phase: "ended",
      endedReason: "connection-lost",
      rejection: null,
      localStream: null,
      remoteStream: null,
    });
    expect(audio.stop).toHaveBeenCalledTimes(1);
    expect(session.getSnapshot().self).toBeNull();

    // A late error message cannot turn this into a rejection.
    signaling().emit({ type: "error", code: "room-full", message: "full" });
    expect(session.getSnapshot().rejection).toBeNull();
  });

  it("ignores an expected close that arrives without leave() being called", async () => {
    const { session, signaling, link } = await initiatorWithPeer();
    const before = session.getSnapshot();

    signaling().emitClose({ code: 1000, reason: "Left", expected: true });

    expect(session.getSnapshot()).toBe(before);
    expect(link().destroyed).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Explicit leave
// ---------------------------------------------------------------------------

describe("CallSession: leave", () => {
  it("leave sends leave through signaling, destroys the link, stops tracks, and ends with 'left'", async () => {
    const { session, signaling, localStream, link, snapshots } = await initiatorWithPeer();
    const audio = trackOf(localStream as FakeMediaStream, "audio");
    const video = trackOf(localStream as FakeMediaStream, "video");
    link().addRemoteTrack(new FakeMediaStreamTrack("video"));
    link().setStatus("connected");

    session.leave();

    expect(session.getSnapshot()).toEqual({
      phase: "ended",
      status: "connecting",
      self: SELF,
      peer: null,
      localStream: null,
      remoteStream: null,
      mediaState: { audioEnabled: false, videoEnabled: false },
      notice: null,
      rejection: null,
      endedReason: "left",
    });
    expect(signaling().leaveCalls).toBe(1);
    // `leave` is sent by SignalingClient.leave(), not as a ClientMessage here.
    expect(signaling().sent.some((message) => message.type === "leave")).toBe(false);
    expect(link().destroyed).toBe(1);
    expect(audio.stop).toHaveBeenCalledTimes(1);
    expect(video.stop).toHaveBeenCalledTimes(1);
    expect(audio.readyState).toBe("ended");
    expect(video.readyState).toBe("ended");

    // Calling leave again or receiving the expected close changes nothing.
    const count = snapshots.length;
    session.leave();
    signaling().emitClose({ code: 1000, reason: "Left", expected: true });
    signaling().emitClose({ code: 1006, expected: false });
    signaling().emit({ type: "offer", from: GRACE.id, sdp: "v=0 late" });
    link().setStatus("connected");
    expect(snapshots).toHaveLength(count);
    expect(signaling().leaveCalls).toBe(1);
    expect(link().retries).toBe(0);
    expect(session.toggleAudio()).toBe(false);
    expect(session.hasTrack("audio")).toBe(false);
  });

  it("leave while joining closes signaling and stops media; a late joined is ignored", () => {
    const { session, signaling, localStream, snapshots } = createHarness();
    const audio = trackOf(localStream as FakeMediaStream, "audio");

    session.leave();

    expect(session.getSnapshot()).toMatchObject({
      phase: "ended",
      endedReason: "left",
      localStream: null,
      remoteStream: null,
      peer: null,
    });
    expect(signaling().leaveCalls).toBe(1);
    expect(audio.stop).toHaveBeenCalledTimes(1);

    const count = snapshots.length;
    signaling().emit(joinedMessage(null));
    signaling().emit({ type: "peer-joined", peer: GRACE });
    expect(snapshots).toHaveLength(count);
    expect(session.getSnapshot().phase).toBe("ended");
  });

  it("leave from the waiting state with a peer-left notice clears the notice", async () => {
    const { session, signaling } = await initiatorWithPeer();
    signaling().emit({ type: "peer-left", peerId: GRACE.id });

    session.leave();
    expect(session.getSnapshot()).toMatchObject({
      phase: "ended",
      endedReason: "left",
      notice: null,
    });
  });
});

// ---------------------------------------------------------------------------
// ICE server loading and retry
// ---------------------------------------------------------------------------

describe("CallSession: ICE servers and retry", () => {
  it("fetches ICE servers once per session and reuses the cached list for later peers", async () => {
    const { signaling, links, fetchMock, session } = await initiatorWithPeer();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    signaling().emit({ type: "peer-left", peerId: GRACE.id });
    signaling().emit({ type: "peer-joined", peer: LINUS });
    await flushMicrotasks();

    expect(links).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(links[1].options.iceServers).toEqual(ICE_SERVERS);
    expect(session.getSnapshot().phase).toBe("calling");
  });

  it("retry delegates to the current PeerLink when ICE servers are cached", async () => {
    const { session, link, fetchMock } = await initiatorWithPeer();

    session.retry();
    expect(link().retries).toBe(1);
    expect(link().events).toEqual(["retry"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("falls back to default STUN when the ICE fetch fails, then refetches and updates the link on manual retry", async () => {
    const { session, signaling, fetchMock, links, link, snapshots } = createHarness();
    fetchMock.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(TURN_ONLY);
    signaling().emit(joinedMessage(null));
    signaling().emit({ type: "peer-joined", peer: GRACE });
    await flushMicrotasks();

    expect(links).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(link().options.iceServers).toEqual(FALLBACK_ICE_SERVERS);

    link().setStatus("lost");
    const countBeforeRetry = snapshots.length;
    session.retry();
    expect(link().retries).toBe(0);
    await flushMicrotasks();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(link().iceServerUpdates).toEqual([TURN_ONLY]);
    expect(link().retries).toBe(1);
    expect(link().events).toEqual(["updateIceServers", "retry"]);
    expect(snapshots[countBeforeRetry]).toBeUndefined(); // retry itself does not emit

    // The refreshed list is now cached: further retries do not refetch.
    session.retry();
    expect(link().retries).toBe(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("still retries the link when the ICE refetch fails again", async () => {
    const { session, signaling, fetchMock, link } = createHarness();
    fetchMock.mockRejectedValue(new Error("offline"));
    signaling().emit(joinedMessage(null));
    signaling().emit({ type: "peer-joined", peer: GRACE });
    await flushMicrotasks();
    expect(link().options.iceServers).toEqual(FALLBACK_ICE_SERVERS);

    session.retry();
    await flushMicrotasks();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(link().iceServerUpdates).toEqual([]);
    expect(link().retries).toBe(1);
  });

  it("does not apply a late ICE fetch to a peer link that was already torn down", async () => {
    let resolveFetch!: (servers: RTCIceServer[]) => void;
    const { session, signaling, fetchMock, links } = createHarness();
    fetchMock.mockReturnValueOnce(
      new Promise<RTCIceServer[]>((resolve) => {
        resolveFetch = resolve;
      }),
    );
    signaling().emit(joinedMessage(null));
    signaling().emit({ type: "peer-joined", peer: GRACE });
    expect(links).toEqual([]);

    // Leaving tears the session down before the fetch resolves.
    session.leave();
    resolveFetch(ICE_SERVERS);
    await flushMicrotasks();

    expect(links).toEqual([]);
    expect(session.getSnapshot().endedReason).toBe("left");
  });

  it("does not construct a PeerLink when the session ends while waiting for ICE servers", async () => {
    let resolveFetch!: (servers: RTCIceServer[]) => void;
    const { session, signaling, fetchMock, links } = createHarness();
    fetchMock.mockReturnValueOnce(
      new Promise<RTCIceServer[]>((resolve) => {
        resolveFetch = resolve;
      }),
    );
    signaling().emit(joinedMessage(GRACE));
    signaling().emitClose({ code: 1006, expected: false });
    resolveFetch(ICE_SERVERS);
    await flushMicrotasks();

    expect(links).toEqual([]);
    expect(session.getSnapshot().endedReason).toBe("connection-lost");
  });
});

// ---------------------------------------------------------------------------
// Unload and dispose
// ---------------------------------------------------------------------------

describe("CallSession: page unload and dispose", () => {
  it("pagehide stops media, destroys the link, and leaves signaling", async () => {
    const { session, signaling, localStream, link, unloadTarget, snapshots } =
      await initiatorWithPeer();
    const audio = trackOf(localStream as FakeMediaStream, "audio");
    const video = trackOf(localStream as FakeMediaStream, "video");
    const count = snapshots.length;

    unloadTarget.dispatchEvent(new Event("pagehide"));

    expect(link().destroyed).toBe(1);
    expect(audio.stop).toHaveBeenCalledTimes(1);
    expect(video.stop).toHaveBeenCalledTimes(1);
    expect(signaling().leaveCalls).toBe(1);
    expect(snapshots).toHaveLength(count);

    // Further events, including beforeunload and dispose, do nothing.
    unloadTarget.dispatchEvent(new Event("beforeunload"));
    signaling().emitClose({ code: 1006, expected: false });
    signaling().emit({ type: "peer-joined", peer: LINUS });
    session.dispose();
    session.leave();
    expect(signaling().leaveCalls).toBe(1);
    expect(link().destroyed).toBe(1);
    expect(snapshots).toHaveLength(count);
  });

  it("beforeunload also releases resources", async () => {
    const { signaling, localStream, link, unloadTarget } = await initiatorWithPeer();
    const audio = trackOf(localStream as FakeMediaStream, "audio");

    unloadTarget.dispatchEvent(new Event("beforeunload"));

    expect(link().destroyed).toBe(1);
    expect(audio.stop).toHaveBeenCalledTimes(1);
    expect(signaling().leaveCalls).toBe(1);
  });

  it("registers pagehide and beforeunload on window by default", () => {
    const { signaling, localStream, session } = createHarness({ useWindow: true });
    const audio = trackOf(localStream as FakeMediaStream, "audio");

    window.dispatchEvent(new Event("pagehide"));

    expect(audio.stop).toHaveBeenCalledTimes(1);
    expect(signaling().leaveCalls).toBe(1);
    expect(session.getSnapshot().phase).toBe("joining");
  });

  it("dispose tears down without changing the snapshot, clears listeners, and is idempotent", async () => {
    const { session, signaling, localStream, link, snapshots, unloadTarget } =
      await initiatorWithPeer();
    const audio = trackOf(localStream as FakeMediaStream, "audio");
    const video = trackOf(localStream as FakeMediaStream, "video");
    const before = session.getSnapshot();
    const count = snapshots.length;

    session.dispose();

    expect(link().destroyed).toBe(1);
    expect(audio.stop).toHaveBeenCalledTimes(1);
    expect(video.stop).toHaveBeenCalledTimes(1);
    expect(signaling().leaveCalls).toBe(1);
    expect(session.getSnapshot()).toBe(before);
    expect(snapshots).toHaveLength(count);

    // Idempotent: a second dispose does not tear down or leave twice.
    session.dispose();
    expect(signaling().leaveCalls).toBe(1);
    expect(link().destroyed).toBe(1);

    // Window listeners were removed; unload events no longer reach the session.
    unloadTarget.dispatchEvent(new Event("pagehide"));
    expect(signaling().leaveCalls).toBe(1);

    // Listener subscriptions were cleared.
    signaling().emit({ type: "peer-left", peerId: GRACE.id });
    link().setStatus("connected");
    expect(snapshots).toHaveLength(count);
    expect(session.getSnapshot().status).toBe(before.status);
  });

  it("dispose works from the lobby before any peer arrives", () => {
    const { session, signaling, localStream, unloadTarget } = createHarness();
    const audio = trackOf(localStream as FakeMediaStream, "audio");

    session.dispose();

    expect(audio.stop).toHaveBeenCalledTimes(1);
    expect(signaling().leaveCalls).toBe(1);
    unloadTarget.dispatchEvent(new Event("pagehide"));
    expect(signaling().leaveCalls).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Real PeerLink integration (fake RTCPeerConnection underneath)
// ---------------------------------------------------------------------------

describe("CallSession + real PeerLink", () => {
  it("wires negotiation, candidates, remote tracks, status, and teardown end to end", async () => {
    const signals: FakeSignaling[] = [];
    const pcs: FakeRTCPeerConnection[] = [];
    const stream = avStream();
    const session = new CallSession({
      roomId: ROOM_ID,
      displayName: "Ada",
      localStream: stream as unknown as MediaStream,
      createSignaling: (handlers) => {
        const fake = new FakeSignaling(handlers);
        signals.push(fake);
        return fake;
      },
      fetchIceServers: () => Promise.resolve(ICE_SERVERS),
      createPeerLink: (options) =>
        new PeerLink({
          ...options,
          dependencies: {
            createPeerConnection: (configuration) => {
              const pc = new FakeRTCPeerConnection(configuration);
              pcs.push(pc);
              return pc as unknown as RTCPeerConnection;
            },
            createMediaStream: () => new FakeMediaStream() as unknown as MediaStream,
          },
        }),
      windowTarget: null,
    });
    const signaling = signals[0];

    signaling.emit(joinedMessage(null));
    signaling.emit({ type: "peer-joined", peer: GRACE });
    await flushMicrotasks();

    expect(pcs).toHaveLength(1);
    const pc = pcs[0];
    expect(pc.configuration).toEqual({ iceServers: ICE_SERVERS });
    expect(pc.addedTracks.map((entry) => entry.track.kind)).toEqual(["audio", "video"]);
    expect(signaling.sent.slice(2)).toEqual([{ type: "offer", sdp: "v=0 fake-offer-1" }]);

    // Local candidate + answer from the peer.
    pc.emitIceCandidate(
      new FakeIceCandidate({ candidate: "candidate:local", sdpMid: "0", sdpMLineIndex: 0 }),
    );
    signaling.emit({ type: "answer", from: GRACE.id, sdp: "v=0 remote-answer" });
    signaling.emit({
      type: "ice-candidate",
      from: GRACE.id,
      candidate: { ...CANDIDATE, candidate: "candidate:remote" },
    });
    await flushMicrotasks();
    expect(signaling.sent).toContainEqual({
      type: "ice-candidate",
      candidate: { candidate: "candidate:local", sdpMid: "0", sdpMLineIndex: 0 },
    });
    expect(pc.remoteDescriptionsSet).toEqual([{ type: "answer", sdp: "v=0 remote-answer" }]);
    expect(pc.addedCandidates).toEqual([
      expect.objectContaining({ candidate: "candidate:remote" }),
    ]);

    // Connection + remote media flow into the snapshot.
    pc.becomeConnected();
    expect(session.getSnapshot().status).toBe("connected");
    const remoteTrack = new FakeMediaStreamTrack("video");
    pc.emitTrack(remoteTrack);
    const remoteStream = session.getSnapshot().remoteStream as unknown as FakeMediaStream;
    expect(remoteStream.getTracks()).toEqual([remoteTrack]);

    // Peer leaves: PeerLink destroyed, connection closed, back to waiting.
    signaling.emit({ type: "peer-left", peerId: GRACE.id });
    expect(pc.closed).toBe(true);
    expect(session.getSnapshot()).toMatchObject({
      phase: "waiting",
      peer: null,
      remoteStream: null,
      notice: "Grace left the meeting",
    });
    expect(remoteTrack.stop).toHaveBeenCalledTimes(1);

    session.leave();
    expect(signaling.leaveCalls).toBe(1);
    expect(stream.getTracks().every((track) => track.readyState === "ended")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Helpers that need the harness
// ---------------------------------------------------------------------------

async function initiatorWithPeer() {
  const harness = createHarness();
  harness.signaling().emit(joinedMessage(null));
  harness.signaling().emit({ type: "peer-joined", peer: GRACE });
  await flushMicrotasks();
  harness.link().sendOffer("v=0 offer-1");
  return harness;
}

function snapshotPhase(snapshots: SessionSnapshot[]): string[] {
  return snapshots.map((snapshot) => snapshot.phase);
}
