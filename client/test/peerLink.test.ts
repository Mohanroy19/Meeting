import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CallStatus, RecoveryRole } from "../src/call/callState";
import { PeerLink } from "../src/call/peerLink";
import type { IceCandidateData } from "../src/call/protocol";
import {
  FakeIceCandidate,
  FakeMediaStream,
  FakeMediaStreamTrack,
  FakeRTCPeerConnection,
  flushMicrotasks,
} from "./fakes/webrtc";

const ICE_SERVERS: RTCIceServer[] = [{ urls: "stun:stun.example.test" }];

const CANDIDATE_1: IceCandidateData = {
  candidate: "candidate:1 1 udp 2122260223 192.0.2.1 54400 typ host",
  sdpMid: "0",
  sdpMLineIndex: 0,
  usernameFragment: "abcd",
};
const CANDIDATE_2: IceCandidateData = {
  candidate: "candidate:2 1 udp 2122260223 192.0.2.1 54401 typ host",
  sdpMid: "0",
  sdpMLineIndex: 0,
};

interface HarnessOptions {
  role: RecoveryRole;
  localStream?: FakeMediaStream | null;
  iceServers?: RTCIceServer[];
}

function createHarness(options: HarnessOptions) {
  const pcs: FakeRTCPeerConnection[] = [];
  const calls = {
    offers: [] as string[],
    answers: [] as string[],
    candidates: [] as IceCandidateData[],
    restartRequests: 0,
    statuses: [] as CallStatus[],
    remoteStreams: [] as FakeMediaStream[],
    errors: [] as unknown[],
  };
  const link = new PeerLink({
    role: options.role,
    iceServers: options.iceServers ?? ICE_SERVERS,
    localStream: (options.localStream ?? null) as unknown as MediaStream | null,
    sendOffer: (sdp) => calls.offers.push(sdp),
    sendAnswer: (sdp) => calls.answers.push(sdp),
    sendIceCandidate: (candidate) => calls.candidates.push(candidate),
    sendRestartRequest: () => {
      calls.restartRequests += 1;
    },
    onRemoteStream: (stream) => calls.remoteStreams.push(stream as unknown as FakeMediaStream),
    onStatusChange: (status) => calls.statuses.push(status),
    onError: (error) => calls.errors.push(error),
    dependencies: {
      createPeerConnection: (configuration) => {
        const pc = new FakeRTCPeerConnection(configuration);
        pcs.push(pc);
        return pc as unknown as RTCPeerConnection;
      },
      createMediaStream: () => new FakeMediaStream() as unknown as MediaStream,
    },
  });
  const pc = pcs[0];
  if (pc === undefined) throw new Error("PeerLink did not create an RTCPeerConnection");
  return { link, pc, calls, remote: link.remoteStream as unknown as FakeMediaStream };
}

function avStream(): FakeMediaStream {
  return new FakeMediaStream([
    new FakeMediaStreamTrack("audio"),
    new FakeMediaStreamTrack("video"),
  ]);
}

