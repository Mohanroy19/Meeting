import { getIceServers as fetchIceServersFromApi } from "../lib/api";
import type { CallStatus, RecoveryRole } from "./callState";
import { deriveMediaState, setTrackEnabled, stopAllTracks, type MediaKind } from "./media";
import { PeerLink, type PeerLinkOptions } from "./peerLink";
import type {
  ClientMessage,
  IceCandidateData,
  MediaState,
  ParticipantInfo,
  PeerInfo,
  ServerMessage,
} from "./protocol";
import {
  SignalingClient,
  type SignalingCloseInfo,
  type SignalingHandlers,
} from "./signaling";

export type SessionPhase = "joining" | "waiting" | "calling" | "ended";

export type EndedReason = "left" | "connection-lost";

export type JoinRejectionCode = "room-full" | "room-not-found" | "invalid-name";

export interface JoinRejection {
  code: JoinRejectionCode;
  message: string;
}

/** Immutable view of a call session, replaced on every change. */
export interface SessionSnapshot {
  /** `joining` until the server admits us; `ended` after leaving, a rejection, or a lost connection. */
  phase: SessionPhase;
  /** Peer connection status; only meaningful while `calling`. */
  status: CallStatus;
  self: ParticipantInfo | null;
  peer: PeerInfo | null;
  /** Local camera/mic stream (owned by the session once it is constructed). */
  localStream: MediaStream | null;
  /** Remote stream of the current peer, or null while waiting/ended. */
  remoteStream: MediaStream | null;
  /** Local signaled state: which local tracks are live and enabled. */
  mediaState: MediaState;
  /** Transient room notice, e.g. "<name> left the meeting". */
  notice: string | null;
  /** Set when the server refused the join; the room page switches to full/not-found. */
  rejection: JoinRejection | null;
  endedReason: EndedReason | null;
}

/** Narrow transport surface used by CallSession (SignalingClient in production). */
export interface SignalingLike {
  send(message: ClientMessage): boolean;
  leave(): void;
}

/** Narrow peer-link surface used by CallSession (PeerLink in production). */
export interface PeerLinkLike {
  readonly role: RecoveryRole;
  readonly remoteStream: MediaStream;
  readonly status: CallStatus;
  readonly isDestroyed: boolean;
  handleOffer(sdp: string): void;
  handleAnswer(sdp: string): void;
  addRemoteCandidate(candidate: IceCandidateData): void;
  handleRestartRequest(): void;
  retry(): void;
  updateIceServers(iceServers: RTCIceServer[]): void;
  destroy(): void;
}

/** Used when `/api/ice-servers` cannot be reached so the call can still try host/STUN candidates. */
export const FALLBACK_ICE_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
];

export interface CallSessionOptions {
  roomId: string;
  displayName: string;
  /** Stream acquired in the lobby (or null for receive-only). The session stops its tracks on exit. */
  localStream: MediaStream | null;
  /** Test seams. */
  createSignaling?: (handlers: SignalingHandlers) => SignalingLike;
  fetchIceServers?: () => Promise<RTCIceServer[]>;
  createPeerLink?: (options: PeerLinkOptions) => PeerLinkLike;
  windowTarget?: Pick<Window, "addEventListener" | "removeEventListener"> | null;
}

type PeerSignalMessage = Extract<
  ServerMessage,
  { type: "offer" | "answer" | "ice-candidate" | "restart-request" }
>;

const JOIN_REJECTION_CODES: ReadonlySet<string> = new Set<JoinRejectionCode>([
  "room-full",
  "room-not-found",
  "invalid-name",
]);

const EMPTY_MEDIA_STATE: MediaState = { audioEnabled: false, videoEnabled: false };

function isJoinRejectionCode(code: string): code is JoinRejectionCode {
  return JOIN_REJECTION_CODES.has(code);
}

