import { getIceServers as fetchIceServersFromApi } from "../lib/api";
import type { CallStatus, RecoveryRole } from "./callState";
import {
  acquireTrack as acquireTrackFromMedia,
  deriveMediaState,
  getTrack,
  setTrackEnabled,
  stopAllTracks,
  type AcquiredTrack,
  type MediaKind,
} from "./media";
import { PeerLink, type PeerLinkOptions } from "./peerLink";
import type {
  ChatMessage,
  ClientMessage,
  IceCandidateData,
  MediaState,
  ModerationAction,
  PeerInfo,
  Role,
  RoomSettings,
  RoomSnapshot,
  SelfInfo,
  ServerMessage,
  WaitingInfo,
} from "./protocol";
import {
  SignalingClient,
  type SignalingCloseInfo,
  type SignalingHandlers,
} from "./signaling";

export type SessionPhase = "joining" | "waiting-approval" | "waiting" | "calling" | "ended";

export type EndedReason =
  | "left"
  | "connection-lost"
  | "kicked"
  | "meeting-ended"
  | "waiting-rejected";

export type JoinRejectionCode = "room-full" | "room-not-found" | "invalid-name" | "room-locked";

export interface JoinRejection {
  code: JoinRejectionCode;
  message: string;
}

/** Targeted moderation prompt waiting for the local participant's answer. */
export interface ModerationPrompt {
  action: "ask-unmute" | "ask-camera-on";
  byName: string;
  message: string;
}

/** Immutable view of a call session, replaced on every change. */
export interface SessionSnapshot {
  /** `joining` until admitted (or `waiting-approval` in the waiting room); `ended` after leaving, removal, rejection, or a lost connection. */
  phase: SessionPhase;
  /** Aggregate mesh connection status; only meaningful while `calling`. */
  status: CallStatus;
  self: SelfInfo | null;
  /** Admitted participants other than self, in server admission order. */
  peers: PeerInfo[];
  /** Remote stream per peer id (once their PeerLink reports tracks). */
  peerStreams: Record<string, MediaStream>;
  /** Connection status per peer id (defaults to `connecting` until reported). */
  peerStatuses: Record<string, CallStatus>;
  /** Local camera/mic stream (owned by the session once it is constructed). */
  localStream: MediaStream | null;
  /** Local signaled state: which local tracks are live and enabled. */
  mediaState: MediaState;
  /** Authoritative room settings from the latest snapshot. */
  settings: RoomSettings;
  /** Waiting visitors (only populated for hosts/co-hosts). */
  waiting: WaitingInfo[];
  /** In-call chat messages received during this session (most recent 200). */
  chatMessages: ChatMessage[];
  /** Transient room notice, e.g. "<name> left the meeting" or a command error. */
  notice: string | null;
  /** Pending "ask to unmute / turn on camera" prompt, or null. */
  prompt: ModerationPrompt | null;
  /** True while a moderator's force-mute lock is active on self. */
  audioLocked: boolean;
  /** True while a moderator's force-camera-off lock is active on self. */
  videoLocked: boolean;
  /** True while a moderator has blocked self's chat. */
  chatBlocked: boolean;
  /** Set when the server refused the join; the room page switches to full/locked/not-found. */
  rejection: JoinRejection | null;
  endedReason: EndedReason | null;
  /** Human-readable detail for moderation-driven endings (kicked/ended/declined). */
  endedMessage: string | null;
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
  /** Attach a camera/microphone track acquired mid-call and renegotiate. */
  addLocalTrack(kind: MediaKind, track: MediaStreamTrack, stream: MediaStream): void;
  /** One-line ICE diagnostics shown to the user when this link is lost. */
  getDiagnostics(): string;
  destroy(): void;
}

/**
 * Used when `/api/ice-servers` cannot be reached (e.g. cold-start timeout)
 * so the call can still try host/STUN candidates — and TURN relay
 * candidates, mirroring the server's public fallback list, so
 * cross-network participants behind symmetric NAT are not silently
 * limited to STUN-only during the fallback window.
 */
export const FALLBACK_ICE_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
  {
    urls: [
      "turn:openrelay.metered.ca:80",
      "turn:openrelay.metered.ca:443",
      "turns:openrelay.metered.ca:443",
      "turn:openrelay.metered.ca:3478",
    ],
    username: "openrelayproject",
    credential: "openrelayproject",
  },
];

export const MAX_CHAT_MESSAGES = 200;