describe("PeerLink: initiator negotiation", () => {
  it("creates the peer connection with the session's ICE servers", () => {
    const { pc } = createHarness({ role: "initiator", iceServers: ICE_SERVERS });
    expect(pc.configuration).toEqual({ iceServers: ICE_SERVERS });
  });

  it("attaches local audio and video tracks, offers, and sends the offer SDP", async () => {
    const stream = avStream();
    const { link, pc, calls } = createHarness({ role: "initiator", localStream: stream });
    await flushMicrotasks();

    expect(pc.addedTracks.map((entry) => entry.track.kind)).toEqual(["audio", "video"]);
    expect(pc.addedTracks.every((entry) => entry.stream === stream)).toBe(true);
    expect(pc.transceivers).toEqual([]);
    expect(pc.createOfferCalls).toEqual([undefined]);
    expect(pc.localDescription).toEqual({ type: "offer", sdp: "v=0 fake-offer-1" });
    expect(calls.offers).toEqual(["v=0 fake-offer-1"]);
    expect(calls.answers).toEqual([]);
    expect(pc.log).toEqual([
      "addTrack:audio",
      "addTrack:video",
      "createOffer",
      "setLocalDescription:offer",
    ]);
    expect(link.status).toBe("connecting");
    expect(calls.errors).toEqual([]);
  });

  it("adds a recvonly transceiver for a missing video track (audio-only participant)", async () => {
    const stream = new FakeMediaStream([new FakeMediaStreamTrack("audio")]);
    const { pc, calls } = createHarness({ role: "initiator", localStream: stream });
    await flushMicrotasks();

    expect(pc.addedTracks.map((entry) => entry.track.kind)).toEqual(["audio"]);
    expect(pc.transceivers.map((t) => ({ kind: t.kind, direction: t.direction }))).toEqual([
      { kind: "video", direction: "recvonly" },
    ]);
    expect(pc.log).toEqual([
      "addTrack:audio",
      "addTransceiver:video:recvonly",
      "createOffer",
      "setLocalDescription:offer",
    ]);
    expect(calls.offers).toEqual(["v=0 fake-offer-1"]);
  });

  it("uses recvonly transceivers for both kinds when there is no local media", async () => {
    const { pc, calls } = createHarness({ role: "initiator", localStream: null });
    await flushMicrotasks();

    expect(pc.addedTracks).toEqual([]);
    expect(pc.transceivers.map((t) => `${t.kind}:${t.direction}`)).toEqual([
      "audio:recvonly",
      "video:recvonly",
    ]);
    expect(calls.offers).toEqual(["v=0 fake-offer-1"]);
  });

  it("treats ended local tracks as missing", async () => {
    const endedVideo = new FakeMediaStreamTrack("video", { readyState: "ended" });
    const stream = new FakeMediaStream([new FakeMediaStreamTrack("audio"), endedVideo]);
    const { pc } = createHarness({ role: "initiator", localStream: stream });
    await flushMicrotasks();

    expect(pc.addedTracks.map((entry) => entry.track.kind)).toEqual(["audio"]);
    expect(pc.transceivers.map((t) => `${t.kind}:${t.direction}`)).toEqual(["video:recvonly"]);
  });

  it("trickles local ICE candidates and skips null end-of-candidates events", async () => {
    const { pc, calls } = createHarness({ role: "initiator", localStream: avStream() });

    pc.emitIceCandidate(
      new FakeIceCandidate({
        candidate: CANDIDATE_1.candidate,
        sdpMid: "0",
        sdpMLineIndex: 0,
        usernameFragment: "abcd",
      }),
    );
    pc.emitIceCandidate(null);
    pc.emitIceCandidate(new FakeIceCandidate({ candidate: "candidate:3", sdpMid: null, sdpMLineIndex: null }));

    expect(calls.candidates).toEqual([
      CANDIDATE_1,
      { candidate: "candidate:3", sdpMid: null, sdpMLineIndex: null },
    ]);
    expect("usernameFragment" in calls.candidates[1]).toBe(false);
    await flushMicrotasks();
  });

  it("applies the remote answer to the initial offer", async () => {
    const { link, pc } = createHarness({ role: "initiator", localStream: avStream() });
    await flushMicrotasks();
    expect(pc.signalingState).toBe("have-local-offer");

    link.handleAnswer("v=0 remote-answer");
    await flushMicrotasks();

    expect(pc.remoteDescriptionsSet).toEqual([{ type: "answer", sdp: "v=0 remote-answer" }]);
    expect(pc.signalingState).toBe("stable");
  });

  it("answers a restart-request with an ICE-restart offer and applies its answer", async () => {
    const { link, pc, calls } = createHarness({ role: "initiator", localStream: avStream() });
    await flushMicrotasks();
    link.handleAnswer("v=0 answer-1");
    await flushMicrotasks();

    link.handleRestartRequest();
    await flushMicrotasks();

    expect(pc.createOfferCalls).toEqual([undefined, { iceRestart: true }]);
    expect(calls.offers).toEqual(["v=0 fake-offer-1", "v=0 fake-offer-2"]);
    expect(calls.answers).toEqual([]);
    expect(pc.signalingState).toBe("have-local-offer");

    link.handleAnswer("v=0 answer-2");
    await flushMicrotasks();
    expect(pc.signalingState).toBe("stable");
    expect(pc.remoteDescriptionsSet.map((d) => d.sdp)).toEqual(["v=0 answer-1", "v=0 answer-2"]);
  });

  it("reports ICE diagnostics with local and remote candidate-type counts", async () => {
    const { link, pc } = createHarness({ role: "initiator", localStream: avStream() });
    await flushMicrotasks();

    pc.emitIceCandidate(
      new FakeIceCandidate({ candidate: "candidate:1 1 udp 2122260223 192.168.1.5 5000 typ host" }),
    );
    pc.emitIceCandidate(
      new FakeIceCandidate({
        candidate: "candidate:2 1 udp 1686052607 203.0.113.9 5000 typ srflx raddr 192.168.1.5",
      }),
    );
    link.addRemoteCandidate({
      candidate: "candidate:3 1 udp 2122194687 192.168.1.9 6000 typ host",
      sdpMid: "0",
      sdpMLineIndex: 0,
    });
    pc.setIceConnectionState("disconnected");
    await flushMicrotasks();

    const diagnostics = link.getDiagnostics();
    expect(diagnostics).toContain("ICE disconnected");
    expect(diagnostics).toContain("gathering");
    expect(diagnostics).toContain("local candidates: host 1, srflx 1");
    expect(diagnostics).toContain("remote candidates: host 1");
  });

  it("re-gathers with an ICE restart when late ICE servers arrive on an unconnected initiator link", async () => {
    const { link, pc, calls } = createHarness({ role: "initiator", localStream: avStream() });
    await flushMicrotasks();
    expect(pc.createOfferCalls).toEqual([undefined]);
    // Simulate the initial offer/answer exchange having completed.
    pc.signalingState = "stable";

    const lateServers: RTCIceServer[] = [{ urls: "turn:turn.example.test", username: "u", credential: "c" }];
    link.updateIceServers(lateServers);
    await flushMicrotasks();

    expect(pc.setConfigurationCalls).toEqual([{ iceServers: lateServers }]);
    // setConfiguration alone does not re-gather: an iceRestart offer follows.
    expect(pc.createOfferCalls).toEqual([undefined, { iceRestart: true }]);
    expect(calls.offers).toHaveLength(2);
  });

  it("asks for a restart instead of offering when late ICE servers arrive on an answerer link", async () => {
    const { link, calls } = createHarness({
      role: "answerer",
      localStream: avStream(),
      iceServers: ICE_SERVERS,
    });
    await flushMicrotasks();
    link.updateIceServers(ICE_SERVERS);
    expect(calls.restartRequests).toBe(1);
    expect(calls.offers).toEqual([]);
  });

  it("attaches a camera acquired mid-call to the recvonly transceiver and sends a fresh offer", async () => {
    const stream = new FakeMediaStream([new FakeMediaStreamTrack("audio")]);
    const { link, pc, calls } = createHarness({ role: "initiator", localStream: stream });
    await flushMicrotasks();
    link.handleAnswer("v=0 answer-1");
    await flushMicrotasks();
    expect(pc.signalingState).toBe("stable");

    const video = new FakeMediaStreamTrack("video");
    const acquiredStream = new FakeMediaStream([video]);
    link.addLocalTrack("video", video as unknown as MediaStreamTrack, acquiredStream as unknown as MediaStream);
    await flushMicrotasks();

    expect(pc.log).toContain("replaceTrack:video");
    expect(pc.transceivers.find((t) => t.kind === "video")?.direction).toBe("sendrecv");
    expect(pc.transceivers.find((t) => t.kind === "video")?.sender.track).toBe(video);
    expect(calls.offers).toEqual(["v=0 fake-offer-1", "v=0 fake-offer-2"]);
    expect(pc.createOfferCalls).toEqual([undefined, undefined]);
    expect(calls.errors).toEqual([]);
  });

  it("ignores incoming offers on the initiator link", async () => {
    const { link, pc, calls } = createHarness({ role: "initiator", localStream: avStream() });
    await flushMicrotasks();

    link.handleOffer("v=0 unexpected-offer");
    await flushMicrotasks();

    expect(pc.remoteDescriptionsSet).toEqual([]);
    expect(calls.answers).toEqual([]);
    expect(pc.addedTracks).toHaveLength(2);
  });

  it("reports negotiation failures through onError and keeps processing later operations", async () => {
    const { link, pc, calls } = createHarness({ role: "initiator", localStream: avStream() });
    const failure = new Error("createOffer failed");
    pc.failNextCreateOffer = failure;

    await flushMicrotasks();
    expect(calls.offers).toEqual([]);
    expect(calls.errors).toEqual([failure]);

    link.handleRestartRequest();
    await flushMicrotasks();
    expect(calls.offers).toEqual(["v=0 fake-offer-1"]);
  });
});

