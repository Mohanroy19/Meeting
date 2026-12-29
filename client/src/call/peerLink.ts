import {
  ConnectionRecovery,
  RESTART_MIN_INTERVAL_MS,
  signalFromPeerStates,
  type CallStatus,
  type RecoveryRole,
} from "./callState";
import { getTrack, type MediaKind } from "./media";
import type { IceCandidateData } from "./protocol";

/** Monotonic per-link epoch so late events from a destroyed link can be ignored. */
let nextLinkEpoch = 1;

/** Factories for the WebRTC globals, injectable so tests can run in jsdom. */
export interface PeerLinkDependencies {
  createPeerConnection: (configuration: RTCConfiguration) => RTCPeerConnection;
  createMediaStream: () => MediaStream;
}

export interface PeerLinkOptions {
  /** The initiator (already in the room) offers; the answerer waits for the offer. */
  role: RecoveryRole;
  iceServers: RTCIceServer[];
  localStream: MediaStream | null;
  sendOffer: (sdp: string) => void;
  sendAnswer: (sdp: string) => void;
  sendIceCandidate: (candidate: IceCandidateData) => void;
  /** Answerer only: ask the initiator to perform an ICE restart. */
  sendRestartRequest: () => void;
  /** Called whenever a new remote track is added to `remoteStream`. */
  onRemoteStream?: (stream: MediaStream) => void;
  onStatusChange?: (status: CallStatus) => void;
  /** Non-fatal negotiation/ICE errors (never thrown out of PeerLink). */
  onError?: (error: unknown) => void;
  dependencies?: Partial<PeerLinkDependencies>;
}

const MEDIA_KINDS: readonly MediaKind[] = ["audio", "video"];

function liveTrack(stream: MediaStream | null, kind: MediaKind): MediaStreamTrack | null {
  const track = getTrack(stream, kind);
  if (track === null || track.readyState === "ended") return null;
  return track;
}

function serializeCandidate(candidate: RTCIceCandidate): IceCandidateData {
  const json: RTCIceCandidateInit =
    typeof candidate.toJSON === "function"
      ? candidate.toJSON()
      : {
          candidate: candidate.candidate,
          sdpMid: candidate.sdpMid,
          sdpMLineIndex: candidate.sdpMLineIndex,
          usernameFragment: candidate.usernameFragment,
        };
  const data: IceCandidateData = {
    candidate: json.candidate ?? "",
    sdpMid: json.sdpMid ?? null,
    sdpMLineIndex: json.sdpMLineIndex ?? null,
  };
  if (typeof json.usernameFragment === "string") {
    data.usernameFragment = json.usernameFragment;
  }
  return data;
}

function candidateInit(candidate: IceCandidateData): RTCIceCandidateInit {
  return {
    candidate: candidate.candidate,
    sdpMid: candidate.sdpMid,
    sdpMLineIndex: candidate.sdpMLineIndex,
    usernameFragment: candidate.usernameFragment ?? null,
  };
}

/**
 * One RTCPeerConnection between this participant and one peer (design D7).
 *
 * Negotiation is glare-free by construction: only the initiator creates
 * offers (including ICE-restart offers); the answerer only answers and asks
 * the initiator to restart via `restart-request` if its own connection fails.
 *
 * All async operations run on a per-link promise chain, so a remote offer,
 * an answer, and trickled candidates are applied in the order they arrived.
 * A per-link epoch plus the `destroyed` flag make sure nothing from a
 * destroyed link can touch the connection or the signaling channel.
 */
export class PeerLink {
  readonly role: RecoveryRole;
  readonly epoch: number;
  readonly remoteStream: MediaStream;

  private readonly options: PeerLinkOptions;
  private readonly pc: RTCPeerConnection;
  private readonly recovery: ConnectionRecovery;
  private chain: Promise<void> = Promise.resolve();
  private pendingCandidates: IceCandidateData[] = [];
  private answererTracksAdded = false;
  private restartInFlight = false;
  private lastRestartAt: number | null = null;
  private destroyed = false;

