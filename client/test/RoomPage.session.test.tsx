import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  CallSession,
  type CallSessionOptions,
  type PeerLinkLike,
  type SignalingLike,
} from "../src/call/callSession";
import type { CallStatus, RecoveryRole } from "../src/call/callState";
import { acquireLocalMedia } from "../src/call/media";
import type { PeerLinkOptions } from "../src/call/peerLink";
import type {
  ChatMessage,
  ClientMessage,
  IceCandidateData,
  PeerInfo,
  RoomSettings,
  SelfInfo,
  ServerMessage,
  WaitingInfo,
} from "../src/call/protocol";
import type { SignalingCloseInfo, SignalingHandlers } from "../src/call/signaling";
import { getRoom, type RoomInfo } from "../src/lib/api";
import { DISPLAY_NAME_STORAGE_KEY } from "../src/lib/displayName";
import { roomShareUrl } from "../src/lib/roomLink";
import RoomPage, { type RoomPageProps } from "../src/pages/RoomPage";
import {
  FakeMediaStream,
  FakeMediaStreamTrack,
  flushMicrotasks,
} from "./fakes/webrtc";
import { DEFAULT_SETTINGS, MEDIA_ON, peerInfo } from "./fakes/meeting";

vi.mock("../src/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/api")>();
  return { ...actual, createRoom: vi.fn(), getRoom: vi.fn() };
});

vi.mock("../src/call/media", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/call/media")>();
  return { ...actual, acquireLocalMedia: vi.fn() };
});

const getRoomMock = vi.mocked(getRoom);
const acquireLocalMediaMock = vi.mocked(acquireLocalMedia);

const ROOM_ID = "AbCdEfGhIjKlMnOpQrStUv";
const ICE_SERVERS: RTCIceServer[] = [{ urls: "stun:stun.example.test" }];
const HOST_TOKEN_KEY = `meeting:hostToken:${ROOM_ID}`;

const HOST: SelfInfo = { id: "p1", name: "Ada", role: "host" };
const GUEST: SelfInfo = { id: "p2", name: "Grace", role: "participant" };
const GRACE: PeerInfo = peerInfo("p2", "Grace");
const LINUS: PeerInfo = peerInfo("p3", "Linus");

function selfPeer(me: SelfInfo, overrides: Partial<PeerInfo> = {}): PeerInfo {
  return peerInfo(me.id, me.name, {
    role: me.role,
    mediaState: { ...MEDIA_ON },
    ...overrides,
  });
}