describe("PeerLink: answerer negotiation", () => {
  it("waits for an offer without creating one or sending anything", async () => {
    const { pc, calls } = createHarness({ role: "answerer", localStream: avStream() });
    await flushMicrotasks();

    expect(pc.createOfferCalls).toEqual([]);
    expect(pc.remoteDescriptionsSet).toEqual([]);
    expect(calls.offers).toEqual([]);
    expect(calls.answers).toEqual([]);
    expect(pc.addedTracks).toEqual([]);
    expect(pc.log).toEqual([]);
  });

  it("sets the remote offer, attaches local tracks, then creates and sends the answer", async () => {
    const stream = avStream();
    const { link, pc, calls } = createHarness({ role: "answerer", localStream: stream });

    link.handleOffer("v=0 host-offer");
    await flushMicrotasks();

    expect(pc.log).toEqual([
      "setRemoteDescription:offer",
      "addTrack:audio",
      "addTrack:video",
      "createAnswer",
      "setLocalDescription:answer",
    ]);
    expect(pc.remoteDescriptionsSet).toEqual([{ type: "offer", sdp: "v=0 host-offer" }]);
    expect(pc.addedTracks.map((entry) => entry.track.kind)).toEqual(["audio", "video"]);
    expect(pc.addedTracks.every((entry) => entry.stream === stream)).toBe(true);
    expect(pc.transceivers).toEqual([]);
    expect(calls.answers).toEqual(["v=0 fake-answer-1"]);
    expect(calls.offers).toEqual([]);
    expect(pc.signalingState).toBe("stable");
  });

  it("answers without attaching tracks when there is no local media", async () => {
    const { link, pc, calls } = createHarness({ role: "answerer", localStream: null });

    link.handleOffer("v=0 host-offer");
    await flushMicrotasks();

    expect(pc.addedTracks).toEqual([]);
    expect(pc.transceivers).toEqual([]);
    expect(pc.log).toEqual([
      "setRemoteDescription:offer",
      "createAnswer",
      "setLocalDescription:answer",
    ]);
    expect(calls.answers).toEqual(["v=0 fake-answer-1"]);
  });

  it("queues remote candidates that arrive before the remote description and flushes them in order", async () => {
    const { link, pc } = createHarness({ role: "answerer", localStream: avStream() });

    link.addRemoteCandidate(CANDIDATE_1);
    link.addRemoteCandidate(CANDIDATE_2);
    await flushMicrotasks();
    expect(pc.addedCandidates).toEqual([]);
    expect(pc.log).toEqual([]);

    link.handleOffer("v=0 host-offer");
    await flushMicrotasks();

    expect(pc.addedCandidates).toEqual([
      {
        candidate: CANDIDATE_1.candidate,
        sdpMid: "0",
        sdpMLineIndex: 0,
        usernameFragment: "abcd",
      },
      {
        candidate: CANDIDATE_2.candidate,
        sdpMid: "0",
        sdpMLineIndex: 0,
        usernameFragment: null,
      },
    ]);
    // Candidates are applied only after the remote offer was set (and the answer sent).
    const offerIndex = pc.log.indexOf("setRemoteDescription:offer");
    const firstCandidateIndex = pc.log.indexOf("addIceCandidate");
    expect(offerIndex).toBe(0);
    expect(firstCandidateIndex).toBeGreaterThan(pc.log.indexOf("setLocalDescription:answer"));
  });

  it("adds candidates immediately once the remote description is in place", async () => {
    const { link, pc } = createHarness({ role: "answerer", localStream: avStream() });
    link.handleOffer("v=0 host-offer");
    await flushMicrotasks();

    link.addRemoteCandidate(CANDIDATE_2);
    await flushMicrotasks();

    expect(pc.addedCandidates).toHaveLength(1);
    expect(pc.addedCandidates[0]).toEqual({
      candidate: CANDIDATE_2.candidate,
      sdpMid: "0",
      sdpMLineIndex: 0,
      usernameFragment: null,
    });
  });

  it("reports failed addIceCandidate calls without dropping later candidates", async () => {
    const { link, pc, calls } = createHarness({ role: "answerer", localStream: avStream() });
    link.handleOffer("v=0 host-offer");
    await flushMicrotasks();

    const stale = new Error("stale candidate");
    pc.failNextAddIceCandidate = stale;
    link.addRemoteCandidate(CANDIDATE_1);
    link.addRemoteCandidate(CANDIDATE_2);
    await flushMicrotasks();

    expect(calls.errors).toEqual([stale]);
    expect(pc.addedCandidates).toEqual([
      {
        candidate: CANDIDATE_2.candidate,
        sdpMid: "0",
        sdpMLineIndex: 0,
        usernameFragment: null,
      },
    ]);
  });

  it("treats a second offer as an ICE-restart renegotiation without re-adding local tracks", async () => {
    const { link, pc, calls } = createHarness({ role: "answerer", localStream: avStream() });
    link.handleOffer("v=0 host-offer-1");
    await flushMicrotasks();
    expect(pc.signalingState).toBe("stable");

    link.handleOffer("v=0 host-restart-offer");
    await flushMicrotasks();

    expect(pc.remoteDescriptionsSet.map((d) => d.sdp)).toEqual([
      "v=0 host-offer-1",
      "v=0 host-restart-offer",
    ]);
    expect(pc.addedTracks).toHaveLength(2);
    expect(calls.answers).toEqual(["v=0 fake-answer-1", "v=0 fake-answer-2"]);
    expect(pc.signalingState).toBe("stable");
    expect(calls.errors).toEqual([]);
  });

  it("adds a camera acquired mid-call, asks the initiator to renegotiate, and never duplicates it", async () => {
    const stream = new FakeMediaStream([new FakeMediaStreamTrack("audio")]);
    const { link, pc, calls } = createHarness({ role: "answerer", localStream: stream });
    link.handleOffer("v=0 host-offer-1");
    await flushMicrotasks();
    expect(pc.addedTracks.map((entry) => entry.track.kind)).toEqual(["audio"]);

    const video = new FakeMediaStreamTrack("video");
    const acquiredStream = new FakeMediaStream([video]);
    link.addLocalTrack("video", video as unknown as MediaStreamTrack, acquiredStream as unknown as MediaStream);
    await flushMicrotasks();

    expect(pc.addedTracks.map((entry) => entry.track.kind)).toEqual(["audio", "video"]);
    expect(calls.restartRequests).toBe(1);

    // The initiator's renegotiation offer answers with the new track attached once.
    link.handleOffer("v=0 host-restart-offer");
    await flushMicrotasks();
    expect(pc.addedTracks.map((entry) => entry.track.kind)).toEqual(["audio", "video"]);
    expect(calls.answers).toEqual(["v=0 fake-answer-1", "v=0 fake-answer-2"]);
    expect(calls.errors).toEqual([]);
  });

  it("flushes candidates queued between the initial offer and the restart offer", async () => {
    const { link, pc } = createHarness({ role: "answerer", localStream: avStream() });
    link.handleOffer("v=0 host-offer-1");
    await flushMicrotasks();

    // Candidates for the restart arrive before the restart offer itself.
    link.addRemoteCandidate(CANDIDATE_2);
    await flushMicrotasks();
    expect(pc.addedCandidates).toHaveLength(1);

    link.handleOffer("v=0 host-restart-offer");
    await flushMicrotasks();
    expect(pc.addedCandidates).toHaveLength(1);
    expect(pc.remoteDescriptionsSet).toHaveLength(2);
  });

  it("ignores answers and restart-requests on the answerer link", async () => {
    const { link, pc } = createHarness({ role: "answerer", localStream: avStream() });
    link.handleOffer("v=0 host-offer");
    await flushMicrotasks();

    link.handleAnswer("v=0 unexpected-answer");
    link.handleRestartRequest();
    await flushMicrotasks();

    expect(pc.remoteDescriptionsSet).toHaveLength(1);
    expect(pc.createOfferCalls).toEqual([]);
  });
});