  constructor(options: PeerLinkOptions) {
    this.options = options;
    this.role = options.role;
    this.epoch = nextLinkEpoch++;

    const createPeerConnection =
      options.dependencies?.createPeerConnection ??
      ((configuration: RTCConfiguration) => new RTCPeerConnection(configuration));
    const createMediaStream =
      options.dependencies?.createMediaStream ?? (() => new MediaStream());

    this.remoteStream = createMediaStream();
    this.pc = createPeerConnection({ iceServers: options.iceServers });

    this.pc.ontrack = (event: RTCTrackEvent) => {
      this.handleRemoteTrack(event.track);
    };
    this.pc.onicecandidate = (event: RTCPeerConnectionIceEvent) => {
      if (this.destroyed || event.candidate === null || event.candidate === undefined) return;
      this.options.sendIceCandidate(serializeCandidate(event.candidate));
    };
    this.pc.onconnectionstatechange = () => {
      this.handleStateChange();
    };
    this.pc.oniceconnectionstatechange = () => {
      this.handleStateChange();
    };

    this.recovery = new ConnectionRecovery({
      role: this.role,
      onStatusChange: (status) => {
        if (this.destroyed) return;
        this.options.onStatusChange?.(status);
      },
      onInitiatorRestart: () => {
        this.requestIceRestart(false);
      },
      onAnswererRestartRequest: () => {
        if (this.destroyed) return;
        this.options.sendRestartRequest();
      },
    });

    if (this.role === "initiator") {
      this.enqueue(() => this.createAndSendOffer(false));
    }
  }

  get status(): CallStatus {
    return this.recovery.status;
  }

  get isDestroyed(): boolean {
    return this.destroyed;
  }

  // -------------------------------------------------------------------------
  // Incoming signaling events
  // -------------------------------------------------------------------------

  /**
   * Handle a remote offer. For the answerer the first offer creates the
   * answer; later offers are ICE-restart renegotiations.
   */
  handleOffer(sdp: string): void {
    if (this.destroyed || this.role !== "answerer") return;
    this.enqueue(async () => {
      await this.pc.setRemoteDescription({ type: "offer", sdp });
      if (this.destroyed) return;
      this.attachAnswererTracks();
      if (this.destroyed) return;
      const answer = await this.pc.createAnswer();
      if (this.destroyed) return;
      await this.pc.setLocalDescription(answer);
      if (this.destroyed) return;
      const answerSdp = this.pc.localDescription?.sdp ?? answer.sdp;
      if (answerSdp === undefined) throw new Error("Answer did not produce SDP");
      this.options.sendAnswer(answerSdp);
      await this.flushPendingCandidates();
    });
  }

  /** Apply the initiator's answer (initial answer or answer to an ICE-restart offer). */
  handleAnswer(sdp: string): void {
    if (this.destroyed || this.role !== "initiator") return;
    this.enqueue(async () => {
      await this.pc.setRemoteDescription({ type: "answer", sdp });
      this.restartInFlight = false;
      if (this.destroyed) return;
      await this.flushPendingCandidates();
    });
  }

  /** Queue a remote ICE candidate until the remote description is in place. */
  addRemoteCandidate(candidate: IceCandidateData): void {
    if (this.destroyed) return;
    this.enqueue(async () => {
      if (this.pc.remoteDescription === null) {
        this.pendingCandidates.push(candidate);
        return;
      }
      await this.addCandidateSafely(candidate);
    });
  }

  /** The answerer asked for an ICE restart: answer with a fresh offer. */
  handleRestartRequest(): void {
    if (this.destroyed || this.role !== "initiator") return;
    this.requestIceRestart(false);
  }

  /** Manual retry from the connection-lost overlay (immediate, bypasses throttles). */
  retry(): void {
    if (this.destroyed) return;
    this.recovery.retry();
  }

  /**
   * Replace the ICE server list on the live connection (used when the initial
   * `/api/ice-servers` fetch failed and a later retry succeeded).
   */
  updateIceServers(iceServers: RTCIceServer[]): void {
    if (this.destroyed) return;
    try {
      this.pc.setConfiguration({ iceServers });
    } catch (error) {
      this.options.onError?.(error);
    }
  }

  /** Destroy the connection, clear every timer, and ignore all late events. */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.recovery.destroy();
    this.pendingCandidates = [];