/**
 * Non-React owner of one meeting seat (design D7): the signaling socket, the
 * local media stream, and the per-peer PeerLink. React reads it through
 * `subscribe` / `getSnapshot` (wired up by `useCallSession`).
 *
 * Fixed initiator role: the participant already in the room offers when a
 * newcomer arrives (`peer-joined`); the newcomer (`joined` with a peer) is the
 * answerer. Only the initiator ever creates offers, including ICE restarts.
 */
export class CallSession {
  readonly roomId: string;

  private readonly displayName: string;
  private readonly createPeerLinkImpl: (options: PeerLinkOptions) => PeerLinkLike;
  private readonly fetchIceServersImpl: () => Promise<RTCIceServer[]>;
  private readonly windowTarget: Pick<Window, "addEventListener" | "removeEventListener"> | null;

  private readonly listeners = new Set<(snapshot: SessionSnapshot) => void>();
  private signaling: SignalingLike | null = null;
  private link: PeerLinkLike | null = null;
  private localStream: MediaStream | null;
  private snapshot: SessionSnapshot;

  private admitted = false;
  private finished = false;
  private disposed = false;
  /** Bumped whenever the current peer link is torn down; stale async work checks it. */
  private generation = 0;
  /** Signals for the current peer that arrived while its PeerLink was still being created. */
  private pendingSignals: PeerSignalMessage[] = [];

  private iceServers: RTCIceServer[] | null = null;
  private iceServersRequest: Promise<RTCIceServer[] | null> | null = null;

  constructor(options: CallSessionOptions) {
    this.roomId = options.roomId;
    this.displayName = options.displayName;
    this.localStream = options.localStream;
    this.createPeerLinkImpl = options.createPeerLink ?? ((linkOptions) => new PeerLink(linkOptions));
    this.fetchIceServersImpl = options.fetchIceServers ?? fetchIceServersFromApi;
    this.windowTarget =
      options.windowTarget === undefined
        ? typeof window !== "undefined"
          ? window
          : null
        : options.windowTarget;

    this.snapshot = {
      phase: "joining",
      status: "connecting",
      self: null,
      peer: null,
      localStream: this.localStream,
      remoteStream: null,
      mediaState: deriveMediaState(this.localStream),
      notice: null,
      rejection: null,
      endedReason: null,
    };

    this.windowTarget?.addEventListener("pagehide", this.handlePageHide);
    this.windowTarget?.addEventListener("beforeunload", this.handlePageHide);

    const createSignaling =
      options.createSignaling ??
      ((handlers: SignalingHandlers): SignalingLike => new SignalingClient(handlers));
    this.signaling = createSignaling({
      onMessage: (message) => this.handleMessage(message),
      onClose: (info) => this.handleClose(info),
      onMalformedMessage: () => {
        // Ignore frames that are not valid server messages; the server closes
        // the socket itself if the protocol is violated.
      },
    });
    this.send({ type: "join", roomId: this.roomId, name: this.displayName });
  }

  // -------------------------------------------------------------------------
  // Subscription API (stable references for useSyncExternalStore)
  // -------------------------------------------------------------------------

  readonly getSnapshot = (): SessionSnapshot => this.snapshot;