describe("PeerLink: remote media and cleanup", () => {
  it("adds remote tracks to remoteStream once and notifies listeners", async () => {
    const { pc, calls, remote, link } = createHarness({ role: "answerer", localStream: avStream() });
    const audio = new FakeMediaStreamTrack("audio");
    const video = new FakeMediaStreamTrack("video");

    pc.emitTrack(audio);
    expect(remote.getTracks()).toEqual([audio]);
    expect(calls.remoteStreams).toEqual([remote]);
    expect(link.remoteStream).toBe(remote as unknown as MediaStream);

    // Re-emitting the same track (e.g. after renegotiation) does not duplicate it.
    pc.emitTrack(audio);
    expect(remote.getTracks()).toEqual([audio]);
    expect(calls.remoteStreams).toHaveLength(1);

    pc.emitTrack(video);
    expect(remote.getTracks()).toEqual([audio, video]);
    expect(calls.remoteStreams).toHaveLength(2);
  });

  it("destroy closes the connection, clears handlers, and stops remote tracks", async () => {
    const { link, pc } = createHarness({ role: "initiator", localStream: avStream() });
    const remoteTrack = new FakeMediaStreamTrack("video");
    pc.emitTrack(remoteTrack);

    link.destroy();

    expect(pc.closed).toBe(true);
    expect(pc.onicecandidate).toBeNull();
    expect(pc.ontrack).toBeNull();
    expect(pc.onconnectionstatechange).toBeNull();
    expect(pc.oniceconnectionstatechange).toBeNull();
    expect(remoteTrack.stop).toHaveBeenCalledTimes(1);
    expect(remoteTrack.readyState).toBe("ended");
    expect(link.isDestroyed).toBe(true);

    // Idempotent.
    expect(() => link.destroy()).not.toThrow();
    expect(pc.closed).toBe(true);
  });

  it("ignores every late event after destroy", async () => {
    const { link, pc, calls, remote } = createHarness({ role: "answerer", localStream: avStream() });
    link.handleOffer("v=0 host-offer");
    await flushMicrotasks();
    const answersBefore = calls.answers.length;
    const candidatesBefore = calls.candidates.length;
    // Keep the handler references so we can prove the handlers themselves
    // ignore late events after destroy (not just that they were detached).
    const handlers = {
      ontrack: pc.ontrack,
      onicecandidate: pc.onicecandidate,
      onconnectionstatechange: pc.onconnectionstatechange,
      oniceconnectionstatechange: pc.oniceconnectionstatechange,
    };
    expect(handlers.ontrack).not.toBeNull();

    link.destroy();
    expect(pc.ontrack).toBeNull();
    handlers.ontrack?.({ track: new FakeMediaStreamTrack("audio") });
    handlers.onicecandidate?.({ candidate: new FakeIceCandidate({ candidate: "late" }) });
    handlers.onconnectionstatechange?.();
    handlers.oniceconnectionstatechange?.();
    link.handleOffer("v=0 late-offer");
    link.addRemoteCandidate(CANDIDATE_1);
    link.handleAnswer("v=0 late-answer");
    link.handleRestartRequest();
    link.retry();
    await flushMicrotasks();

    expect(calls.answers).toHaveLength(answersBefore);
    expect(calls.candidates).toHaveLength(candidatesBefore);
    expect(calls.restartRequests).toBe(0);
    expect(calls.statuses).toEqual([]);
    expect(remote.getTracks()).toEqual([]);
    expect(pc.addedCandidates).toEqual([]);
  });

  it("does not send the initial offer when destroyed before negotiation runs", async () => {
    const { link, pc, calls } = createHarness({ role: "initiator", localStream: avStream() });
    link.destroy();
    await flushMicrotasks();

    expect(pc.createOfferCalls).toEqual([]);
    expect(calls.offers).toEqual([]);
    expect(pc.closed).toBe(true);
    expect(calls.errors).toEqual([]);
  });

  it("ignores state changes before destroy when called on a closed connection", async () => {
    const { link, pc, calls } = createHarness({ role: "initiator", localStream: avStream() });
    await flushMicrotasks();
    link.handleAnswer("v=0 answer");
    await flushMicrotasks();

    pc.setConnectionState("closed");
    expect(link.status).toBe("connecting");
    expect(calls.statuses).toEqual([]);
  });
});