    try {
      this.pc.onicecandidate = null;
      this.pc.ontrack = null;
      this.pc.onconnectionstatechange = null;
      this.pc.oniceconnectionstatechange = null;
    } catch {
      // Ignore fakes or implementations that reject handler resets.
    }
    try {
      this.pc.close();
    } catch {
      // Closing an already-closed connection is harmless.
    }
    for (const track of this.remoteStream.getTracks()) {
      try {
        track.stop();
      } catch {
        // Ignore already-ended tracks.
      }
    }
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private enqueue(operation: () => Promise<void>): Promise<void> {
    const epoch = this.epoch;
    const run = this.chain.then(async () => {
      if (!this.isCurrent(epoch)) return;
      try {
        await operation();
      } catch (error) {
        if (this.isCurrent(epoch)) this.options.onError?.(error);
      }
    });
    this.chain = run;
    return run;
  }

  private isCurrent(epoch: number): boolean {
    return !this.destroyed && this.epoch === epoch;
  }

  private async createAndSendOffer(iceRestart: boolean): Promise<void> {
    if (this.destroyed) return;
    if (!iceRestart) this.attachInitiatorMedia();
    if (this.destroyed) return;
    const offer = iceRestart ? await this.pc.createOffer({ iceRestart: true }) : await this.pc.createOffer();
    if (this.destroyed) return;
    await this.pc.setLocalDescription(offer);
    if (this.destroyed) return;
    const sdp = this.pc.localDescription?.sdp ?? offer.sdp;
    if (sdp === undefined) throw new Error("Offer did not produce SDP");
    this.options.sendOffer(sdp);
  }

  private attachInitiatorMedia(): void {
    const stream = this.options.localStream;
    for (const kind of MEDIA_KINDS) {
      const track = liveTrack(stream, kind);
      if (track !== null && stream !== null) {
        this.pc.addTrack(track, stream);
      } else {
        this.pc.addTransceiver(kind, { direction: "recvonly" });
      }
    }
  }

  private attachAnswererTracks(): void {
    if (this.answererTracksAdded) return;
    this.answererTracksAdded = true;
    const stream = this.options.localStream;
    if (stream === null) return;
    for (const kind of MEDIA_KINDS) {
      const track = liveTrack(stream, kind);
      if (track !== null) this.pc.addTrack(track, stream);
    }
  }

  private async addCandidateSafely(candidate: IceCandidateData): Promise<void> {
    try {
      await this.pc.addIceCandidate(candidateInit(candidate));
    } catch (error) {
      if (!this.destroyed) this.options.onError?.(error);
    }
  }

  private async flushPendingCandidates(): Promise<void> {
    while (!this.destroyed && this.pendingCandidates.length > 0) {
      const candidate = this.pendingCandidates.shift();
      if (candidate === undefined) break;
      await this.addCandidateSafely(candidate);
    }
  }

  private requestIceRestart(force: boolean): void {
    if (this.destroyed || this.role !== "initiator") return;
    const now = Date.now();
    if (!force) {
      if (this.restartInFlight) return;
      if (this.pc.signalingState !== "stable") return;
      if (this.lastRestartAt !== null && now - this.lastRestartAt < RESTART_MIN_INTERVAL_MS) return;
    }
    this.restartInFlight = true;
    this.lastRestartAt = now;
    this.enqueue(async () => {
      try {
        await this.createAndSendOffer(true);
      } catch (error) {
        this.restartInFlight = false;
        throw error;
      }
    });
  }

  private handleRemoteTrack(track: MediaStreamTrack): void {
    if (this.destroyed) return;
    const alreadyAdded = this.remoteStream.getTracks().some((existing) => existing.id === track.id);
    if (alreadyAdded) return;
    this.remoteStream.addTrack(track);
    this.options.onRemoteStream?.(this.remoteStream);
  }

  private handleStateChange(): void {
    if (this.destroyed) return;
    const signal = signalFromPeerStates(this.pc.connectionState, this.pc.iceConnectionState);
    if (signal === "connected") this.restartInFlight = false;
    this.recovery.update(signal);
  }
}