function roomInfo(overrides: Partial<RoomInfo> = {}): RoomInfo {
  return {
    roomId: ROOM_ID,
    participantCount: 0,
    maxParticipants: null,
    full: false,
    locked: false,
    waitingRoomEnabled: false,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Fakes (signaling + PeerLink; RTCPeerConnection logic is covered elsewhere)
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
  destroyed = 0;
  retries = 0;
  readonly offers: string[] = [];
  readonly answers: string[] = [];
  readonly candidates: IceCandidateData[] = [];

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

  handleRestartRequest(): void {}

  retry(): void {
    this.retries += 1;
  }

  updateIceServers(_iceServers: RTCIceServer[]): void {}

  addLocalTrack(_kind: string, _track: MediaStreamTrack, _stream: MediaStream): void {}

  getDiagnostics(): string {
    return "";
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

  setStatus(status: CallStatus): void {
    this.status = status;
    this.options.onStatusChange?.(status);
  }

  addRemoteVideo(): FakeMediaStreamTrack {
    const track = new FakeMediaStreamTrack("video");
    (this.remoteStream as unknown as FakeMediaStream).addTrack(track);
    this.options.onRemoteStream?.(this.remoteStream);
    return track;
  }
}

interface TrackedStream {
  stream: MediaStream;
  audio: FakeMediaStreamTrack;
  video: FakeMediaStreamTrack;
}

function makeAvStream(): TrackedStream {
  const audio = new FakeMediaStreamTrack("audio");
  const video = new FakeMediaStreamTrack("video");
  const stream = new FakeMediaStream([audio, video]) as unknown as MediaStream;
  return { stream, audio, video };
}

let createdStreams: TrackedStream[] = [];

interface RoomStateModel {
  self: SelfInfo | null;
  participants: PeerInfo[];
  settings: RoomSettings;
  waiting: WaitingInfo[];
}

function renderRoom(roomId = ROOM_ID) {
  const signals: FakeSignaling[] = [];
  const links: FakePeerLink[] = [];
  const fetchIceServers = vi.fn<() => Promise<RTCIceServer[]>>(() =>
    Promise.resolve(ICE_SERVERS),
  );
  const createSession: NonNullable<RoomPageProps["createSession"]> = (
    options: CallSessionOptions,
  ) =>
    new CallSession({
      ...options,
      createSignaling: (handlers) => {
        const fake = new FakeSignaling(handlers);
        signals.push(fake);
        return fake;
      },
      fetchIceServers,
      createPeerLink: (linkOptions) => {
        const fake = new FakePeerLink(linkOptions);
        links.push(fake);
        return fake;
      },
      windowTarget: null,
    });
  const user = userEvent.setup();
  const view = render(
    <MemoryRouter initialEntries={[`/room/${roomId}`]}>
      <Routes>
        <Route path="/" element={<div data-testid="landing-route">Landing page</div>} />
        <Route path="/room/:roomId" element={<RoomPage createSession={createSession} />} />
      </Routes>
    </MemoryRouter>,
  );

  const state: RoomStateModel = {
    self: null,
    participants: [],
    settings: { ...DEFAULT_SETTINGS },
    waiting: [],
  };

  const signaling = (): FakeSignaling => {
    const fake = signals.at(-1);
    if (fake === undefined) throw new Error("No signaling client created yet");
    return fake;
  };
  const link = (): FakePeerLink => {
    const live = links.filter((candidate) => !candidate.isDestroyed);
    const fake = live.at(-1);
    if (fake === undefined) throw new Error("No live PeerLink");
    return fake;
  };
  const linkFor = (peerId: string): FakePeerLink => {
    for (const candidate of links) {
      if (candidate.isDestroyed) continue;
      candidate.sendOffer("__probe__");
      const probe = signaling().sent.pop();
      if (probe !== undefined && probe.type === "offer" && probe.to === peerId) {
        return candidate;
      }
    }
    throw new Error(`No live PeerLink for ${peerId}`);
  };

  /** Emit a `joined` snapshot for self (with the room's current participants). */
  const admit = async (
    me: SelfInfo = HOST,
    options: {
      participants?: PeerInfo[];
      settings?: Partial<RoomSettings>;
      waiting?: WaitingInfo[];
    } = {},
  ): Promise<void> => {
    state.self = me;
    state.participants = options.participants ?? [selfPeer(me)];
    if (options.settings !== undefined) {
      state.settings = { ...state.settings, ...options.settings };
    }
    if (options.waiting !== undefined) state.waiting = options.waiting;
    await act(async () => {
      signaling().emit({
        type: "joined",
        roomId,
        self: me,
        participants: state.participants,
        settings: state.settings,
        waiting: state.waiting,
      });
      await flushMicrotasks();
    });
  };

  /** Emit a `room-state` reflecting the given changes to the tracked room. */
  const update = async (
    patch: {
      self?: SelfInfo;
      participants?: PeerInfo[];
      settings?: Partial<RoomSettings>;
      waiting?: WaitingInfo[];
    } = {},
  ): Promise<void> => {
    if (patch.self !== undefined) state.self = patch.self;
    if (patch.participants !== undefined) state.participants = patch.participants;
    if (patch.settings !== undefined) {
      state.settings = { ...state.settings, ...patch.settings };
    }
    if (patch.waiting !== undefined) state.waiting = patch.waiting;
    if (state.self === null) throw new Error("Room has no self yet");
    await act(async () => {
      signaling().emit({
        type: "room-state",
        self: state.self as SelfInfo,
        participants: state.participants,
        settings: state.settings,
        waiting: state.waiting,
      });
      await flushMicrotasks();
    });
  };

  /** Emit an arbitrary server message inside act(). */
  const emit = async (message: ServerMessage): Promise<void> => {
    await act(async () => {
      signaling().emit(message);
      await flushMicrotasks();
    });
  };

  return {
    ...view,
    signals,
    links,
    fetchIceServers,
    signaling,
    link,
    linkFor,
    state,
    admit,
    update,
    emit,
    user,
  };
}

type Harness = ReturnType<typeof renderRoom>;

// ---------------------------------------------------------------------------
// Flow helpers
// ---------------------------------------------------------------------------

async function waitForLobbyPreview(): Promise<void> {
  await screen.findByRole("heading", { name: "Ready to join?" });
  await screen.findByTestId("lobby-preview-video");
}

async function joinFromLobby(harness: Harness, name = "Ada"): Promise<void> {
  await waitForLobbyPreview();
  if (name !== "") {
    await harness.user.type(screen.getByLabelText("Display name"), name);
  }
  await harness.user.click(screen.getByRole("button", { name: "Join meeting" }));
  expect(screen.getByRole("heading", { name: "Joining meeting…" })).toBeInTheDocument();
}

async function admitAlone(harness: Harness, me: SelfInfo = HOST): Promise<void> {
  await harness.admit(me);
  await screen.findByRole("heading", { name: "Waiting for someone to join" });
}

/** Add a peer through a broadcast room-state and wait for their tile. */
async function bringPeer(harness: Harness, peer: PeerInfo): Promise<void> {
  const self = harness.state.self;
  if (self === null) throw new Error("No self yet");
  await harness.update({
    participants: [...harness.state.participants, selfPeer(self), peer].filter(
      (candidate, index, all) =>
        all.findIndex((entry) => entry.id === candidate.id) === index,
    ),
  });
  await screen.findByRole("heading", { name: new RegExp(peer.name, "i") });
}

async function enterCall(
  harness: Harness,
  me: SelfInfo = HOST,
  peer: PeerInfo = GRACE,
): Promise<void> {
  await joinFromLobby(harness, me.name);
  await admitAlone(harness, me);
  await bringPeer(harness, peer);
  act(() => {
    harness.linkFor(peer.id).setStatus("connected");
  });
  expect(screen.getAllByRole("status")[0]).toHaveTextContent("Connected");
}

function statusPill(): HTMLElement {
  return screen.getAllByRole("status")[0];
}

/** The status notice banner (role=status), distinct from the call StatusPill. */
function noticeBanner(): HTMLElement {
  const banners = screen
    .getAllByRole("status")
    .filter((element) => element.classList.contains("notice"));
  const banner = banners.at(-1);
  if (banner === undefined) throw new Error("No status notice banner");
  return banner;
}

beforeEach(() => {
  getRoomMock.mockReset();
  acquireLocalMediaMock.mockReset();
  window.sessionStorage.clear();
  createdStreams = [];
  acquireLocalMediaMock.mockImplementation(async () => {
    const tracked = makeAvStream();
    createdStreams.push(tracked);
    return { stream: tracked.stream, mode: "audio-video", notice: null };
  });
});

// ---------------------------------------------------------------------------
// Lobby → waiting → calling
// ---------------------------------------------------------------------------

describe("RoomPage session integration: joining and presence", () => {
  it("joins from the lobby, shows the waiting room alone, and switches to the call when a peer joins", async () => {
    getRoomMock.mockResolvedValue(roomInfo());
    const harness = renderRoom();

    await waitForLobbyPreview();
    const invite = screen.getByLabelText("Invite link") as HTMLInputElement;
    expect(invite.value).toBe(roomShareUrl(ROOM_ID));
    await harness.user.type(screen.getByLabelText("Display name"), "Ada");
    await harness.user.click(screen.getByRole("button", { name: "Join meeting" }));

    expect(screen.getByRole("heading", { name: "Joining meeting…" })).toBeInTheDocument();
    expect(harness.signals).toHaveLength(1);
    // No stored host token: a plain guest join.
    expect(harness.signaling().sent).toEqual([
      { type: "join", roomId: ROOM_ID, name: "Ada" },
    ]);
    expect(harness.fetchIceServers).not.toHaveBeenCalled();

    await admitAlone(harness);

    expect(screen.queryByRole("heading", { name: "Joining meeting…" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Invite link")).toHaveValue(roomShareUrl(ROOM_ID));
    expect(harness.signaling().sent[1]).toEqual({
      type: "media-state",
      audioEnabled: true,
      videoEnabled: true,
    });
    const localVideo = screen.getByTestId("local-video") as HTMLVideoElement;
    expect(localVideo.srcObject).toBe(createdStreams[0].stream);
    expect(localVideo.muted).toBe(true);
    expect(screen.getByRole("button", { name: "Mute microphone" })).toBeEnabled();
    // The first participant is the host and sees the moderator panels.
    expect(screen.getByRole("heading", { name: "Meeting settings" })).toBeInTheDocument();

    await bringPeer(harness, GRACE);

    expect(harness.fetchIceServers).toHaveBeenCalledTimes(1);
    expect(harness.links).toHaveLength(1);
    expect(harness.link().role).toBe("initiator");
    expect(harness.link().remoteStream).toBeDefined();
    expect(statusPill()).toHaveTextContent("Connecting…");
    expect(screen.getByTestId("tile-p2")).toHaveAccessibleName("Grace's tile");
    expect(screen.getByTestId("tile-local")).toHaveAccessibleName("Ada's tile");
    const remoteVideo = screen.getByTestId("video-p2") as HTMLVideoElement;
    expect(remoteVideo.srcObject).toBe(harness.link().remoteStream);

    act(() => {
      harness.link().setStatus("connected");
      harness.link().addRemoteVideo();
    });

    expect(statusPill()).toHaveTextContent("Connected");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("sends a stored host token with join and rejoins as host", async () => {
    window.sessionStorage.setItem(HOST_TOKEN_KEY, "host-secret-token");
    getRoomMock.mockResolvedValue(roomInfo({ locked: true }));
    const harness = renderRoom();

    await joinFromLobby(harness, "Ada");
    expect(harness.signaling().sent).toEqual([
      {
        type: "join",
        roomId: ROOM_ID,
        name: "Ada",
        hostToken: "host-secret-token",
      },
    ]);

    await admitAlone(harness, HOST);
    expect(screen.getByTestId("participant-p1")).toHaveTextContent("Host");
    expect(screen.getByRole("button", { name: "Mute all" })).toBeInTheDocument();
  });

  it("joins a room with an existing participant as the answerer and handles their offer", async () => {
    getRoomMock.mockResolvedValue(roomInfo({ participantCount: 1 }));
    const harness = renderRoom();

    await joinFromLobby(harness, "Grace");

    await harness.admit(GUEST, { participants: [selfPeer(HOST), GRACE] });

    expect(screen.getByRole("heading", { name: /with Ada/i })).toBeInTheDocument();
    expect(harness.links).toHaveLength(1);
    expect(harness.link().role).toBe("answerer");
    expect(harness.signaling().sent).toEqual([
      { type: "join", roomId: ROOM_ID, name: "Grace" },
      { type: "media-state", audioEnabled: true, videoEnabled: true },
    ]);

    await harness.emit({ type: "offer", from: HOST.id, sdp: "v=0 offer" });
    expect(harness.link().offers).toEqual(["v=0 offer"]);

    act(() => {
      harness.link().setStatus("connected");
    });
    expect(statusPill()).toHaveTextContent("Connected");
  });

  it("toggles microphone and camera from the waiting room and the call, signaling media-state", async () => {
    getRoomMock.mockResolvedValue(roomInfo());
    const harness = renderRoom();
    await joinFromLobby(harness, "Ada");
    await admitAlone(harness);
    const sent = harness.signaling().sent;

    await harness.user.click(screen.getByRole("button", { name: "Mute microphone" }));
    expect(sent.at(-1)).toEqual({
      type: "media-state",
      audioEnabled: false,
      videoEnabled: true,
    });
    const localTile = screen.getByTestId("tile-local");
    expect(within(localTile).getByTestId("muted-indicator")).toHaveAccessibleName("Ada is muted");
    expect(createdStreams[0].audio.enabled).toBe(false);

    await harness.user.click(screen.getByRole("button", { name: "Unmute microphone" }));
    expect(sent.at(-1)).toEqual({
      type: "media-state",
      audioEnabled: true,
      videoEnabled: true,
    });
    expect(within(screen.getByTestId("tile-local")).queryByTestId("muted-indicator")).toBeNull();

    await bringPeer(harness, GRACE);
    await harness.user.click(screen.getByRole("button", { name: "Turn off camera" }));
    expect(sent.at(-1)).toEqual({
      type: "media-state",
      audioEnabled: true,
      videoEnabled: false,
    });
    expect(createdStreams[0].video.enabled).toBe(false);
    expect(
      within(screen.getByTestId("tile-local")).getByTestId("camera-off-placeholder"),
    ).toBeInTheDocument();

    await harness.user.click(screen.getByRole("button", { name: "Turn on camera" }));
    expect(sent.at(-1)).toEqual({
      type: "media-state",
      audioEnabled: true,
      videoEnabled: true,
    });
    expect(screen.getByTestId("local-video")).toBeInTheDocument();
  });

  it("a peer leaving via room-state returns to waiting with a dismissible notice, and a new peer gets a fresh PeerLink", async () => {
    getRoomMock.mockResolvedValue(roomInfo());
    const harness = renderRoom();
    await enterCall(harness, HOST, GRACE);
    const firstLink = harness.linkFor(GRACE.id);

    await harness.update({ participants: [selfPeer(HOST)] });

    expect(
      await screen.findByRole("heading", { name: "Waiting for someone to join" }),
    ).toBeInTheDocument();
    expect(firstLink.destroyed).toBe(1);
    expect(noticeBanner()).toHaveTextContent("Grace left the meeting");
    expect(screen.getByLabelText("Invite link")).toHaveValue(roomShareUrl(ROOM_ID));
    expect(screen.queryByTestId("tile-p2")).not.toBeInTheDocument();
    // Local media and the waiting-room controls stay usable.
    expect(screen.getByTestId("local-video")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Mute microphone" })).toBeEnabled();

    await harness.user.click(screen.getByRole("button", { name: "Dismiss notification" }));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();

    await bringPeer(harness, LINUS);
    expect(harness.links).toHaveLength(2);
    expect(harness.linkFor(LINUS.id)).not.toBe(firstLink);
    expect(harness.linkFor(LINUS.id).role).toBe("initiator");
    expect(screen.getByTestId("tile-p3")).toHaveAccessibleName("Linus's tile");
    expect(harness.fetchIceServers).toHaveBeenCalledTimes(1);
    harness.linkFor(LINUS.id).sendOffer("v=0 fresh-offer");
    expect(harness.signaling().sent.at(-1)).toEqual({
      type: "offer",
      to: LINUS.id,
      sdp: "v=0 fresh-offer",
    });
  });

  it("keeps a three-party mesh: one link per peer, per-tile status, and leaving one destroys only that link", async () => {
    getRoomMock.mockResolvedValue(roomInfo());
    const harness = renderRoom();
    await joinFromLobby(harness, "Ada");
    // Ada (p1) with Grace (p2) and Linus (p3): initiator for both.
    await harness.admit(HOST, {
      participants: [selfPeer(HOST), GRACE, LINUS],
    });
    expect(harness.links).toHaveLength(2);
    expect(harness.linkFor("p2").role).toBe("initiator");
    expect(harness.linkFor("p3").role).toBe("initiator");

    act(() => {
      harness.linkFor("p2").setStatus("connected");
    });
    expect(statusPill()).toHaveTextContent("Connecting…");
    expect(within(screen.getByTestId("tile-p3")).getByTestId("tile-status")).toHaveTextContent(
      "Connecting…",
    );

    act(() => {
      harness.linkFor("p3").setStatus("connected");
    });
    expect(statusPill()).toHaveTextContent("Connected");

    act(() => {
      harness.linkFor("p2").setStatus("lost");
    });
    expect(statusPill()).toHaveTextContent("Reconnecting…");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(within(screen.getByTestId("tile-p2")).getByTestId("tile-status")).toHaveTextContent(
      "Reconnecting…",
    );

    const graceLink = harness.linkFor("p2");
    const linusLink = harness.linkFor("p3");
    await harness.update({ participants: [selfPeer(HOST), LINUS] });

    expect(graceLink.destroyed).toBe(1);
    expect(linusLink.destroyed).toBe(0);
    expect(screen.queryByTestId("tile-p2")).not.toBeInTheDocument();
    expect(screen.getByTestId("tile-p3")).toBeInTheDocument();
    expect(statusPill()).toHaveTextContent("Connected");
    expect(noticeBanner()).toHaveTextContent("Grace left the meeting");
  });
});

// ---------------------------------------------------------------------------
// Host token / lock
// ---------------------------------------------------------------------------

describe("RoomPage session integration: lock and host token", () => {
  it("turns a room-locked join rejection into Meeting is locked and clears a stale host token", async () => {
    window.sessionStorage.setItem(HOST_TOKEN_KEY, "stale-token");
    getRoomMock.mockResolvedValue(roomInfo());
    const harness = renderRoom();
    await joinFromLobby(harness, "Ada");
    expect(harness.signaling().sent[0]).toMatchObject({
      type: "join",
      hostToken: "stale-token",
    });
    const local = createdStreams[0];

    await harness.emit({
      type: "error",
      code: "room-locked",
      message: "This meeting is locked",
    });

    expect(
      await screen.findByRole("heading", { name: "Meeting is locked" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/locked, so new guests/i)).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Ready to join?" })).not.toBeInTheDocument();
    expect(local.audio.stop).toHaveBeenCalledTimes(1);
    expect(local.video.stop).toHaveBeenCalledTimes(1);
    expect(harness.signaling().leaveCalls).toBe(1);
    expect(window.sessionStorage.getItem(HOST_TOKEN_KEY)).toBeNull();
    expect(screen.getByRole("link", { name: "Home" })).toHaveAttribute("href", "/");
    expect(screen.getByRole("button", { name: "New meeting" })).toBeEnabled();
  });

  it("host locks and unlocks the meeting from the settings panel", async () => {
    getRoomMock.mockResolvedValue(roomInfo());
    const harness = renderRoom();
    await admitViaLobby(harness);
    const sent = harness.signaling().sent;

    await harness.user.click(screen.getByRole("button", { name: "Lock meeting" }));
    expect(sent.at(-1)).toEqual({ type: "lock", locked: true });

    await harness.update({ settings: { locked: true } });
    expect(noticeBanner()).toHaveTextContent("Meeting locked");
    const unlock = screen.getByRole("button", { name: "Unlock meeting" });
    expect(unlock).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("participant-p1")).toHaveTextContent("Host");

    await harness.user.click(unlock);
    expect(sent.at(-1)).toEqual({ type: "lock", locked: false });
    await harness.update({ settings: { locked: false } });
    expect(noticeBanner()).toHaveTextContent("Meeting unlocked");
  });
});

async function admitViaLobby(harness: Harness, me: SelfInfo = HOST): Promise<void> {
  await joinFromLobby(harness, me.name);
  await admitAlone(harness, me);
}

// ---------------------------------------------------------------------------
// Waiting room
// ---------------------------------------------------------------------------

describe("RoomPage session integration: waiting room", () => {
  it("shows the waiting-approval screen with only a local preview and Leave, then enters the call when admitted", async () => {
    getRoomMock.mockResolvedValue(roomInfo({ waitingRoomEnabled: true }));
    const harness = renderRoom();
    await joinFromLobby(harness, "Grace");
    const local = createdStreams[0];

    await harness.emit({ type: "waiting", roomId: ROOM_ID, self: { id: "p9", name: "Grace" } });

    const approval = await screen.findByTestId("waiting-approval");
    expect(
      within(approval).getByRole("heading", { name: "Waiting for the host to let you in" }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("local-video")).toBeInTheDocument();
    expect((screen.getByTestId("local-video") as HTMLVideoElement).srcObject).toBe(local.stream);
    expect(screen.queryByRole("heading", { name: "Participants" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Chat" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mute microphone" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Invite link")).not.toBeInTheDocument();
    expect(within(approval).getByRole("button", { name: "Leave" })).toBeInTheDocument();

    // Admitted by a moderator: same id, now a participant in the call.
    const admittedSelf: SelfInfo = { id: "p9", name: "Grace", role: "participant" };
    await harness.admit(admittedSelf, {
      participants: [selfPeer(HOST), selfPeer(admittedSelf)],
    });

    expect(screen.queryByTestId("waiting-approval")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /with Ada/i })).toBeInTheDocument();
    expect(screen.getByTestId("tile-local")).toHaveAccessibleName("Grace's tile");
    expect(screen.getByTestId("tile-p1")).toBeInTheDocument();
    expect(harness.signaling().sent.at(-1)).toEqual({
      type: "media-state",
      audioEnabled: true,
      videoEnabled: true,
    });
  });

  it("lets a waiter leave from the waiting-approval screen", async () => {
    getRoomMock.mockResolvedValue(roomInfo({ waitingRoomEnabled: true }));
    const harness = renderRoom();
    await joinFromLobby(harness, "Grace");
    await harness.emit({ type: "waiting", roomId: ROOM_ID, self: { id: "p9", name: "Grace" } });

    await harness.user.click(
      within(await screen.findByTestId("waiting-approval")).getByRole("button", { name: "Leave" }),
    );

    expect(await screen.findByRole("heading", { name: "You left" })).toBeInTheDocument();
    expect(createdStreams[0].audio.stop).toHaveBeenCalledTimes(1);
    expect(harness.signaling().leaveCalls).toBe(1);
  });

  it("shows Your join request was declined when a moderator rejects the waiter", async () => {
    getRoomMock.mockResolvedValue(roomInfo({ waitingRoomEnabled: true }));
    const harness = renderRoom();
    await joinFromLobby(harness, "Grace");
    await harness.emit({ type: "waiting", roomId: ROOM_ID, self: { id: "p9", name: "Grace" } });
    await screen.findByTestId("waiting-approval");

    await harness.emit({
      type: "removed",
      reason: "waiting-rejected",
      byId: HOST.id,
      byName: HOST.name,
    });

    expect(
      await screen.findByRole("heading", { level: 1, name: "Your join request was declined" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Ada declined your request to join")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Rejoin" })).not.toBeInTheDocument();
    expect(createdStreams[0].audio.stop).toHaveBeenCalledTimes(1);
  });

  it("lets the host enable the waiting room, see waiters, admit one, and reject another", async () => {
    getRoomMock.mockResolvedValue(roomInfo());
    const harness = renderRoom();
    await admitViaLobby(harness);
    const sent = harness.signaling().sent;

    // No waiting list panel while the waiting room is off and nobody waits.
    expect(screen.queryByRole("heading", { name: "Waiting to join" })).not.toBeInTheDocument();

    await harness.user.click(screen.getByRole("button", { name: "Waiting room" }));
    expect(sent.at(-1)).toEqual({ type: "waiting-room", enabled: true });
    await harness.update({ settings: { waitingRoomEnabled: true } });
    expect(noticeBanner()).toHaveTextContent("Waiting room enabled");
    expect(screen.getByRole("button", { name: "Waiting room" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("heading", { name: "Waiting to join" })).toBeInTheDocument();

    await harness.update({
      waiting: [
        { id: "w1", name: "Grace" },
        { id: "w2", name: "Linus" },
      ],
    });
    const list = screen.getByRole("heading", { name: "Waiting to join" }).closest("section")!;
    expect(within(list).getByTestId("waiting-w1")).toHaveTextContent("Grace");
    expect(within(list).getByTestId("waiting-w2")).toHaveTextContent("Linus");

    await harness.user.click(screen.getByRole("button", { name: "Admit Grace" }));
    expect(sent.at(-1)).toEqual({ type: "admit", waitingId: "w1" });
    await harness.user.click(screen.getByRole("button", { name: "Reject Linus" }));
    expect(sent.at(-1)).toEqual({ type: "reject", waitingId: "w2" });
  });

  it("hides the waiting list from regular participants even when someone is waiting", async () => {
    getRoomMock.mockResolvedValue(roomInfo());
    const harness = renderRoom();
    await joinFromLobby(harness, "Grace");
    await harness.admit(GUEST, {
      participants: [selfPeer(HOST), selfPeer(GUEST)],
      waiting: [{ id: "w1", name: "Linus" }],
    });

    expect(screen.queryByRole("heading", { name: "Waiting to join" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Meeting settings" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Leave" })).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Roles, moderation, and permissions
// ---------------------------------------------------------------------------

describe("RoomPage session integration: moderation controls", () => {
  it("host moderates a participant through the participant list with exact protocol messages", async () => {
    getRoomMock.mockResolvedValue(roomInfo());
    const harness = renderRoom();
    await admitViaLobby(harness, HOST);
    await bringPeer(harness, GRACE);
    const sent = harness.signaling().sent;

    const row = screen.getByTestId("participant-p2");
    await harness.user.click(within(row).getByRole("button", { name: "Mute Grace" }));
    expect(sent.at(-1)).toEqual({ type: "participant-mute", participantId: "p2" });

    await harness.user.click(within(row).getByRole("button", { name: "Turn off Grace's camera" }));
    expect(sent.at(-1)).toEqual({ type: "participant-camera-off", participantId: "p2" });

    await harness.user.click(within(row).getByRole("button", { name: "Block Grace's chat" }));
    expect(sent.at(-1)).toEqual({
      type: "participant-chat-block",
      participantId: "p2",
      blocked: true,
    });

    await harness.user.click(within(row).getByRole("button", { name: "Make Grace a co-host" }));
    expect(sent.at(-1)).toEqual({ type: "set-cohost", participantId: "p2", enabled: true });

    // Server confirms the mute and camera-off via room-state, and promotes Grace.
    await harness.update({
      participants: [
        selfPeer(HOST),
        peerInfo("p2", "Grace", {
          role: "co-host",
          mediaState: { audioEnabled: false, videoEnabled: false },
          audioLocked: true,
          videoLocked: true,
          chatBlocked: true,
        }),
      ],
    });

    expect(noticeBanner()).toHaveTextContent("Grace is now a co-host");
    const updated = screen.getByTestId("participant-p2");
    expect(within(updated).getByText("Co-host")).toBeInTheDocument();
    expect(within(updated).getByTestId("participant-muted")).toBeInTheDocument();
    expect(within(updated).getByTestId("participant-camera-off")).toBeInTheDocument();
    expect(within(updated).getByTestId("participant-chat-blocked")).toBeInTheDocument();
    expect(within(updated).getByRole("button", { name: "Ask Grace to unmute" })).toBeInTheDocument();
    expect(
      within(updated).getByRole("button", { name: "Ask Grace to turn on camera" }),
    ).toBeInTheDocument();
    expect(within(updated).getByRole("button", { name: "Unblock Grace's chat" })).toBeInTheDocument();
    expect(
      within(updated).getByRole("button", { name: "Remove Grace as co-host" }),
    ).toBeInTheDocument();

    await harness.user.click(within(updated).getByRole("button", { name: "Ask Grace to unmute" }));
    expect(sent.at(-1)).toEqual({ type: "participant-ask-unmute", participantId: "p2" });
    await harness.user.click(
      within(updated).getByRole("button", { name: "Ask Grace to turn on camera" }),
    );
    expect(sent.at(-1)).toEqual({ type: "participant-ask-camera-on", participantId: "p2" });
    await harness.user.click(within(updated).getByRole("button", { name: "Unblock Grace's chat" }));
    expect(sent.at(-1)).toEqual({
      type: "participant-chat-block",
      participantId: "p2",
      blocked: false,
    });
    await harness.user.click(
      within(updated).getByRole("button", { name: "Remove Grace as co-host" }),
    );
    expect(sent.at(-1)).toEqual({ type: "set-cohost", participantId: "p2", enabled: false });
    await harness.user.click(
      within(updated).getByRole("button", { name: "Remove Grace from the meeting" }),
    );
    expect(sent.at(-1)).toEqual({ type: "kick", participantId: "p2" });
  });

  it("Mute all force-mutes and locks every other participant for the host, including co-hosts", async () => {
    getRoomMock.mockResolvedValue(roomInfo());
    const harness = renderRoom();
    await joinFromLobby(harness, "Ada");
    const cohost = peerInfo("p2", "Grace", { role: "co-host" });
    await harness.admit(HOST, { participants: [selfPeer(HOST), cohost, LINUS] });
    const sent = harness.signaling().sent;

    await harness.user.click(screen.getByRole("button", { name: "Mute all" }));
    expect(sent.at(-1)).toEqual({ type: "mute-all" });

    // Server: room-state with both targets muted/locked, then moderation to each.
    await harness.update({
      participants: [
        selfPeer(HOST),
        peerInfo("p2", "Grace", {
          role: "co-host",
          mediaState: { audioEnabled: false, videoEnabled: true },
          audioLocked: true,
        }),
        peerInfo("p3", "Linus", {
          mediaState: { audioEnabled: false, videoEnabled: true },
          audioLocked: true,
        }),
      ],
    });
    expect(within(screen.getByTestId("participant-p2")).getByTestId("participant-muted")).toBeInTheDocument();
    expect(within(screen.getByTestId("participant-p3")).getByTestId("participant-muted")).toBeInTheDocument();
    // The host's own microphone is unaffected.
    expect(screen.getByRole("button", { name: "Mute microphone" })).toBeEnabled();
  });

  it("a force-muted target is locked immediately, shows the notice, and cannot re-enable until asked", async () => {
    getRoomMock.mockResolvedValue(roomInfo());
    const harness = renderRoom();
    await joinFromLobby(harness, "Grace");
    await harness.admit(GUEST, { participants: [selfPeer(HOST), selfPeer(GUEST)] });
    const link = harness.linkFor("p1");
    act(() => link.setStatus("connected"));

    // Server ordering: room-state first (locks), then targeted moderation.
    await harness.update({
      participants: [
        selfPeer(HOST),
        selfPeer(GUEST, {
          mediaState: { audioEnabled: false, videoEnabled: true },
          audioLocked: true,
        }),
      ],
    });
    await harness.emit({ type: "moderation", action: "mute", byName: "Ada", message: "Ada muted you" });

    expect(createdStreams[0].audio.enabled).toBe(false);
    expect(noticeBanner()).toHaveTextContent("Ada muted you");
    const unmute = screen.getByRole("button", { name: "Unmute microphone" });
    expect(unmute).toBeDisabled();
    expect(screen.getByTestId("control-locks")).toHaveTextContent("Muted by host");
    // The disabled toggle cannot re-enable the track or signal a media-state.
    const sentAfterLock = harness.signaling().sent.length;
    await harness.user.click(unmute);
    expect(createdStreams[0].audio.enabled).toBe(false);
    expect(harness.signaling().sent).toHaveLength(sentAfterLock);

    // The host asks and clears the lock: still off until Grace accepts.
    const sentBefore = harness.signaling().sent.length;
    await harness.update({
      participants: [
        selfPeer(HOST),
        selfPeer(GUEST, { mediaState: { audioEnabled: false, videoEnabled: true } }),
      ],
    });
    await harness.emit({
      type: "moderation",
      action: "ask-unmute",
      byName: "Ada",
      message: "Ada asked you to unmute",
    });
    const prompt = screen.getByRole("alertdialog");
    expect(prompt).toHaveTextContent("Ada asked you to unmute");
    expect(createdStreams[0].audio.enabled).toBe(false);
    expect(harness.signaling().sent).toHaveLength(sentBefore);

    await harness.user.click(within(prompt).getByRole("button", { name: "Unmute" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(createdStreams[0].audio.enabled).toBe(true);
    expect(harness.signaling().sent.at(-1)).toEqual({
      type: "media-state",
      audioEnabled: true,
      videoEnabled: true,
    });
  });

  it("dismissing an ask-camera-on prompt keeps the camera off", async () => {
    getRoomMock.mockResolvedValue(roomInfo());
    const harness = renderRoom();
    await joinFromLobby(harness, "Grace");
    await harness.admit(GUEST, { participants: [selfPeer(HOST), selfPeer(GUEST)] });
    await harness.update({
      participants: [
        selfPeer(HOST),
        selfPeer(GUEST, {
          mediaState: { audioEnabled: true, videoEnabled: false },
          videoLocked: true,
        }),
      ],
    });
    await harness.emit({
      type: "moderation",
      action: "camera-off",
      byName: "Ada",
      message: "Ada turned off your camera",
    });
    expect(screen.getByRole("button", { name: "Turn on camera" })).toBeDisabled();
    expect(screen.getByTestId("control-locks")).toHaveTextContent("Camera turned off by host");
    expect(createdStreams[0].video.enabled).toBe(false);

    await harness.update({
      participants: [
        selfPeer(HOST),
        selfPeer(GUEST, { mediaState: { audioEnabled: true, videoEnabled: false } }),
      ],
    });
    await harness.emit({
      type: "moderation",
      action: "ask-camera-on",
      byName: "Ada",
      message: "Ada asked you to turn on your camera",
    });
    const prompt = screen.getByRole("alertdialog");
    await harness.user.click(within(prompt).getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(createdStreams[0].video.enabled).toBe(false);
    expect(screen.getByRole("button", { name: "Turn on camera" })).toBeEnabled();
  });

  it("a participant sees no moderation or settings controls for anyone", async () => {
    getRoomMock.mockResolvedValue(roomInfo());
    const harness = renderRoom();
    await joinFromLobby(harness, "Linus");
    const linus: SelfInfo = { id: "p3", name: "Linus", role: "participant" };
    await harness.admit(linus, {
      participants: [
        selfPeer(HOST),
        peerInfo("p2", "Grace", { role: "co-host" }),
        selfPeer(linus),
      ],
    });
    act(() => harness.linkFor("p1").setStatus("connected"));
    act(() => harness.linkFor("p2").setStatus("connected"));

    expect(screen.queryByRole("heading", { name: "Meeting settings" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mute all" })).not.toBeInTheDocument();
    for (const id of ["p1", "p2", "p3"]) {
      const row = screen.getByTestId(`participant-${id}`);
      expect(within(row).queryAllByRole("button")).toHaveLength(0);
    }

    // A room-state change promoting Linus reveals the co-host settings, not host-only ones.
    await harness.update({
      self: { ...linus, role: "co-host" },
      participants: [
        selfPeer(HOST),
        peerInfo("p2", "Grace", { role: "co-host" }),
        selfPeer({ ...linus, role: "co-host" }),
      ],
    });
    expect(noticeBanner()).toHaveTextContent("You are now a co-host");
    expect(screen.getByRole("heading", { name: "Meeting settings" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Lock meeting" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mute all" })).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "End meeting for everyone" }),
    ).not.toBeInTheDocument();
    // Co-hosts can moderate only plain participants (never the host, another co-host, or self).
    expect(within(screen.getByTestId("participant-p1")).queryAllByRole("button")).toHaveLength(0);
    expect(within(screen.getByTestId("participant-p2")).queryAllByRole("button")).toHaveLength(0);
    expect(within(screen.getByTestId("participant-p3")).queryAllByRole("button")).toHaveLength(0);
  });

  it("a co-host can moderate plain participants, lock, toggle chat, and admit waiters", async () => {
    getRoomMock.mockResolvedValue(roomInfo());
    const harness = renderRoom();
    await joinFromLobby(harness, "Grace");
    const cohost: SelfInfo = { id: "p2", name: "Grace", role: "co-host" };
    await harness.admit(cohost, {
      participants: [
        selfPeer(HOST),
        selfPeer(cohost),
        peerInfo("p3", "Linus"),
      ],
    });
    const sent = harness.signaling().sent;

    const linusRow = screen.getByTestId("participant-p3");
    await harness.user.click(within(linusRow).getByRole("button", { name: "Mute Linus" }));
    expect(sent.at(-1)).toEqual({ type: "participant-mute", participantId: "p3" });
    await harness.user.click(
      within(linusRow).getByRole("button", { name: "Remove Linus from the meeting" }),
    );
    expect(sent.at(-1)).toEqual({ type: "kick", participantId: "p3" });
    // No co-host management or chat blocking from the co-host controls? Co-hosts
    // CAN block chat but cannot promote/demote or mute all / end the meeting.
    expect(within(linusRow).queryByRole("button", { name: /co-host/i })).not.toBeInTheDocument();
    expect(within(linusRow).getByRole("button", { name: "Block Linus's chat" })).toBeInTheDocument();

    await harness.user.click(screen.getByRole("button", { name: "Disable chat" }));
    expect(sent.at(-1)).toEqual({ type: "chat-enabled", enabled: false });
    await harness.user.click(screen.getByRole("button", { name: "Lock meeting" }));
    expect(sent.at(-1)).toEqual({ type: "lock", locked: true });
  });

  it("renders server errors while admitted as a dismissible notice and keeps the session", async () => {
    getRoomMock.mockResolvedValue(roomInfo());
    const harness = renderRoom();
    await admitViaLobby(harness);

    await harness.emit({
      type: "error",
      code: "permission-denied",
      message: "You do not have permission to do that",
    });
    expect(noticeBanner()).toHaveTextContent("You do not have permission to do that");

    await harness.user.click(screen.getByRole("button", { name: "Dismiss notification" }));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Waiting for someone to join" })).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Chat
// ---------------------------------------------------------------------------

describe("RoomPage session integration: chat", () => {
  it("sends chat messages, renders broadcasts as plain text, and explains when chat is disabled or blocked", async () => {
    getRoomMock.mockResolvedValue(roomInfo());
    const harness = renderRoom();
    await admitViaLobby(harness, HOST);
    const sent = harness.signaling().sent;

    const chat = screen.getByRole("region", { name: "Chat" });
    await harness.user.type(within(chat).getByLabelText("Message"), "  hello all  ");
    await harness.user.click(within(chat).getByRole("button", { name: "Send" }));
    expect(sent.at(-1)).toEqual({ type: "chat", text: "hello all" });
    expect(within(chat).getByLabelText("Message")).toHaveValue("");

    const message: ChatMessage = {
      id: "m1",
      from: "p1",
      name: "Ada",
      text: "<img src=x onerror=alert(1)>",
      sentAt: 1700000000000,
    };
    await harness.emit({ type: "chat", message });
    expect(within(chat).getByText("<img src=x onerror=alert(1)>")).toBeInTheDocument();
    expect(chat.querySelector("img")).toBeNull();

    await harness.update({ settings: { chatEnabled: false } });
    expect(noticeBanner()).toHaveTextContent("Chat disabled");
    expect(within(chat).getByLabelText("Message")).toBeDisabled();
    expect(within(chat).getByRole("button", { name: "Send" })).toBeDisabled();
    expect(within(chat).getByTestId("chat-explanation")).toHaveTextContent(/disabled/i);

    await harness.update({
      settings: { chatEnabled: true },
      participants: [selfPeer(HOST, { chatBlocked: true })],
    });
    expect(within(chat).getByLabelText("Message")).toBeDisabled();
    expect(within(chat).getByTestId("chat-explanation")).toHaveTextContent(/blocked/i);
    // Blocked participants still receive new messages (read-only).
    await harness.emit({
      type: "chat",
      message: { ...message, id: "m2", from: "p2", name: "Grace", text: "still visible" },
    });
    expect(within(chat).getByText("still visible")).toBeInTheDocument();
  });

  it("relays a chat-blocked moderation event as a notice and unlocks when unblocked", async () => {
    getRoomMock.mockResolvedValue(roomInfo());
    const harness = renderRoom();
    await joinFromLobby(harness, "Grace");
    await harness.admit(GUEST, { participants: [selfPeer(HOST), selfPeer(GUEST)] });
    const chat = screen.getByRole("region", { name: "Chat" });

    await harness.emit({
      type: "moderation",
      action: "chat-blocked",
      byName: "Ada",
      message: "Ada blocked your chat",
    });
    await harness.update({
      participants: [selfPeer(HOST), selfPeer(GUEST, { chatBlocked: true })],
    });
    expect(noticeBanner()).toHaveTextContent("Ada blocked your chat");
    expect(within(chat).getByTestId("chat-explanation")).toHaveTextContent(/blocked/i);
    expect(within(chat).getByLabelText("Message")).toBeDisabled();

    await harness.emit({
      type: "moderation",
      action: "chat-unblocked",
      byName: "Ada",
      message: "Ada unblocked your chat",
    });
    await harness.update({
      participants: [selfPeer(HOST), selfPeer(GUEST)],
    });
    expect(within(chat).getByLabelText("Message")).toBeEnabled();
    expect(within(chat).queryByTestId("chat-explanation")).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Kick, end meeting, rejections
// ---------------------------------------------------------------------------

describe("RoomPage session integration: removal and ending", () => {
  it("shows You were removed from the meeting when kicked, releases media, and offers no Rejoin", async () => {
    getRoomMock.mockResolvedValue(roomInfo());
    const harness = renderRoom();
    await enterCall(harness, GUEST, selfPeer(HOST));
    const local = createdStreams[0];

    await harness.emit({
      type: "removed",
      reason: "kicked",
      byId: HOST.id,
      byName: HOST.name,
    });

    expect(
      await screen.findByRole("heading", { level: 1, name: "You were removed from the meeting" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Ada removed you from the meeting")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Rejoin" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Home" })).toHaveAttribute("href", "/");
    expect(local.audio.stop).toHaveBeenCalledTimes(1);
    expect(local.video.stop).toHaveBeenCalledTimes(1);
  });

  it("host ends the meeting for everyone after confirming; their own screen reads 'You ended the meeting for everyone' and clears the host token", async () => {
    window.sessionStorage.setItem(HOST_TOKEN_KEY, "host-secret-token");
    getRoomMock.mockResolvedValue(roomInfo());
    const harness = renderRoom();
    await admitViaLobby(harness, HOST);
    const sent = harness.signaling().sent;

    await harness.user.click(screen.getByRole("button", { name: "End meeting for everyone" }));
    // First click only reveals the confirmation step; nothing is sent yet.
    expect(sent.some((message) => message.type === "end-meeting")).toBe(false);
    const confirm = screen.getByRole("group", { name: "Confirm ending the meeting" });
    expect(within(confirm).getByText(/Everyone will be disconnected/i)).toBeInTheDocument();

    await harness.user.click(within(confirm).getByRole("button", { name: "Cancel" }));
    expect(
      screen.getByRole("button", { name: "End meeting for everyone" }),
    ).toBeInTheDocument();

    await harness.user.click(screen.getByRole("button", { name: "End meeting for everyone" }));
    await harness.user.click(
      within(screen.getByRole("group", { name: "Confirm ending the meeting" })).getByRole(
        "button",
        { name: "End for everyone" },
      ),
    );
    expect(sent.at(-1)).toEqual({ type: "end-meeting" });

    await harness.emit({
      type: "removed",
      reason: "meeting-ended",
      byId: HOST.id,
      byName: HOST.name,
    });

    expect(
      await screen.findByRole("heading", { level: 1, name: "You ended the meeting for everyone" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Rejoin" })).not.toBeInTheDocument();
    expect(createdStreams[0].audio.stop).toHaveBeenCalledTimes(1);
    expect(window.sessionStorage.getItem(HOST_TOKEN_KEY)).toBeNull();
  });

  it("another participant sees the host's name when the meeting is ended for everyone", async () => {
    getRoomMock.mockResolvedValue(roomInfo());
    const harness = renderRoom();
    await enterCall(harness, GUEST, selfPeer(HOST));

    await harness.emit({
      type: "removed",
      reason: "meeting-ended",
      byId: HOST.id,
      byName: HOST.name,
    });

    expect(
      await screen.findByRole("heading", { level: 1, name: "Ada ended the meeting for everyone" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Rejoin" })).not.toBeInTheDocument();
  });
});

describe("RoomPage session integration: join rejections", () => {
  it("turns a room-full join rejection into Meeting is full and stops lobby media", async () => {
    getRoomMock.mockResolvedValue(roomInfo({ participantCount: 1 }));
    const harness = renderRoom();
    await joinFromLobby(harness, "Ada");
    const local = createdStreams[0];

    await harness.emit({ type: "error", code: "room-full", message: "This meeting is full." });

    expect(await screen.findByRole("heading", { name: "Meeting is full" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Ready to join?" })).not.toBeInTheDocument();
    expect(local.audio.stop).toHaveBeenCalledTimes(1);
    expect(local.video.stop).toHaveBeenCalledTimes(1);
    expect(harness.signaling().leaveCalls).toBe(1);
    expect(harness.signaling().sent).toEqual([
      { type: "join", roomId: ROOM_ID, name: "Ada" },
    ]);
    expect(getRoomMock).toHaveBeenCalledTimes(1);

    // The ended session is disposed: late server messages do not resurrect the call.
    act(() => {
      harness.signaling().emit({
        type: "joined",
        roomId: ROOM_ID,
        self: HOST,
        participants: [selfPeer(HOST), GRACE],
        settings: DEFAULT_SETTINGS,
        waiting: [],
      });
      harness.signaling().emitClose({ code: 4002, reason: "room-full" });
    });
    expect(screen.getByRole("heading", { name: "Meeting is full" })).toBeInTheDocument();
  });

  it("turns a room-not-found join rejection into Meeting not found and stops lobby media", async () => {
    getRoomMock.mockResolvedValue(roomInfo());
    const harness = renderRoom();
    await joinFromLobby(harness, "Ada");
    const local = createdStreams[0];

    await harness.emit({ type: "error", code: "room-not-found", message: "Meeting not found" });

    expect(await screen.findByRole("heading", { name: "Meeting not found" })).toBeInTheDocument();
    expect(local.audio.stop).toHaveBeenCalledTimes(1);
    expect(local.video.stop).toHaveBeenCalledTimes(1);
    expect(harness.signaling().leaveCalls).toBe(1);
  });

  it("recovers from an invalid-name rejection back to a fresh lobby with the server message", async () => {
    getRoomMock.mockResolvedValue(roomInfo());
    const harness = renderRoom();
    await joinFromLobby(harness, "Ada");
    const firstMedia = createdStreams[0];

    await harness.emit({
      type: "error",
      code: "invalid-name",
      message: "Display name must be between 1 and 40 characters",
    });

    expect(await screen.findByRole("heading", { name: "Ready to join?" })).toBeInTheDocument();
    await screen.findByTestId("lobby-preview-video");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Display name must be between 1 and 40 characters",
    );
    expect(firstMedia.audio.stop).toHaveBeenCalledTimes(1);
    expect(createdStreams).toHaveLength(2);
    expect(screen.getByLabelText("Display name")).toHaveValue("Ada");
    expect(harness.signals).toHaveLength(1);
    expect(getRoomMock).toHaveBeenCalledTimes(2);
  });

  it("recovers from the advisory full check on join rejection without clearing the room", async () => {
    getRoomMock.mockResolvedValue(roomInfo({ maxParticipants: 3 }));
    const harness = renderRoom();
    await joinFromLobby(harness, "Ada");

    await harness.emit({ type: "error", code: "room-full", message: "This meeting is full." });

    expect(await screen.findByRole("heading", { name: "Meeting is full" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Home" })).toHaveAttribute("href", "/");
    expect(screen.getByRole("button", { name: "New meeting" })).toBeEnabled();
  });
});

// ---------------------------------------------------------------------------
// Loss, leave, rejoin, home
// ---------------------------------------------------------------------------

describe("RoomPage session integration: connection loss, leave, and rejoin", () => {
  it("shows the connection-lost overlay at lost status and retries through the session", async () => {
    getRoomMock.mockResolvedValue(roomInfo());
    const harness = renderRoom();
    await enterCall(harness, HOST, GRACE);

    act(() => {
      harness.linkFor(GRACE.id).setStatus("lost");
    });

    const overlay = await screen.findByRole("alert");
    expect(within(overlay).getByRole("heading", { name: "Connection lost" })).toBeInTheDocument();
    expect(statusPill()).toHaveTextContent("Reconnecting…");
    expect(createdStreams[0].audio.stop).not.toHaveBeenCalled();

    await harness.user.click(within(overlay).getByRole("button", { name: "Retry" }));
    expect(harness.linkFor(GRACE.id).retries).toBe(1);
    expect(harness.linkFor(GRACE.id).destroyed).toBe(0);
    expect(harness.signals).toHaveLength(1);

    // Reconnect clears the overlay.
    act(() => {
      harness.linkFor(GRACE.id).setStatus("connected");
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(statusPill()).toHaveTextContent("Connected");
  });

  it("unexpected signaling close shows Ended 'Connection lost' and releases all media", async () => {
    getRoomMock.mockResolvedValue(roomInfo());
    const harness = renderRoom();
    await enterCall(harness, HOST, GRACE);
    const firstLink = harness.linkFor(GRACE.id);
    const local = createdStreams[0];

    act(() => {
      harness.signaling().emitClose({ code: 1006, reason: "abnormal", expected: false });
    });

    expect(
      await screen.findByRole("heading", { level: 1, name: "Connection lost" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Rejoin" })).toBeEnabled();
    expect(screen.getByRole("link", { name: "Home" })).toHaveAttribute("href", "/");
    expect(firstLink.destroyed).toBe(1);
    expect(local.audio.stop).toHaveBeenCalledTimes(1);
    expect(local.video.stop).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("tile-p2")).not.toBeInTheDocument();
    expect(screen.queryByTestId("tile-local")).not.toBeInTheDocument();
  });

  it("Leave from a call shows 'You left', stops media, notifies the server, and Rejoin re-checks the room into the lobby with the saved name and host token", async () => {
    window.sessionStorage.setItem(HOST_TOKEN_KEY, "host-secret-token");
    getRoomMock.mockResolvedValue(roomInfo());
    const harness = renderRoom();
    await enterCall(harness, HOST, GRACE);
    const firstLink = harness.linkFor(GRACE.id);
    const firstMedia = createdStreams[0];
    const firstSignaling = harness.signaling();

    await harness.user.click(screen.getByRole("button", { name: "Leave" }));

    expect(await screen.findByRole("heading", { level: 1, name: "You left" })).toBeInTheDocument();
    expect(firstLink.destroyed).toBe(1);
    expect(firstSignaling.leaveCalls).toBe(1);
    expect(firstMedia.audio.stop).toHaveBeenCalledTimes(1);
    expect(firstMedia.video.stop).toHaveBeenCalledTimes(1);
    expect(firstMedia.audio.readyState).toBe("ended");
    expect(window.sessionStorage.getItem(DISPLAY_NAME_STORAGE_KEY)).toBe("Ada");
    // Leaving does not destroy the host token (only meeting-ended / not-found do).
    expect(window.sessionStorage.getItem(HOST_TOKEN_KEY)).toBe("host-secret-token");
    expect(getRoomMock).toHaveBeenCalledTimes(1);

    // Rejoin re-runs the room check and media acquisition, then returns to the lobby.
    await harness.user.click(screen.getByRole("button", { name: "Rejoin" }));

    await waitForLobbyPreview();
    expect(screen.getByRole("heading", { name: "Ready to join?" })).toBeInTheDocument();
    expect(screen.getByLabelText("Display name")).toHaveValue("Ada");
    await screen.findByTestId("lobby-preview-video");
    expect(getRoomMock).toHaveBeenCalledTimes(2);
    expect(getRoomMock).toHaveBeenNthCalledWith(2, ROOM_ID);
    expect(acquireLocalMediaMock).toHaveBeenCalledTimes(2);
    expect(createdStreams).toHaveLength(2);
    expect(createdStreams[1].audio.stop).not.toHaveBeenCalled();
    expect(createdStreams[1].video.stop).not.toHaveBeenCalled();
    expect((screen.getByTestId("lobby-preview-video") as HTMLVideoElement).srcObject).toBe(
      createdStreams[1].stream,
    );
    // No new signaling socket until the visitor joins again.
    expect(harness.signals).toHaveLength(1);

    // Joining again opens a fresh session for the same room with the host token.
    await harness.user.click(screen.getByRole("button", { name: "Join meeting" }));
    expect(screen.getByRole("heading", { name: "Joining meeting…" })).toBeInTheDocument();
    expect(harness.signals).toHaveLength(2);
    expect(harness.signaling().sent[0]).toEqual({
      type: "join",
      roomId: ROOM_ID,
      name: "Ada",
      hostToken: "host-secret-token",
    });

    // Rejoining into a room where someone else hosts makes the token holder host
    // and the previous host a co-host (the server decides via joined.self).
    const hostAgain: SelfInfo = { id: "p0", name: "Ada", role: "host" };
    const demoted: PeerInfo = peerInfo("p1", "Grace", { role: "co-host" });
    await harness.admit(hostAgain, {
      participants: [selfPeer(hostAgain), demoted],
    });
    expect(screen.getByRole("heading", { name: /with Grace/i })).toBeInTheDocument();
    expect(harness.linkFor("p1").role).toBe("initiator");
    expect(within(screen.getByTestId("participant-p0")).getByText("Host")).toBeInTheDocument();
    expect(within(screen.getByTestId("participant-p1")).getByText("Co-host")).toBeInTheDocument();
  });

  it("Leave from the waiting room leads to 'You left'; Home returns to the landing page", async () => {
    getRoomMock.mockResolvedValue(roomInfo());
    const harness = renderRoom();
    await admitViaLobby(harness);

    await harness.user.click(screen.getByRole("button", { name: "Leave" }));

    expect(await screen.findByRole("heading", { level: 1, name: "You left" })).toBeInTheDocument();
    expect(createdStreams[0].audio.stop).toHaveBeenCalledTimes(1);
    expect(harness.signaling().leaveCalls).toBe(1);

    await harness.user.click(screen.getByRole("link", { name: "Home" }));
    expect(await screen.findByTestId("landing-route")).toBeInTheDocument();
  });

  it("Leave from the lost overlay ends the call and releases media", async () => {
    getRoomMock.mockResolvedValue(roomInfo());
    const harness = renderRoom();
    await enterCall(harness, HOST, GRACE);

    act(() => {
      harness.linkFor(GRACE.id).setStatus("lost");
    });
    const overlay = await screen.findByRole("alert");
    await harness.user.click(within(overlay).getByRole("button", { name: "Leave" }));

    expect(await screen.findByRole("heading", { level: 1, name: "You left" })).toBeInTheDocument();
    expect(createdStreams[0].audio.stop).toHaveBeenCalledTimes(1);
    expect(createdStreams[0].video.stop).toHaveBeenCalledTimes(1);
    expect(harness.signaling().leaveCalls).toBe(1);
  });
});