  readonly subscribe = (listener: (snapshot: SessionSnapshot) => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  // -------------------------------------------------------------------------
  // Public controls
  // -------------------------------------------------------------------------

  /** True when a local live track of the kind exists (so toggles are meaningful). */
  hasTrack(kind: MediaKind): boolean {
    const stream = this.localStream;
    if (stream === null) return false;
    const tracks = kind === "audio" ? stream.getAudioTracks() : stream.getVideoTracks();
    const track = tracks[0];
    return track !== undefined && track.readyState !== "ended";
  }

  /** Enable/disable the local microphone track, update the snapshot, and signal the peer. */
  setAudioEnabled(enabled: boolean): boolean {
    return this.updateTrack("audio", enabled);
  }

  /** Enable/disable the local camera track, update the snapshot, and signal the peer. */
  setVideoEnabled(enabled: boolean): boolean {
    return this.updateTrack("video", enabled);
  }

  toggleAudio(): boolean {
    return this.setAudioEnabled(!this.snapshot.mediaState.audioEnabled);
  }

  toggleVideo(): boolean {
    return this.setVideoEnabled(!this.snapshot.mediaState.videoEnabled);
  }

  /** Clear the transient room notice (e.g. "<name> left the meeting"). */
  dismissNotice(): void {
    if (this.finished || this.snapshot.notice === null) return;
    this.update({ ...this.snapshot, notice: null });
  }

  /**
   * Retry a lost connection: the initiator sends an ICE-restart offer, the
   * answerer sends a `restart-request`. If the initial ICE-server fetch failed,
   * it is retried first and the new servers are applied to the live connection.
   */
  retry(): void {
    const link = this.link;
    if (this.finished || link === null || link.isDestroyed) return;

    if (this.iceServers !== null) {
      link.retry();
      return;
    }
    const generation = this.generation;
    void this.loadIceServers().then((servers) => {
      if (this.finished || generation !== this.generation || this.link !== link) return;
      if (servers !== null) link.updateIceServers(servers);
      link.retry();
    });
  }

  /** Leave the meeting: tell the server, stop local media, close the socket, show "You left". */
  leave(): void {
    if (this.finished) return;
    this.finished = true;
    this.admitted = false;
    this.destroyLink();
    this.stopLocalMedia();
    this.safeLeaveSignaling();
    this.update({
      ...this.snapshot,
      phase: "ended",
      status: "connecting",
      peer: null,
      localStream: null,
      remoteStream: null,
      mediaState: EMPTY_MEDIA_STATE,
      notice: null,
      rejection: null,
      endedReason: "left",
    });
  }

  /**
   * Release everything without changing the snapshot (component unmount).
   * Idempotent; sends `leave` so the server frees the seat immediately.
   */
  dispose(): void {
    if (this.disposed) return;
    const wasFinished = this.finished;
    this.disposed = true;
    this.finished = true;
    this.admitted = false;
    this.windowTarget?.removeEventListener("pagehide", this.handlePageHide);
    this.windowTarget?.removeEventListener("beforeunload", this.handlePageHide);
    this.destroyLink();
    this.stopLocalMedia();
    // An already-finished session (left, rejected, or closed) has notified the
    // server / closed its socket; only an active session needs to send `leave`.
    if (!wasFinished) this.safeLeaveSignaling();
    this.listeners.clear();
  }

  // -------------------------------------------------------------------------
  // Signaling events
  // -------------------------------------------------------------------------

  private handleMessage(message: ServerMessage): void {
    if (this.finished) return;

    switch (message.type) {
      case "joined": {
        if (this.admitted) return;
        this.admitted = true;
        const peer = message.peer;
        this.update({
          ...this.snapshot,
          phase: peer === null ? "waiting" : "calling",
          status: "connecting",
          self: message.self,
          peer,
          remoteStream: null,
          notice: null,
        });
        // Initial media state goes out immediately after admission so a peer
        // that joined first has accurate mute/camera indicators.
        this.send({
          type: "media-state",
          audioEnabled: this.snapshot.mediaState.audioEnabled,
          videoEnabled: this.snapshot.mediaState.videoEnabled,
        });
        if (peer !== null) {
          void this.startPeerLink("answerer");
        }
        return;
      }
      case "peer-joined": {
        if (!this.admitted) return;
        // Normally there is no existing link; if there is one, drop it first.
        this.destroyLink();
        const peer = message.peer;
        this.update({
          ...this.snapshot,
          phase: "calling",
          status: "connecting",
          peer,
          remoteStream: null,
          notice: null,
        });
        void this.startPeerLink("initiator");
        return;
      }
      case "peer-left": {
        const left = this.snapshot.peer;
        if (!this.admitted || left === null || left.id !== message.peerId) return;
        this.destroyLink();
        this.update({
          ...this.snapshot,
          phase: "waiting",
          status: "connecting",
          peer: null,
          remoteStream: null,
          notice: `${left.name} left the meeting`,
        });
        return;
      }
      case "offer":
      case "answer":
      case "ice-candidate":
      case "restart-request": {
        const peer = this.snapshot.peer;
        if (peer === null || message.from !== peer.id) return;
        const link = this.link;
        if (link === null) {
          // The PeerLink for this peer is still waiting for ICE servers.
          this.pendingSignals.push(message);
          return;
        }
        this.dispatchPeerSignal(link, message);
        return;
      }
      case "media-state": {
        const peer = this.snapshot.peer;
        if (peer === null || message.from !== peer.id) return;
        this.update({
          ...this.snapshot,
          peer: {
            ...peer,
            mediaState: { audioEnabled: message.audioEnabled, videoEnabled: message.videoEnabled },
          },
        });
        return;
      }
      case "error": {
        if (this.admitted) return; // benign races (e.g. no-peer just after peer-left)
        if (isJoinRejectionCode(message.code)) {
          this.finishWithRejection(message.code, message.message);
        }
        // Other pre-admission errors are followed by a server close, which is
        // handled as an unexpected close ("Connection lost").
        return;
      }
    }
  }

  private handleClose(info: SignalingCloseInfo): void {
    if (this.finished || info.expected) return;
    this.finishEnded("connection-lost");
  }

  private finishWithRejection(code: JoinRejectionCode, message: string): void {
    if (this.finished) return;
    this.finished = true;
    this.admitted = false;
    this.destroyLink();
    this.stopLocalMedia();
    this.safeLeaveSignaling();
    this.update({
      ...this.snapshot,
      phase: "ended",
      status: "connecting",
      peer: null,
      localStream: null,
      remoteStream: null,
      mediaState: EMPTY_MEDIA_STATE,
      notice: null,
      rejection: { code, message },
      endedReason: null,
    });
  }

  private finishEnded(reason: EndedReason): void {
    if (this.finished) return;
    this.finished = true;
    this.admitted = false;
    this.destroyLink();
    this.stopLocalMedia();
    this.update({
      ...this.snapshot,
      phase: "ended",
      status: "connecting",
      peer: null,
      localStream: null,
      remoteStream: null,
      mediaState: EMPTY_MEDIA_STATE,
      notice: null,
      endedReason: reason,
    });
  }

  // -------------------------------------------------------------------------
  // Peer link lifecycle
  // -------------------------------------------------------------------------

  private async startPeerLink(role: RecoveryRole): Promise<void> {
    const generation = this.generation;
    let servers = this.iceServers;
    if (servers === null) {
      servers = await this.loadIceServers();
    }
    if (this.finished || generation !== this.generation) return;

    const link = this.createPeerLinkImpl({
      role,
      iceServers: servers ?? FALLBACK_ICE_SERVERS,
      localStream: this.localStream,
      sendOffer: (sdp) => this.send({ type: "offer", sdp }),
      sendAnswer: (sdp) => this.send({ type: "answer", sdp }),
      sendIceCandidate: (candidate) => this.send({ type: "ice-candidate", candidate }),
      sendRestartRequest: () => this.send({ type: "restart-request" }),
      onRemoteStream: (stream) => {
        if (this.finished || generation !== this.generation) return;
        this.update({ ...this.snapshot, remoteStream: stream });
      },
      onStatusChange: (status) => {
        if (this.finished || generation !== this.generation) return;
        this.update({ ...this.snapshot, status });
      },
    });

    if (this.finished || generation !== this.generation) {
      link.destroy();
      return;
    }
    this.link = link;

    // Flush offer/answer/candidates that arrived while the ICE servers loaded.
    const queued = this.pendingSignals;
    this.pendingSignals = [];
    for (const message of queued) {
      if (this.link !== link) break;
      this.dispatchPeerSignal(link, message);
    }

    if (this.finished || generation !== this.generation || this.link !== link) return;
    this.update({ ...this.snapshot, remoteStream: link.remoteStream, status: link.status });
  }

  private dispatchPeerSignal(link: PeerLinkLike, message: PeerSignalMessage): void {
    switch (message.type) {
      case "offer":
        link.handleOffer(message.sdp);
        return;
      case "answer":
        link.handleAnswer(message.sdp);
        return;
      case "ice-candidate":
        link.addRemoteCandidate(message.candidate);
        return;
      case "restart-request":
        link.handleRestartRequest();
        return;
    }
  }

  /** Destroy the current PeerLink (if any) and invalidate its async work. */
  private destroyLink(): void {
    this.generation += 1;
    this.pendingSignals = [];
    const link = this.link;
    this.link = null;
    if (link !== null) {
      try {
        link.destroy();
      } catch {
        // Never let a teardown error block leaving the call.
      }
    }
  }

  /**
   * Fetch ICE servers once per session (the successful result is cached). A
   * failed fetch is not cached, so the next PeerLink creation or manual retry
   * fetches again. Never rejects: returns null on failure.
   */
  private loadIceServers(): Promise<RTCIceServer[] | null> {
    if (this.iceServers !== null) return Promise.resolve(this.iceServers);
    if (this.iceServersRequest !== null) return this.iceServersRequest;

    const request = this.performIceServersFetch();
    this.iceServersRequest = request;
    void request.then((servers) => {
      if (this.iceServersRequest === request) this.iceServersRequest = null;
      if (servers !== null) this.iceServers = servers;
    });
    return request;
  }

  private async performIceServersFetch(): Promise<RTCIceServer[] | null> {
    try {
      const servers = await this.fetchIceServersImpl();
      return Array.isArray(servers) ? servers : null;
    } catch {
      return null;
    }
  }

  // -------------------------------------------------------------------------
  // Local media
  // -------------------------------------------------------------------------

  private updateTrack(kind: MediaKind, enabled: boolean): boolean {
    if (this.finished) return false;
    if (!setTrackEnabled(this.localStream, kind, enabled)) return false;
    const mediaState = deriveMediaState(this.localStream);
    if (
      mediaState.audioEnabled === this.snapshot.mediaState.audioEnabled &&
      mediaState.videoEnabled === this.snapshot.mediaState.videoEnabled
    ) {
      return false;
    }
    this.update({ ...this.snapshot, mediaState });
    if (this.admitted) {
      this.send({
        type: "media-state",
        audioEnabled: mediaState.audioEnabled,
        videoEnabled: mediaState.videoEnabled,
      });
    }
    return true;
  }

  private stopLocalMedia(): void {
    stopAllTracks(this.localStream);
    this.localStream = null;
  }

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------

  private send(message: ClientMessage): void {
    if (this.finished) return;
    try {
      this.signaling?.send(message);
    } catch {
      // Transport failures surface as an unexpected close.
    }
  }

  private safeLeaveSignaling(): void {
    try {
      this.signaling?.leave();
    } catch {
      // Closing an already-closed socket is harmless.
    }
  }

  private update(next: SessionSnapshot): void {
    this.snapshot = next;
    for (const listener of [...this.listeners]) listener(next);
  }

  private readonly handlePageHide = (): void => {
    // Best-effort synchronous cleanup when the page is being unloaded or
    // hidden for good; no snapshot updates are needed afterwards.
    if (this.disposed) return;
    this.disposed = true;
    this.finished = true;
    this.admitted = false;
    this.windowTarget?.removeEventListener("pagehide", this.handlePageHide);
    this.windowTarget?.removeEventListener("beforeunload", this.handlePageHide);
    this.destroyLink();
    this.stopLocalMedia();
    this.safeLeaveSignaling();
  };
}