export interface CallSessionOptions {
  roomId: string;
  displayName: string;
  /** Host token from sessionStorage, when this tab created the room. */
  hostToken?: string | null;
  /** Stream acquired in the lobby (or null for receive-only). The session stops its tracks on exit. */
  localStream: MediaStream | null;
  /** Test seams. */
  createSignaling?: (handlers: SignalingHandlers) => SignalingLike;
  fetchIceServers?: () => Promise<RTCIceServer[]>;
  /** On-demand single-device acquisition used when Start video/Unmute is clicked without a track. */
  acquireLocalTrack?: (kind: MediaKind) => Promise<AcquiredTrack>;
  createMediaStream?: () => MediaStream;
  createPeerLink?: (options: PeerLinkOptions) => PeerLinkLike;
  windowTarget?: Pick<Window, "addEventListener" | "removeEventListener"> | null;
}

type PeerSignalMessage = Extract<
  ServerMessage,
  { type: "offer" | "answer" | "ice-candidate" | "restart-request" }
>;

type ModerationMessage = Extract<ServerMessage, { type: "moderation" }>;
type RemovedMessage = Extract<ServerMessage, { type: "removed" }>;

const JOIN_REJECTION_CODES: ReadonlySet<string> = new Set<JoinRejectionCode>([
  "room-full",
  "room-not-found",
  "invalid-name",
  "room-locked",
]);

const EMPTY_MEDIA_STATE: MediaState = { audioEnabled: false, videoEnabled: false };

const DEFAULT_SETTINGS: RoomSettings = {
  locked: false,
  waitingRoomEnabled: false,
  chatEnabled: true,
};

const MODERATION_FALLBACK: Record<ModerationAction, (byName: string) => string> = {
  mute: (byName) => `${byName} muted you`,
  "ask-unmute": (byName) => `${byName} asked you to unmute`,
  "camera-off": (byName) => `${byName} turned off your camera`,
  "ask-camera-on": (byName) => `${byName} asked you to turn on your camera`,
  "chat-blocked": (byName) => `${byName} blocked your chat`,
  "chat-unblocked": (byName) => `${byName} unblocked your chat`,
};

function isJoinRejectionCode(code: string): code is JoinRejectionCode {
  return JOIN_REJECTION_CODES.has(code);
}

function clonePeer(peer: PeerInfo): PeerInfo {
  return {
    id: peer.id,
    name: peer.name,
    role: peer.role,
    mediaState: {
      audioEnabled: peer.mediaState.audioEnabled,
      videoEnabled: peer.mediaState.videoEnabled,
    },
    audioLocked: peer.audioLocked,
    videoLocked: peer.videoLocked,
    chatBlocked: peer.chatBlocked,
  };
}

/**
 * Aggregate mesh connection status (design D7):
 * - no remote peers → `connecting`
 * - every link connected → `connected`
 * - every link lost → `lost`
 * - some link interrupted or lost → `interrupted`
 * - otherwise → `connecting`
 */
export function aggregateStatus(
  peers: ReadonlyArray<Pick<PeerInfo, "id">>,
  statuses: Readonly<Record<string, CallStatus>>,
): CallStatus {
  if (peers.length === 0) return "connecting";
  const values = peers.map((peer) => statuses[peer.id] ?? "connecting");
  if (values.every((status) => status === "connected")) return "connected";
  if (values.every((status) => status === "lost")) return "lost";
  if (values.some((status) => status === "interrupted" || status === "lost")) {
    return "interrupted";
  }
  return "connecting";
}

/**
 * Non-React owner of one meeting seat (design D7): the signaling socket, the
 * local media stream, and one PeerLink per remote participant.
 *
 * The pair initiator is the participant with the lexicographically smaller
 * participant id, so both sides agree on who offers without any join-order
 * assumptions. Every `joined`/`room-state` snapshot is authoritative and is
 * diffed into the link map.
 */
export class CallSession {
  readonly roomId: string;

  private readonly displayName: string;
  private readonly hostToken: string | null;
  private readonly createPeerLinkImpl: (options: PeerLinkOptions) => PeerLinkLike;
  private readonly fetchIceServersImpl: () => Promise<RTCIceServer[]>;
  private readonly acquireLocalTrackImpl: (kind: MediaKind) => Promise<AcquiredTrack>;
  private readonly createMediaStreamImpl: () => MediaStream;
  private readonly acquiringTracks = new Set<MediaKind>();
  private readonly windowTarget: Pick<Window, "addEventListener" | "removeEventListener"> | null;

