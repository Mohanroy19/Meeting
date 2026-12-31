import { vi } from "vitest";
import type { MediaKind } from "../../src/call/media";

let idCounter = 0;

function nextId(prefix: string): string {
  idCounter += 1;
  return `${prefix}-${idCounter}`;
}

/** Minimal MediaStreamTrack stand-in. */
export class FakeMediaStreamTrack {
  readonly id = nextId("track");
  readonly kind: MediaKind;
  enabled = true;
  readyState: MediaStreamTrackState = "live";
  readonly stop = vi.fn(() => {
    this.readyState = "ended";
  });

  constructor(kind: MediaKind, options: { enabled?: boolean; readyState?: MediaStreamTrackState } = {}) {
    this.kind = kind;
    if (options.enabled !== undefined) this.enabled = options.enabled;
    if (options.readyState !== undefined) this.readyState = options.readyState;
  }
}

/** Minimal MediaStream stand-in with real track bookkeeping. */
export class FakeMediaStream {
  readonly id = nextId("stream");
  private readonly tracks: FakeMediaStreamTrack[] = [];

  constructor(tracks: FakeMediaStreamTrack[] = []) {
    for (const track of tracks) this.tracks.push(track);
  }

  addTrack(track: FakeMediaStreamTrack): void {
    if (!this.tracks.includes(track)) this.tracks.push(track);
  }

  removeTrack(track: FakeMediaStreamTrack): void {
    const index = this.tracks.indexOf(track);
    if (index >= 0) this.tracks.splice(index, 1);
  }

  getTracks(): FakeMediaStreamTrack[] {
    return [...this.tracks];
  }

  getAudioTracks(): FakeMediaStreamTrack[] {
    return this.tracks.filter((track) => track.kind === "audio");
  }

  getVideoTracks(): FakeMediaStreamTrack[] {
    return this.tracks.filter((track) => track.kind === "video");
  }
}

/** Minimal RTCIceCandidate stand-in (supports `toJSON()` like the real one). */
export class FakeIceCandidate {
  readonly candidate: string;
  readonly sdpMid: string | null;
  readonly sdpMLineIndex: number | null;
  readonly usernameFragment: string | null;

  constructor(init: RTCIceCandidateInit = {}) {
    this.candidate = init.candidate ?? "";
    this.sdpMid = init.sdpMid ?? null;
    this.sdpMLineIndex = init.sdpMLineIndex ?? null;
    this.usernameFragment = init.usernameFragment ?? null;
  }

  toJSON(): RTCIceCandidateInit {
    return {
      candidate: this.candidate,
      sdpMid: this.sdpMid,
      sdpMLineIndex: this.sdpMLineIndex,
      usernameFragment: this.usernameFragment,
    };
  }
}

export interface FakeTransceiver {
  kind: MediaKind;
  direction: string;
  stopped: boolean;
  receiver: { track: FakeMediaStreamTrack };
  sender: {
    track: FakeMediaStreamTrack | null;
    replaceTrack: (track: FakeMediaStreamTrack | null) => Promise<void>;
  };
}

/**
 * Scriptable RTCPeerConnection stand-in: records every call and lets tests
 * drive ICE candidates, remote tracks, and connection states by hand.
 */
export class FakeRTCPeerConnection {
  configuration: RTCConfiguration;
  readonly setConfigurationCalls: RTCConfiguration[] = [];
  signalingState: RTCSignalingState = "stable";
  connectionState: RTCPeerConnectionState = "new";
  iceConnectionState: RTCIceConnectionState = "new";
  localDescription: RTCSessionDescriptionInit | null = null;
  remoteDescription: RTCSessionDescriptionInit | null = null;