describe("PeerLink: connection recovery", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function initiatorConnected() {
    const harness = createHarness({ role: "initiator", localStream: avStream() });
    await flushMicrotasks();
    harness.link.handleAnswer("v=0 initial-answer");
    await flushMicrotasks();
    harness.pc.becomeConnected();
    return harness;
  }

  async function answererConnected() {
    const harness = createHarness({ role: "answerer", localStream: avStream() });
    harness.link.handleOffer("v=0 host-offer");
    await flushMicrotasks();
    harness.pc.becomeConnected();
    return harness;
  }

  it("goes connected → interrupted → connected and sends one ICE-restart offer after 2 s", async () => {
    const { link, pc, calls } = await initiatorConnected();
    expect(link.status).toBe("connected");
    expect(calls.statuses).toEqual(["connected"]);

    pc.setConnectionState("disconnected");
    expect(link.status).toBe("interrupted");
    expect(calls.statuses).toEqual(["connected", "interrupted"]);

    await vi.advanceTimersByTimeAsync(1_999);
    expect(calls.offers).toHaveLength(1);
    expect(pc.createOfferCalls).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(pc.createOfferCalls).toEqual([undefined, { iceRestart: true }]);
    expect(calls.offers).toEqual(["v=0 fake-offer-1", "v=0 fake-offer-2"]);

    // The answer to the restart offer arrives, then the connection recovers.
    link.handleAnswer("v=0 restart-answer");
    await flushMicrotasks();
    pc.becomeConnected();

    expect(link.status).toBe("connected");
    expect(calls.statuses).toEqual(["connected", "interrupted", "connected"]);
    expect(vi.getTimerCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls.offers).toHaveLength(2);
    expect(link.status).toBe("connected");
    expect(calls.errors).toEqual([]);
  });

  it("cancels the pending debounced restart when the connection recovers within 2 s", async () => {
    const { link, pc, calls } = await initiatorConnected();

    pc.setConnectionState("disconnected");
    await vi.advanceTimersByTimeAsync(1_000);
    pc.becomeConnected();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(calls.offers).toHaveLength(1);
    expect(link.status).toBe("connected");
    expect(calls.statuses).toEqual(["connected", "interrupted", "connected"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reports lost after 15 s interrupted (initiator) and stops automatic restarts", async () => {
    const { link, pc, calls } = await initiatorConnected();

    pc.setConnectionState("disconnected");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(calls.offers).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(12_999);
    expect(link.status).toBe("interrupted");
    await vi.advanceTimersByTimeAsync(1);
    expect(link.status).toBe("lost");
    expect(calls.statuses).toEqual(["connected", "interrupted", "lost"]);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls.offers).toHaveLength(2);
    expect(link.status).toBe("lost");
  });

  it("restarts immediately on failed and throttles further restarts to once per 3 s", async () => {
    const { link, pc, calls } = await initiatorConnected();

    pc.setConnectionState("failed");
    await flushMicrotasks();
    expect(calls.offers).toHaveLength(2);
    expect(pc.createOfferCalls[1]).toEqual({ iceRestart: true });
    expect(link.status).toBe("interrupted");

    link.handleAnswer("v=0 restart-answer-1");
    await flushMicrotasks();

    await vi.advanceTimersByTimeAsync(500);
    pc.setConnectionState("failed");
    await flushMicrotasks();
    expect(calls.offers).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(2_499);
    expect(calls.offers).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls.offers).toHaveLength(3);
    expect(pc.createOfferCalls).toEqual([
      undefined,
      { iceRestart: true },
      { iceRestart: true },
    ]);
    expect(calls.statuses).toEqual(["connected", "interrupted"]);
    expect(calls.errors).toEqual([]);
  });

  it("initiator retry after lost goes back to connecting, restarts ICE, and loses again after 15 s", async () => {
    const { link, pc, calls } = await initiatorConnected();
    pc.setConnectionState("disconnected");
    await vi.advanceTimersByTimeAsync(15_000);
    expect(link.status).toBe("lost");
    expect(calls.offers).toHaveLength(2);
    link.handleAnswer("v=0 restart-answer-1");
    await flushMicrotasks();

    link.retry();
    expect(link.status).toBe("connecting");
    await flushMicrotasks();
    expect(calls.offers).toHaveLength(3);
    expect(pc.createOfferCalls[2]).toEqual({ iceRestart: true });

    await vi.advanceTimersByTimeAsync(14_999);
    expect(link.status).toBe("connecting");
    await vi.advanceTimersByTimeAsync(1);
    expect(link.status).toBe("lost");

    link.handleAnswer("v=0 restart-answer-2");
    await flushMicrotasks();
    pc.becomeConnected();
    expect(link.status).toBe("connected");
    expect(calls.statuses).toEqual([
      "connected",
      "interrupted",
      "lost",
      "connecting",
      "lost",
      "connected",
    ]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls.offers).toHaveLength(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("answerer sends restart-request immediately on failed and throttles repeats", async () => {
    const { link, pc, calls } = await answererConnected();
    expect(link.status).toBe("connected");

    pc.setConnectionState("failed");
    await flushMicrotasks();
    expect(calls.restartRequests).toBe(1);
    expect(link.status).toBe("interrupted");

    await vi.advanceTimersByTimeAsync(1_000);
    pc.setConnectionState("failed");
    await flushMicrotasks();
    expect(calls.restartRequests).toBe(1);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(calls.restartRequests).toBe(2);
    expect(calls.offers).toEqual([]);
    expect(calls.answers).toEqual(["v=0 fake-answer-1"]);

    pc.becomeConnected();
    expect(link.status).toBe("connected");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("answerer sends restart-request 3 s after disconnected, then reports lost at 15 s", async () => {
    const { link, pc, calls } = await answererConnected();

    pc.setIceConnectionState("disconnected");
    expect(link.status).toBe("interrupted");
    await vi.advanceTimersByTimeAsync(2_999);
    expect(calls.restartRequests).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls.restartRequests).toBe(1);

    await vi.advanceTimersByTimeAsync(12_000);
    expect(link.status).toBe("lost");
    expect(calls.statuses).toEqual(["connected", "interrupted", "lost"]);
  });

  it("answerer retry sends another restart-request and re-arms the lost timer", async () => {
    const { link, pc, calls } = await answererConnected();
    pc.setConnectionState("failed");
    await vi.advanceTimersByTimeAsync(15_000);
    expect(link.status).toBe("lost");
    expect(calls.restartRequests).toBe(1);

    link.retry();
    expect(link.status).toBe("connecting");
    expect(calls.restartRequests).toBe(2);

    await vi.advanceTimersByTimeAsync(15_000);
    expect(link.status).toBe("lost");

    pc.becomeConnected();
    expect(link.status).toBe("connected");
    expect(calls.statuses).toEqual([
      "connected",
      "interrupted",
      "lost",
      "connecting",
      "lost",
      "connected",
    ]);
  });

  it("answerer cancels the pending restart-request when the connection recovers", async () => {
    const { link, pc, calls } = await answererConnected();
    pc.setConnectionState("disconnected");
    await vi.advanceTimersByTimeAsync(2_500);
    pc.becomeConnected();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(calls.restartRequests).toBe(0);
    expect(link.status).toBe("connected");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("treats ICE 'completed' as connected and ICE 'disconnected' as interrupted", async () => {
    const { link, pc, calls } = await initiatorConnected();

    pc.setIceConnectionState("disconnected");
    expect(link.status).toBe("interrupted");

    pc.setIceConnectionState("completed");
    expect(link.status).toBe("connected");
    expect(calls.statuses).toEqual(["connected", "interrupted", "connected"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("handles restart-request on the initiator: skips while a restart is in flight, throttles within 3 s", async () => {
    const { link, pc, calls } = await initiatorConnected();

    link.handleRestartRequest();
    await flushMicrotasks();
    expect(calls.offers).toHaveLength(2);
    expect(pc.createOfferCalls[1]).toEqual({ iceRestart: true });

    // No answer yet: a second request is ignored.
    link.handleRestartRequest();
    await flushMicrotasks();
    expect(calls.offers).toHaveLength(2);

    link.handleAnswer("v=0 restart-answer");
    await flushMicrotasks();
    expect(pc.signalingState).toBe("stable");

    // Within 3 s of the previous restart offer: throttled.
    link.handleRestartRequest();
    await flushMicrotasks();
    expect(calls.offers).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(3_000);
    link.handleRestartRequest();
    await flushMicrotasks();
    expect(calls.offers).toHaveLength(3);
    expect(pc.createOfferCalls[2]).toEqual({ iceRestart: true });
    expect(calls.errors).toEqual([]);
  });

  it("retries a throttled restart-request automatically instead of dropping it", async () => {
    const { link, pc, calls } = await initiatorConnected();

    link.handleRestartRequest();
    await flushMicrotasks();
    expect(calls.offers).toHaveLength(2);

    link.handleAnswer("v=0 restart-answer");
    await flushMicrotasks();
    expect(pc.signalingState).toBe("stable");

    // Within the 3 s throttle: previously dropped with no later attempt.
    link.handleRestartRequest();
    await flushMicrotasks();
    expect(calls.offers).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(3_000);
    await flushMicrotasks();
    expect(calls.offers).toHaveLength(3);
    expect(pc.createOfferCalls[2]).toEqual({ iceRestart: true });
    expect(calls.errors).toEqual([]);
  });

  it("clears the in-flight restart flag when the connection recovers", async () => {
    const { link, pc, calls } = await initiatorConnected();

    pc.setConnectionState("failed");
    await flushMicrotasks();
    expect(calls.offers).toHaveLength(2);
    // Connected without an answer arriving in between (e.g. the old path recovered).
    pc.becomeConnected();
    await vi.advanceTimersByTimeAsync(3_000);
    link.handleRestartRequest();
    await vi.advanceTimersByTimeAsync(0);
    // Still have-local-offer from the unanswered restart offer, so the
    // automatic guard skips; a manual retry forces a fresh offer instead.
    expect(calls.offers).toHaveLength(2);

    link.retry();
    link.retry();
    expect(link.status).toBe("connected");
    expect(calls.offers).toHaveLength(2);
  });

  it("removes every timer on destroy and ignores later timers and retries", async () => {
    const { link, pc, calls } = await initiatorConnected();
    pc.setConnectionState("disconnected");
    await vi.advanceTimersByTimeAsync(500);
    const statusesBefore = [...calls.statuses];

    link.destroy();
    await vi.advanceTimersByTimeAsync(120_000);
    link.retry();
    link.handleRestartRequest();
    await vi.advanceTimersByTimeAsync(120_000);

    expect(calls.offers).toHaveLength(1);
    expect(calls.statuses).toEqual(statusesBefore);
    expect(calls.errors).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    expect(pc.closed).toBe(true);
  });

  it("drops a queued restart if the link is destroyed before the offer is created", async () => {
    const { link, pc, calls } = await initiatorConnected();
    pc.setConnectionState("failed");
    link.destroy();
    await flushMicrotasks();

    expect(calls.offers).toHaveLength(1);
    expect(calls.errors).toEqual([]);
    expect(pc.createOfferCalls).toEqual([undefined]);
  });

  it("keeps working after a failed ICE-restart offer attempt", async () => {
    const { link, pc, calls } = await initiatorConnected();
    const failure = new Error("restart offer failed");
    pc.failNextCreateOffer = failure;

    pc.setConnectionState("failed");
    await flushMicrotasks();
    expect(calls.errors).toEqual([failure]);
    expect(calls.offers).toHaveLength(1);
    expect(link.status).toBe("interrupted");

    // A later failure (after the 3 s throttle) can try again.
    await vi.advanceTimersByTimeAsync(3_000);
    pc.setConnectionState("failed");
    await flushMicrotasks();
    expect(calls.offers).toHaveLength(2);
    expect(pc.createOfferCalls[2]).toEqual({ iceRestart: true });
  });
});
