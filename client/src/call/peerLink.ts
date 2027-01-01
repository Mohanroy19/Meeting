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

function countCandidateType(counts: Map<string, number>, candidate: string): void {
  const match = /\btyp\s+(\S+)/i.exec(candidate);
  if (match !== null) counts.set(match[1], (counts.get(match[1]) ?? 0) + 1);
}

function formatCandidateCounts(counts: Map<string, number>): string {
  if (counts.size === 0) return "none";
  const order = ["host", "srflx", "relay", "prflx"];
  const keys = [...counts.keys()].sort((a, b) => {
    const rank = (key: string): number => {
      const index = order.indexOf(key.toLowerCase());
      return index === -1 ? order.length : index;
    };
    return rank(a) - rank(b);
  });
  return keys.map((key) => `${key} ${counts.get(key)}`).join(", ");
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
  /** Tracks added via `pc.addTrack` (so renegotiation never duplicates them). */
  private readonly addedLocalTrackIds = new Set<string>();
  /** Tracks acquired mid-call, applied to the connection (and re-applied on renegotiation). */
  private readonly pendingLocalTracks = new Map<MediaKind, { track: MediaStreamTrack; stream: MediaStream }>();
  /** Set when a late track arrived while an offer was outstanding; honored once stable. */
  private pendingOfferAfterStable = false;
  private restartInFlight = false;
  private lastRestartAt: number | null = null;
  private restartRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private restartRetryAttempts = 0;
  private destroyed = false;
  /** ICE candidate types seen locally/remotely, for connection-failure diagnostics. */
  private readonly localCandidateTypes = new Map<string, number>();
  private readonly remoteCandidateTypes = new Map<string, number>();
  private lastIceState = "new";
  private lastConnectionState = "new";
  private lastIceGatheringState = "new";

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
      countCandidateType(this.localCandidateTypes, event.candidate.candidate);
      this.options.sendIceCandidate(serializeCandidate(event.candidate));
    };
    this.pc.onicegatheringstatechange = () => {
      if (this.destroyed) return;
      this.lastIceGatheringState = String(this.pc.iceGatheringState ?? "unknown");
    };
    this.lastIceGatheringState = String(this.pc.iceGatheringState ?? "unknown");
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
        // A recovered (or finally lost) link must not fire a stale restart retry.
        if (status === "connected" || status === "lost") this.cancelRestartRetry();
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
      this.enqueue(() => this.createAndSendOffer(false, true));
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
      await this.attachAnswererTracks();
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
      if (this.destroyed) return;
      // A track acquired while this answer was outstanding still needs its offer.
      if (this.pendingOfferAfterStable && this.pc.signalingState === "stable") {
        this.pendingOfferAfterStable = false;
        await this.createAndSendOffer(false);
      }
    });
  }

  /**
   * One-line ICE diagnostics for diagnosing a lost link: last ICE/connection
   * states plus how many local/remote candidates of each type (host, srflx,
   * relay) were ever seen. E.g. `relay 0` on both sides with srflx present
   * means TURN is unreachable; host candidates present but ICE failing on
   * the same LAN points at firewall/client-isolation blocking.
   */
  getDiagnostics(): string {
    return (
      `ICE ${this.lastIceState}, gathering ${this.lastIceGatheringState}, ` +
      `connection ${this.lastConnectionState}; ` +
      `local candidates: ${formatCandidateCounts(this.localCandidateTypes)}; ` +
      `remote candidates: ${formatCandidateCounts(this.remoteCandidateTypes)}`
    );
  }

  /** Queue a remote ICE candidate until the remote description is in place. */
  addRemoteCandidate(candidate: IceCandidateData): void {
    if (this.destroyed) return;
    countCandidateType(this.remoteCandidateTypes, candidate.candidate);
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
   * `/api/ice-servers` fetch failed/timed out and a later retry succeeded).
   * `setConfiguration` alone does not re-gather candidates, so a link that
   * is not yet connected also renegotiates with an ICE restart — otherwise
   * late-arriving TURN servers would never produce relay candidates and
   * cross-network peers would stay stuck on STUN-only host/srflx paths.
   */
  updateIceServers(iceServers: RTCIceServer[]): void {
    if (this.destroyed) return;
    try {
      this.pc.setConfiguration({ iceServers });
    } catch (error) {
      this.options.onError?.(error);
      return;
    }
    if (this.recovery.status === "connected") return;
    if (this.role === "initiator") {
      this.requestIceRestart(true);
    } else {
      this.options.sendRestartRequest();
    }
  }

  /**
   * Attach a camera/microphone track acquired mid-call (the participant
   * joined without that device, then started it from the call controls).
   * The initiator renegotiates with a fresh offer; the answerer applies
   * the track and asks the initiator to renegotiate via `restart-request`.
   */
  addLocalTrack(kind: MediaKind, track: MediaStreamTrack, stream: MediaStream): void {
    if (this.destroyed || track.readyState === "ended") return;
    this.pendingLocalTracks.set(kind, { track, stream });
    this.enqueue(async () => {
      if (this.destroyed) return;
      await this.applyLocalTrack(kind, track, stream);
      if (this.destroyed) return;
      if (this.role === "initiator") {
        if (this.pc.signalingState === "stable") {
          await this.createAndSendOffer(false);
        } else {
          this.pendingOfferAfterStable = true;
        }
      } else {
        this.options.sendRestartRequest();
      }
    });
  }

  /** Destroy the connection, clear every timer, and ignore all late events. */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.cancelRestartRetry();
    this.pendingOfferAfterStable = false;
    this.pendingLocalTracks.clear();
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

  private async createAndSendOffer(iceRestart: boolean, attachMedia = false): Promise<void> {
    if (this.destroyed) return;
    if (attachMedia) this.attachInitiatorMedia();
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
        this.addedLocalTrackIds.add(track.id);
      } else {
        this.pc.addTransceiver(kind, { direction: "recvonly" });
      }
    }
  }

  /**
   * Make sure every locally available track (initial lobby media plus any
   * acquired mid-call) is the sender on its transceiver before answering.
   * Runs on every offer: tracks are skipped when already attached, so
   * ICE-restart renegotiations never duplicate them.
   */
  private async attachAnswererTracks(): Promise<void> {
    for (const kind of MEDIA_KINDS) {
      if (this.destroyed) return;
      const pending = this.pendingLocalTracks.get(kind);
      const track =
        pending !== undefined && pending.track.readyState !== "ended"
          ? pending.track
          : liveTrack(this.options.localStream, kind);
      if (track === null) continue;
      const stream = pending?.stream ?? this.options.localStream;
      if (stream === null) continue;
      await this.applyLocalTrack(kind, track, stream);
    }
  }

  /**
   * Attach `track` to the connection: reuse the existing transceiver for
   * the kind when there is one (e.g. the recvonly transceiver created for a
   * participant who joined without a camera), otherwise `addTrack`.
   */
  private async applyLocalTrack(kind: MediaKind, track: MediaStreamTrack, stream: MediaStream): Promise<void> {
    const transceiver = this.findTransceiver(kind);
    if (transceiver !== null && transceiver.sender.track?.id === track.id) return;
    if (transceiver !== null) {
      await transceiver.sender.replaceTrack(track);
      transceiver.direction = "sendrecv";
      return;
    }
    if (this.addedLocalTrackIds.has(track.id)) return;
    this.pc.addTrack(track, stream);
    this.addedLocalTrackIds.add(track.id);
  }

  private findTransceiver(kind: MediaKind): RTCRtpTransceiver | null {
    if (typeof this.pc.getTransceivers !== "function") return null;
    for (const transceiver of this.pc.getTransceivers()) {
      if ((transceiver as { stopped?: boolean }).stopped === true) continue;
      const trackKind =
        transceiver.sender.track?.kind ??
        transceiver.receiver.track?.kind ??
        (transceiver as unknown as { kind?: string }).kind;
      if (trackKind === kind) return transceiver;
    }
    return null;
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
      if (this.pc.signalingState !== "stable") {
        // An offer/answer exchange is still outstanding. Dropping the
        // restart here left the link stuck in "Reconnecting…" with no
        // further attempt, so retry once signaling settles.
        this.scheduleRestartRetry(1_000);
        return;
      }
      if (this.lastRestartAt !== null && now - this.lastRestartAt < RESTART_MIN_INTERVAL_MS) {
        this.scheduleRestartRetry(RESTART_MIN_INTERVAL_MS - (now - this.lastRestartAt));
        return;
      }
    } else if (this.pc.signalingState !== "stable") {
      this.scheduleRestartRetry(1_000);
      return;
    }
    this.startIceRestart(now);
  }

  private startIceRestart(now: number): void {
    this.restartInFlight = true;
    this.lastRestartAt = now;
    this.enqueue(async () => {
      try {
        await this.createAndSendOffer(true);
      } catch (error) {
        this.restartInFlight = false;
        // The recovery layer only acts on new state signals, which may
        // never come — schedule one more attempt instead of giving up.
        this.scheduleRestartRetry(RESTART_MIN_INTERVAL_MS);
        throw error;
      }
    });
  }

  /** Bounded retry for a restart that could not run yet (unstable signaling, throttle, or a failed offer). */
  private scheduleRestartRetry(delayMs: number): void {
    if (this.destroyed || this.restartRetryTimer !== null) return;
    if (this.restartRetryAttempts >= 4) return;
    this.restartRetryAttempts += 1;
    this.restartRetryTimer = setTimeout(() => {
      this.restartRetryTimer = null;
      if (this.destroyed || this.restartInFlight) return;
      if (this.pc.signalingState !== "stable") {
        this.scheduleRestartRetry(1_000);
        return;
      }
      this.startIceRestart(Date.now());
    }, delayMs);
  }

  private cancelRestartRetry(): void {
    this.restartRetryAttempts = 0;
    if (this.restartRetryTimer !== null) {
      clearTimeout(this.restartRetryTimer);
      this.restartRetryTimer = null;
    }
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
    this.lastIceState = String(this.pc.iceConnectionState ?? "unknown");
    this.lastConnectionState = String(this.pc.connectionState ?? "unknown");
    const signal = signalFromPeerStates(this.pc.connectionState, this.pc.iceConnectionState);
    if (signal === "connected") this.restartInFlight = false;
    this.recovery.update(signal);
  }
}