  private readonly listeners = new Set<(snapshot: SessionSnapshot) => void>();
  private signaling: SignalingLike | null = null;
  private localStream: MediaStream | null;
  private snapshot: SessionSnapshot;

  private admitted = false;
  private finished = false;
  private disposed = false;

  /** One link per remote peer id. */
  private readonly links = new Map<string, PeerLinkLike>();
  /**
   * Per-peer generation counter. A link's async setup and callbacks are valid
   * only while their generation is still registered for that peer; destroying
   * or replacing a link deletes/bumps the entry so stale work is ignored.
   */
  private readonly linkGenerations = new Map<string, number>();
  private nextLinkGeneration = 1;
  /** Signals for a peer that arrived while its PeerLink was still being created. */
  private readonly pendingSignals = new Map<string, PeerSignalMessage[]>();

  private iceServers: RTCIceServer[] | null = null;
  private iceServersRequest: Promise<RTCIceServer[] | null> | null = null;
  /** Peers whose link was created with fallback ICE servers and needs the real list applied when it arrives. */
  private readonly fallbackIcePeers = new Set<string>();

  constructor(options: CallSessionOptions) {
    this.roomId = options.roomId;
    this.displayName = options.displayName;
    this.hostToken =
      typeof options.hostToken === "string" && options.hostToken.length > 0
        ? options.hostToken
        : null;
    this.localStream = options.localStream;
    this.createPeerLinkImpl = options.createPeerLink ?? ((linkOptions) => new PeerLink(linkOptions));
    this.fetchIceServersImpl = options.fetchIceServers ?? fetchIceServersFromApi;
    this.acquireLocalTrackImpl = options.acquireLocalTrack ?? ((kind) => acquireTrackFromMedia(kind));
    this.createMediaStreamImpl = options.createMediaStream ?? (() => new MediaStream());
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
      peers: [],
      peerStreams: {},
      peerStatuses: {},
      localStream: this.localStream,
      mediaState: deriveMediaState(this.localStream),
      settings: { ...DEFAULT_SETTINGS },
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
    const join: ClientMessage =
      this.hostToken === null
        ? { type: "join", roomId: this.roomId, name: this.displayName }
        : { type: "join", roomId: this.roomId, name: this.displayName, hostToken: this.hostToken };
    this.send(join);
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
  // Local media controls
  // -------------------------------------------------------------------------

  /** True when a local live track of the kind exists (so toggles are meaningful). */
  hasTrack(kind: MediaKind): boolean {
    const stream = this.localStream;
    if (stream === null) return false;
    const tracks = kind === "audio" ? stream.getAudioTracks() : stream.getVideoTracks();
    const track = tracks[0];
    return track !== undefined && track.readyState !== "ended";
  }

  /** Enable/disable the local microphone track. Refused while locked by a moderator. */
  setAudioEnabled(enabled: boolean): boolean {
    if (enabled && this.snapshot.audioLocked) return false;
    return this.updateTrack("audio", enabled);
  }

  /** Enable/disable the local camera track. Refused while locked by a moderator. */
  setVideoEnabled(enabled: boolean): boolean {
    if (enabled && this.snapshot.videoLocked) return false;
    return this.updateTrack("video", enabled);
  }

  toggleAudio(): boolean {
    return this.setAudioEnabled(!this.snapshot.mediaState.audioEnabled);
  }

  toggleVideo(): boolean {
    return this.setVideoEnabled(!this.snapshot.mediaState.videoEnabled);
  }

  /** Accept an "ask to unmute / turn on camera" prompt: enable the track and signal it. */
  acceptPrompt(): void {
    const prompt = this.snapshot.prompt;
    if (this.finished || prompt === null) return;
    const kind: MediaKind = prompt.action === "ask-unmute" ? "audio" : "video";
    const hadTrack = setTrackEnabled(this.localStream, kind, true);
    const mediaState = deriveMediaState(this.localStream);
    this.update({ ...this.snapshot, prompt: null, mediaState });
    if (hadTrack) {
      if (this.admitted) this.sendMediaState();
    } else {
      // No track was acquired in the lobby (e.g. device was busy) — get one now.
      void this.acquireAndAttach(kind);
    }
  }

  /** Decline an "ask to unmute / turn on camera" prompt; the device stays off. */
  dismissPrompt(): void {
    if (this.finished || this.snapshot.prompt === null) return;
    this.update({ ...this.snapshot, prompt: null });
  }

  /** Clear the transient notice. */
  dismissNotice(): void {
    if (this.finished || this.snapshot.notice === null) return;
    this.update({ ...this.snapshot, notice: null });
  }

  /**
   * Retry every non-connected peer link (fetching ICE servers again if the
   * initial fetch failed, then applying them to the live connections).
   */
  retry(): void {
    if (this.finished) return;
    const entries: Array<{ peerId: string; link: PeerLinkLike; generation: number | undefined }> =
      [];
    for (const [peerId, link] of this.links) {
      if (link.isDestroyed || link.status === "connected") continue;
      entries.push({ peerId, link, generation: this.linkGenerations.get(peerId) });
    }
    if (entries.length === 0) return;

    if (this.iceServers !== null) {
      for (const { link } of entries) link.retry();
      return;
    }
    void this.loadIceServers().then(() => {
      if (this.finished) return;
      for (const { peerId, link, generation } of entries) {
        if (this.links.get(peerId) !== link) continue;
        if (this.linkGenerations.get(peerId) !== generation) continue;
        if (link.isDestroyed || link.status === "connected") continue;
        // Real ICE servers (when the fetch just succeeded) are applied to
        // fallback links by loadIceServers itself; here we only retry.
        link.retry();
      }
    });
  }

  // -------------------------------------------------------------------------
  // Chat
  // -------------------------------------------------------------------------

  /**
   * Send a chat message. Returns false (and sends nothing) when the session is
   * not admitted, chat is disabled, self is blocked, or the text is blank.
   * The server remains authoritative and reports length/state rejections as a
   * notice.
   */
  sendChat(text: string): boolean {
    if (this.finished || !this.admitted) return false;
    if (!this.snapshot.settings.chatEnabled || this.snapshot.chatBlocked) return false;
    const trimmed = text.trim();
    if (trimmed.length === 0) return false;
    this.send({ type: "chat", text: trimmed });
    return true;
  }

  // -------------------------------------------------------------------------
  // Moderation & settings commands (server validates every one)
  // -------------------------------------------------------------------------

  muteParticipant(participantId: string): void {
    this.send({ type: "participant-mute", participantId });
  }

  askUnmuteParticipant(participantId: string): void {
    this.send({ type: "participant-ask-unmute", participantId });
  }

  turnOffParticipantCamera(participantId: string): void {
    this.send({ type: "participant-camera-off", participantId });
  }

  askParticipantCameraOn(participantId: string): void {
    this.send({ type: "participant-ask-camera-on", participantId });
  }

  muteAll(): void {
    this.send({ type: "mute-all" });
  }

  setCohost(participantId: string, enabled: boolean): void {
    this.send({ type: "set-cohost", participantId, enabled });
  }

  setChatBlocked(participantId: string, blocked: boolean): void {
    this.send({ type: "participant-chat-block", participantId, blocked });
  }

  kickParticipant(participantId: string): void {
    this.send({ type: "kick", participantId });
  }

  setLocked(locked: boolean): void {
    this.send({ type: "lock", locked });
  }

  setWaitingRoomEnabled(enabled: boolean): void {
    this.send({ type: "waiting-room", enabled });
  }

  admitWaiting(waitingId: string): void {
    this.send({ type: "admit", waitingId });
  }

  rejectWaiting(waitingId: string): void {
    this.send({ type: "reject", waitingId });
  }

  setChatEnabled(enabled: boolean): void {
    this.send({ type: "chat-enabled", enabled });
  }

  endMeeting(): void {
    this.send({ type: "end-meeting" });
  }

  // -------------------------------------------------------------------------
  // Leaving / teardown
  // -------------------------------------------------------------------------

  /** Leave the meeting: tell the server, stop local media, close the socket, show "You left". */
  leave(): void {
    if (this.finished) return;
    this.finished = true;
    this.admitted = false;
    this.destroyAllLinks();
    this.stopLocalMedia();
    this.safeLeaveSignaling();
    this.update(this.endedSnapshot("left", null));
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
    this.destroyAllLinks();
    this.stopLocalMedia();
    // An already-finished session (left, removed, rejected, or closed) has
    // notified the server / closed its socket; only an active session needs
    // to send `leave`.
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
        this.applyRoomSnapshot(message, true);
        // Initial media state goes out immediately after admission so peers
        // that joined earlier have accurate mute/camera indicators.
        this.sendMediaState();
        return;
      }
      case "room-state": {
        if (!this.admitted) return;
        this.applyRoomSnapshot(message, false);
        return;
      }
      case "waiting": {
        if (this.admitted || this.snapshot.phase !== "joining") return;
        this.update({
          ...this.snapshot,
          phase: "waiting-approval",
          // A waiter has no admitted role yet; keep the waiting identity for UI.
          self: { id: message.self.id, name: message.self.name, role: "participant" },
          notice: null,
        });
        return;
      }
      case "offer":
      case "answer":
      case "ice-candidate":
      case "restart-request": {
        this.handlePeerSignal(message);
        return;
      }
      case "chat": {
        if (!this.admitted) return;
        const next = [...this.snapshot.chatMessages, message.message];
        if (next.length > MAX_CHAT_MESSAGES) next.splice(0, next.length - MAX_CHAT_MESSAGES);
        this.update({ ...this.snapshot, chatMessages: next });
        return;
      }
      case "moderation": {
        if (!this.admitted) return;
        this.handleModeration(message);
        return;
      }
      case "removed": {
        this.finishRemoved(message);
        return;
      }
      case "error": {
        if (this.admitted) {
          this.update({ ...this.snapshot, notice: message.message });
          return;
        }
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
    this.finishEnded("connection-lost", null);
  }

  private finishRemoved(message: RemovedMessage): void {
    const self = this.snapshot.self;
    let endedMessage: string;
    if (message.reason === "meeting-ended") {
      endedMessage =
        self !== null && self.id === message.byId
          ? "You ended the meeting for everyone"
          : `${message.byName} ended the meeting for everyone`;
    } else if (message.reason === "kicked") {
      endedMessage = `${message.byName} removed you from the meeting`;
    } else {
      endedMessage = `${message.byName} declined your request to join`;
    }
    this.finishEnded(message.reason, endedMessage);
  }

  private finishWithRejection(code: JoinRejectionCode, message: string): void {
    if (this.finished) return;
    this.finished = true;
    this.admitted = false;
    this.destroyAllLinks();
    this.stopLocalMedia();
    this.safeLeaveSignaling();
    this.update({
      ...this.endedSnapshot(null, null),
      self: this.snapshot.self,
      rejection: { code, message },
    });
  }

  private finishEnded(reason: EndedReason, endedMessage: string | null): void {
    if (this.finished) return;
    this.finished = true;
    this.admitted = false;
    this.destroyAllLinks();
    this.stopLocalMedia();
    // No `leave` is sent: a removed/closed socket is already being closed by
    // the server (or was already closed).
    this.update(this.endedSnapshot(reason, endedMessage));
  }

  private endedSnapshot(
    endedReason: EndedReason | null,
    endedMessage: string | null,
  ): SessionSnapshot {
    return {
      ...this.snapshot,
      phase: "ended",
      status: "connecting",
      peers: [],
      peerStreams: {},
      peerStatuses: {},
      localStream: null,
      mediaState: EMPTY_MEDIA_STATE,
      waiting: [],
      notice: null,
      prompt: null,
      audioLocked: false,
      videoLocked: false,
      chatBlocked: false,
      rejection: null,
      endedReason,
      endedMessage,
    };
  }

  private handleModeration(message: ModerationMessage): void {
    const text = message.message ?? MODERATION_FALLBACK[message.action](message.byName);
    switch (message.action) {
      case "mute": {
        setTrackEnabled(this.localStream, "audio", false);
        const mediaState = deriveMediaState(this.localStream);
        this.update({ ...this.snapshot, mediaState, notice: text });
        return;
      }
      case "camera-off": {
        setTrackEnabled(this.localStream, "video", false);
        const mediaState = deriveMediaState(this.localStream);
        this.update({ ...this.snapshot, mediaState, notice: text });
        return;
      }
      case "ask-unmute":
      case "ask-camera-on": {
        this.update({
          ...this.snapshot,
          prompt: { action: message.action, byName: message.byName, message: text },
        });
        return;
      }
      case "chat-blocked":
      case "chat-unblocked": {
        this.update({ ...this.snapshot, notice: text });
        return;
      }
    }
  }

  // -------------------------------------------------------------------------
  // Room snapshot sync (joined + room-state)
  // -------------------------------------------------------------------------

  private applyRoomSnapshot(snapshot: RoomSnapshot, initial: boolean): void {
    const prev = this.snapshot;
    const self = snapshot.self;
    const peers = snapshot.participants
      .filter((participant) => participant.id !== self.id)
      .map(clonePeer);
    const settings: RoomSettings = {
      locked: snapshot.settings.locked,
      waitingRoomEnabled: snapshot.settings.waitingRoomEnabled,
      chatEnabled: snapshot.settings.chatEnabled,
    };
    const waiting = snapshot.waiting.map((entry) => ({ id: entry.id, name: entry.name }));

    const oldPeers = prev.peers;
    const oldPeerMap = new Map(oldPeers.map((peer) => [peer.id, peer]));
    const newPeerIds = new Set(peers.map((peer) => peer.id));

    let notice = prev.notice;
    if (!initial) {
      let nextNotice: string | null = null;
      const setNotice = (text: string): void => {
        nextNotice = text;
      };

      // Role changes first, then joins/leaves, then settings, so the most
      // recent membership event wins when one snapshot carries several.
      if (prev.self !== null && prev.self.role !== self.role) {
        if (self.role === "host") setNotice("You are now the host");
        else if (self.role === "co-host") setNotice("You are now a co-host");
        else if (prev.self.role === "host") setNotice("You are no longer the host");
        else setNotice("You are no longer a co-host");
      }
      for (const peer of peers) {
        const old = oldPeerMap.get(peer.id);
        if (old === undefined || old.role === peer.role) continue;
        if (peer.role === "co-host") setNotice(`${peer.name} is now a co-host`);
        else if (peer.role === "host") setNotice(`${peer.name} is now the host`);
        else if (old.role === "co-host") setNotice(`${peer.name} is no longer a co-host`);
        else if (old.role === "host") setNotice(`${peer.name} is no longer the host`);
      }
      for (const peer of peers) {
        if (!oldPeerMap.has(peer.id)) setNotice(`${peer.name} joined the meeting`);
      }
      for (const old of oldPeers) {
        if (!newPeerIds.has(old.id)) setNotice(`${old.name} left the meeting`);
      }
      if (prev.settings.locked !== settings.locked) {
        setNotice(settings.locked ? "Meeting locked" : "Meeting unlocked");
      }
      if (prev.settings.waitingRoomEnabled !== settings.waitingRoomEnabled) {
        setNotice(settings.waitingRoomEnabled ? "Waiting room enabled" : "Waiting room disabled");
      }
      if (prev.settings.chatEnabled !== settings.chatEnabled) {
        setNotice(settings.chatEnabled ? "Chat enabled" : "Chat disabled");
      }
      if (nextNotice !== null) notice = nextNotice;
    }

    // Tear down links for peers that are no longer admitted.
    const nextStreams = { ...prev.peerStreams };
    const nextStatuses = { ...prev.peerStatuses };
    for (const old of oldPeers) {
      if (newPeerIds.has(old.id)) continue;
      this.destroyPeer(old.id);
      delete nextStreams[old.id];
      delete nextStatuses[old.id];
    }

    const own = snapshot.participants.find((participant) => participant.id === self.id);
    const audioLocked = own?.audioLocked ?? false;
    const videoLocked = own?.videoLocked ?? false;
    const chatBlocked = own?.chatBlocked ?? false;

    this.update({
      ...prev,
      phase: peers.length > 0 ? "calling" : "waiting",
      status: aggregateStatus(peers, nextStatuses),
      self: { id: self.id, name: self.name, role: self.role },
      peers,
      peerStreams: nextStreams,
      peerStatuses: nextStatuses,
      settings,
      waiting,
      notice,
      audioLocked,
      videoLocked,
      chatBlocked,
    });

    // Start a fresh PeerLink for new peers (and recover any peer that somehow
    // has neither a settled nor an in-flight link).
    const admittedSelfId = self.id;
    for (const peer of peers) {
      if (!this.links.has(peer.id) && !this.linkGenerations.has(peer.id)) {
        void this.startPeerLink(peer, admittedSelfId);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Mesh peer link lifecycle
  // -------------------------------------------------------------------------

  /** Pair initiator is the lexicographically smaller participant id. */
  private roleFor(selfId: string, peerId: string): RecoveryRole {
    return selfId < peerId ? "initiator" : "answerer";
  }

  private async startPeerLink(peer: PeerInfo, selfId: string): Promise<void> {
    const peerId = peer.id;
    const generation = this.nextLinkGeneration++;
    this.linkGenerations.set(peerId, generation);

    let servers = this.iceServers;
    if (servers === null) {
      // Never block link creation on the ICE-server fetch: on a cold
      // signaling server it can take tens of seconds (with retries), which
      // delays this peer's offer/answer past every recovery window. Race
      // it with a short timeout and fall back to STUN-only for now; the
      // real list is applied to the live link when the fetch lands.
      servers = await this.loadIceServersWithTimeout();
    }
    // The peer may have left or the session ended while ICE servers loaded.
    if (this.finished || this.linkGenerations.get(peerId) !== generation) return;

    const role = this.roleFor(selfId, peerId);
    if (servers === null) this.fallbackIcePeers.add(peerId);
    const link = this.createPeerLinkImpl({
      role,
      iceServers: servers ?? FALLBACK_ICE_SERVERS,
      localStream: this.localStream,
      sendOffer: (sdp) => this.send({ type: "offer", to: peerId, sdp }),
      sendAnswer: (sdp) => this.send({ type: "answer", to: peerId, sdp }),
      sendIceCandidate: (candidate) =>
        this.send({ type: "ice-candidate", to: peerId, candidate }),
      sendRestartRequest: () => this.send({ type: "restart-request", to: peerId }),
      onRemoteStream: (stream) => {
        if (this.finished || this.linkGenerations.get(peerId) !== generation) return;
        this.update({
          ...this.snapshot,
          peerStreams: { ...this.snapshot.peerStreams, [peerId]: stream },
        });
      },
      onStatusChange: (status) => {
        if (this.finished || this.linkGenerations.get(peerId) !== generation) return;
        this.updatePeerStatus(peerId, status);
      },
    });

    if (this.finished || this.linkGenerations.get(peerId) !== generation) {
      link.destroy();
      return;
    }
    this.links.set(peerId, link);

    // Flush offer/answer/candidates that arrived while the ICE servers loaded.
    const queued = this.pendingSignals.get(peerId) ?? [];
    this.pendingSignals.delete(peerId);
    for (const message of queued) {
      if (this.finished || this.links.get(peerId) !== link) break;
      this.dispatchPeerSignal(link, message);
    }

    if (
      this.finished ||
      this.links.get(peerId) !== link ||
      this.linkGenerations.get(peerId) !== generation
    ) {
      return;
    }
    const nextStreams = { ...this.snapshot.peerStreams, [peerId]: link.remoteStream };
    const nextStatuses = { ...this.snapshot.peerStatuses, [peerId]: link.status };
    this.update({
      ...this.snapshot,
      peerStreams: nextStreams,
      peerStatuses: nextStatuses,
      status: aggregateStatus(this.snapshot.peers, nextStatuses),
    });
  }

  private updatePeerStatus(peerId: string, status: CallStatus): void {
    const nextStatuses = { ...this.snapshot.peerStatuses, [peerId]: status };
    let notice = this.snapshot.notice;
    if (status === "lost") {
      const peer = this.snapshot.peers.find((candidate) => candidate.id === peerId);
      const diagnostics = this.links.get(peerId)?.getDiagnostics() ?? "";
      notice =
        `Connection to ${peer?.name ?? "a participant"} was lost` +
        (diagnostics.length > 0 ? ` (${diagnostics}).` : ".");
    }
    this.update({
      ...this.snapshot,
      peerStatuses: nextStatuses,
      status: aggregateStatus(this.snapshot.peers, nextStatuses),
      notice,
    });
  }

  private handlePeerSignal(message: PeerSignalMessage): void {
    if (!this.admitted) return;
    const from = message.from;
    // Ignore signals from anyone who is not a currently admitted remote peer.
    if (!this.snapshot.peers.some((peer) => peer.id === from)) return;
    const link = this.links.get(from);
    if (link !== undefined) {
      this.dispatchPeerSignal(link, message);
      return;
    }
    // The PeerLink for this peer is still waiting for ICE servers.
    const queue = this.pendingSignals.get(from) ?? [];
    if (queue.length < 256) queue.push(message);
    this.pendingSignals.set(from, queue);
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

  /** Destroy one peer's link, invalidate its async work, and drop queued signals. */
  private destroyPeer(peerId: string): void {
    this.linkGenerations.delete(peerId);
    this.fallbackIcePeers.delete(peerId);
    this.pendingSignals.delete(peerId);
    const link = this.links.get(peerId);
    this.links.delete(peerId);
    if (link !== undefined) {
      try {
        link.destroy();
      } catch {
        // Never let a teardown error block leaving the call.
      }
    }
  }

  /** Destroy every PeerLink and invalidate all pending link setups. */
  private destroyAllLinks(): void {
    for (const peerId of [...this.links.keys()]) this.destroyPeer(peerId);
    this.linkGenerations.clear();
    this.pendingSignals.clear();
  }

  /**
   * Fetch ICE servers once per session (the successful result is cached). A
   * failed fetch is not cached, so the next PeerLink creation or manual retry
   * fetches again. Never rejects: returns null on failure.
   */
  /** How long link creation waits for the ICE-server fetch before falling back. */
  private static readonly ICE_SERVERS_WAIT_MS = 3_000;

  private async loadIceServersWithTimeout(): Promise<RTCIceServer[] | null> {
    const request = this.loadIceServers();
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      return await Promise.race([
        request,
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), CallSession.ICE_SERVERS_WAIT_MS);
        }),
      ]);
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  private loadIceServers(): Promise<RTCIceServer[] | null> {
    if (this.iceServers !== null) return Promise.resolve(this.iceServers);
    if (this.iceServersRequest !== null) return this.iceServersRequest;

    const request = this.performIceServersFetch();
    this.iceServersRequest = request;
    void request.then((servers) => {
      if (this.iceServersRequest === request) this.iceServersRequest = null;
      if (servers !== null) {
        this.iceServers = servers;
        // Links created on the fallback list while this fetch was in
        // flight get the real servers applied live.
        for (const peerId of this.fallbackIcePeers) {
          const link = this.links.get(peerId);
          if (link !== undefined && !link.isDestroyed) link.updateIceServers(servers);
        }
        this.fallbackIcePeers.clear();
      }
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
    const existing = getTrack(this.localStream, kind);
    const hasLiveTrack = existing !== null && existing.readyState !== "ended";
    if (!hasLiveTrack || !setTrackEnabled(this.localStream, kind, enabled)) {
      // No live track (joined audio-only / receive-only because the device
      // was busy or denied in the lobby): turning the device on now means
      // acquiring it on demand and attaching it to every peer link.
      if (!enabled || this.acquiringTracks.has(kind)) return false;
      void this.acquireAndAttach(kind);
      return true;
    }
    const mediaState = deriveMediaState(this.localStream);
    if (
      mediaState.audioEnabled === this.snapshot.mediaState.audioEnabled &&
      mediaState.videoEnabled === this.snapshot.mediaState.videoEnabled
    ) {
      return false;
    }
    this.update({ ...this.snapshot, mediaState });
    if (this.admitted) this.sendMediaState();
    return true;
  }

  /**
   * Acquire a camera/microphone track mid-call, add it to the local stream,
   * and attach it to every peer link (which renegotiates). On failure the
   * returned notice explains why (e.g. still in use by another app).
   */
  private async acquireAndAttach(kind: MediaKind): Promise<void> {
    if (this.finished || this.acquiringTracks.has(kind)) return;
    this.acquiringTracks.add(kind);
    try {
      const { track, notice } = await this.acquireLocalTrackImpl(kind);
      if (track === null) {
        if (!this.finished) {
          this.update({
            ...this.snapshot,
            notice:
              notice ??
              (kind === "video"
                ? "The camera couldn't be started — it may be in use by another app."
                : "The microphone couldn't be started — it may be in use by another app."),
          });
        }
        return;
      }
      if (this.finished) {
        try {
          track.stop();
        } catch {
          // Ignore already-stopped tracks.
        }
        return;
      }
      if (this.localStream === null) this.localStream = this.createMediaStreamImpl();
      // Drop any ended track of this kind so getTrack() finds the live one.
      for (const existing of this.localStream.getTracks()) {
        if (existing.kind === kind && existing.readyState === "ended") {
          this.localStream.removeTrack(existing);
        }
      }
      if (getTrack(this.localStream, kind) !== track) this.localStream.addTrack(track);
      for (const link of this.links.values()) {
        if (!link.isDestroyed) link.addLocalTrack(kind, track, this.localStream);
      }
      const mediaState = deriveMediaState(this.localStream);
      this.update({ ...this.snapshot, localStream: this.localStream, mediaState, notice: null });
      if (this.admitted) this.sendMediaState();
    } catch {
      if (!this.finished) {
        this.update({
          ...this.snapshot,
          notice:
            kind === "video"
              ? "The camera couldn't be started — it may be in use by another app."
              : "The microphone couldn't be started — it may be in use by another app.",
        });
      }
    } finally {
      this.acquiringTracks.delete(kind);
    }
  }

  private sendMediaState(): void {
    this.send({
      type: "media-state",
      audioEnabled: this.snapshot.mediaState.audioEnabled,
      videoEnabled: this.snapshot.mediaState.videoEnabled,
    });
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
    this.destroyAllLinks();
    this.stopLocalMedia();
    this.safeLeaveSignaling();
  };
}

// Re-exported for consumers that only import from callSession.
export type { Role, RoomSettings };