  onicecandidate: ((event: { candidate: FakeIceCandidate | null }) => void) | null = null;
  ontrack: ((event: { track: FakeMediaStreamTrack }) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  oniceconnectionstatechange: (() => void) | null = null;

  /** Chronological method log, e.g. `createOffer`, `addTrack:audio`, `iceCandidate`. */
  readonly log: string[] = [];
  readonly addedTracks: Array<{ track: FakeMediaStreamTrack; stream: FakeMediaStream }> = [];
  readonly transceivers: FakeTransceiver[] = [];
  readonly addedCandidates: RTCIceCandidateInit[] = [];
  readonly createOfferCalls: Array<RTCOfferOptions | undefined> = [];
  readonly localDescriptionsSet: RTCSessionDescriptionInit[] = [];
  readonly remoteDescriptionsSet: RTCSessionDescriptionInit[] = [];
  readonly createAnswerCalls: number[] = [];
  closed = false;

  /** Failure injection for error-path tests (consumed by the next call). */
  failNextCreateOffer: Error | null = null;
  failNextSetLocalDescription: Error | null = null;
  failNextAddIceCandidate: Error | null = null;

  private sdpCounter = 0;

  constructor(configuration: RTCConfiguration = {}) {
    this.configuration = configuration;
  }

  addTrack(track: FakeMediaStreamTrack, stream: FakeMediaStream): void {
    this.log.push(`addTrack:${track.kind}`);
    this.addedTracks.push({ track, stream });
  }

  addTransceiver(kind: MediaKind, init?: { direction?: string }): FakeTransceiver {
    this.log.push(`addTransceiver:${kind}:${init?.direction ?? "sendrecv"}`);
    const transceiver: FakeTransceiver = {
      kind,
      direction: init?.direction ?? "sendrecv",
      stopped: false,
      receiver: { track: new FakeMediaStreamTrack(kind) },
      sender: {
        track: null,
        replaceTrack: async (track: FakeMediaStreamTrack | null) => {
          this.log.push(`replaceTrack:${kind}`);
          transceiver.sender.track = track;
        },
      },
    };
    this.transceivers.push(transceiver);
    return transceiver;
  }

  getTransceivers(): FakeTransceiver[] {
    return [...this.transceivers];
  }

  async createOffer(options?: RTCOfferOptions): Promise<RTCSessionDescriptionInit> {
    this.log.push(options?.iceRestart === true ? "createOffer:iceRestart" : "createOffer");
    this.createOfferCalls.push(options);
    if (this.failNextCreateOffer !== null) {
      const error = this.failNextCreateOffer;
      this.failNextCreateOffer = null;
      throw error;
    }
    this.sdpCounter += 1;
    return { type: "offer", sdp: `v=0 fake-offer-${this.sdpCounter}` };
  }

  async createAnswer(): Promise<RTCSessionDescriptionInit> {
    this.log.push("createAnswer");
    this.createAnswerCalls.push(this.sdpCounter);
    this.sdpCounter += 1;
    return { type: "answer", sdp: `v=0 fake-answer-${this.sdpCounter}` };
  }

  async setLocalDescription(description: RTCSessionDescriptionInit): Promise<void> {
    this.log.push(`setLocalDescription:${description.type ?? "?"}`);
    if (this.failNextSetLocalDescription !== null) {
      const error = this.failNextSetLocalDescription;
      this.failNextSetLocalDescription = null;
      throw error;
    }
    this.localDescriptionsSet.push(description);
    this.localDescription = description;
    if (description.type === "offer") this.signalingState = "have-local-offer";
    else if (description.type === "answer") this.signalingState = "stable";
  }

  async setRemoteDescription(description: RTCSessionDescriptionInit): Promise<void> {
    this.log.push(`setRemoteDescription:${description.type ?? "?"}`);
    this.remoteDescriptionsSet.push(description);
    this.remoteDescription = description;
    if (description.type === "offer") this.signalingState = "have-remote-offer";
    else if (description.type === "answer") this.signalingState = "stable";
  }

  async addIceCandidate(candidate: RTCIceCandidateInit): Promise<void> {
    if (this.failNextAddIceCandidate !== null) {
      const error = this.failNextAddIceCandidate;
      this.failNextAddIceCandidate = null;
      throw error;
    }
    this.log.push("addIceCandidate");
    this.addedCandidates.push(candidate);
  }

  setConfiguration(configuration: RTCConfiguration): void {
    this.log.push("setConfiguration");
    this.configuration = configuration;
    this.setConfigurationCalls.push(configuration);
  }

  close(): void {
    this.closed = true;
    this.connectionState = "closed";
    this.iceConnectionState = "closed";
    this.signalingState = "closed";
  }

  // --- Test drivers -------------------------------------------------------

  emitIceCandidate(candidate: FakeIceCandidate | null): void {
    if (candidate !== null) this.log.push("iceCandidate");
    this.onicecandidate?.({ candidate });
  }

  emitTrack(track: FakeMediaStreamTrack): void {
    this.log.push(`track:${track.kind}`);
    this.ontrack?.({ track });
  }

  setConnectionState(state: RTCPeerConnectionState): void {
    this.connectionState = state;
    this.onconnectionstatechange?.();
  }

  setIceConnectionState(state: RTCIceConnectionState): void {
    this.iceConnectionState = state;
    this.oniceconnectionstatechange?.();
  }

  /** Mark both state properties connected and notify listeners once. */
  becomeConnected(): void {
    const notifyPc = this.connectionState !== "connected";
    this.connectionState = "connected";
    this.iceConnectionState = "connected";
    if (notifyPc) this.onconnectionstatechange?.();
    this.oniceconnectionstatechange?.();
  }
}

/** Drain the microtask queue so promise-chained PeerLink operations finish. */
export async function flushMicrotasks(rounds = 40): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}
