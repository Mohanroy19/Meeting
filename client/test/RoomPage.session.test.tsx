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
  ClientMessage,
  IceCandidateData,
  PeerInfo,
  ServerMessage,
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
const SELF = { id: "p1", name: "Ada" };
const GRACE: PeerInfo = {
  id: "p2",
  name: "Grace",
  mediaState: { audioEnabled: true, videoEnabled: true },
};
const LINUS: PeerInfo = {
  id: "p3",
  name: "Linus",
  mediaState: { audioEnabled: true, videoEnabled: true },
};

function roomInfo(overrides: Partial<RoomInfo> = {}): RoomInfo {
  return { roomId: ROOM_ID, participantCount: 0, full: false, ...overrides };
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

  addRemoteCandidate(_candidate: IceCandidateData): void {}

  handleRestartRequest(): void {}

  retry(): void {
    this.retries += 1;
  }

  updateIceServers(_iceServers: RTCIceServer[]): void {}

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

  const signaling = (): FakeSignaling => {
    const fake = signals.at(-1);
    if (fake === undefined) throw new Error("No signaling client created yet");
    return fake;
  };
  const link = (): FakePeerLink => {
    const fake = links.at(-1);
    if (fake === undefined) throw new Error("No PeerLink created yet");
    return fake;
  };

  return { ...view, signals, links, fetchIceServers, signaling, link, user };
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

async function admitAlone(harness: Harness): Promise<void> {
  await act(async () => {
    harness.signaling().emit({ type: "joined", roomId: ROOM_ID, self: SELF, peer: null });
    await flushMicrotasks();
  });
  await screen.findByRole("heading", { name: "Waiting for someone to join" });
}

async function bringPeer(harness: Harness, peer: PeerInfo = GRACE): Promise<void> {
  await act(async () => {
    harness.signaling().emit({ type: "peer-joined", peer });
    await flushMicrotasks();
  });
  await screen.findByRole("heading", { name: new RegExp(`with ${peer.name}`, "i") });
}

async function enterCall(harness: Harness, name = "Ada", peer: PeerInfo = GRACE): Promise<void> {
  await joinFromLobby(harness, name);
  await admitAlone(harness);
  await bringPeer(harness, peer);
  act(() => {
    harness.link().setStatus("connected");
  });
  expect(screen.getByRole("status")).toHaveTextContent("Connected");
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
  it("joins from the lobby, shows the waiting room alone, and switches to the call when a peer arrives", async () => {
    getRoomMock.mockResolvedValue(roomInfo());
    const harness = renderRoom();

    await waitForLobbyPreview();
    const invite = screen.getByLabelText("Invite link") as HTMLInputElement;
    expect(invite.value).toBe(roomShareUrl(ROOM_ID));
    await harness.user.type(screen.getByLabelText("Display name"), "Ada");
    await harness.user.click(screen.getByRole("button", { name: "Join meeting" }));

    expect(screen.getByRole("heading", { name: "Joining meeting…" })).toBeInTheDocument();
    expect(harness.signals).toHaveLength(1);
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

    await bringPeer(harness, GRACE);

    expect(harness.fetchIceServers).toHaveBeenCalledTimes(1);
    expect(harness.links).toHaveLength(1);
    expect(harness.link().role).toBe("initiator");
    expect(harness.link().remoteStream).toBeDefined();
    expect(screen.getByRole("status")).toHaveTextContent("Connecting…");
    expect(screen.getByTestId("tile-remote")).toHaveAccessibleName("Grace's tile");
    expect(screen.getByTestId("tile-local")).toHaveAccessibleName("Ada's tile");
    const remoteVideo = screen.getByTestId("remote-video") as HTMLVideoElement;
    expect(remoteVideo.srcObject).toBe(harness.link().remoteStream);

    act(() => {
      harness.link().setStatus("connected");
      harness.link().addRemoteVideo();
    });

    expect(screen.getByRole("status")).toHaveTextContent("Connected");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("joins a room with an existing participant as the answerer and handles their offer", async () => {
    getRoomMock.mockResolvedValue(roomInfo({ participantCount: 1 }));
    const harness = renderRoom();

    await joinFromLobby(harness, "Ada");

    await act(async () => {
      harness
        .signaling()
        .emit({ type: "joined", roomId: ROOM_ID, self: SELF, peer: GRACE });
      await flushMicrotasks();
    });

    expect(screen.getByRole("heading", { name: /with Grace/i })).toBeInTheDocument();
    expect(harness.links).toHaveLength(1);
    expect(harness.link().role).toBe("answerer");
    expect(harness.signaling().sent).toEqual([
      { type: "join", roomId: ROOM_ID, name: "Ada" },
      { type: "media-state", audioEnabled: true, videoEnabled: true },
    ]);

    await act(async () => {
      harness.signaling().emit({ type: "offer", from: GRACE.id, sdp: "v=0 offer" });
      await flushMicrotasks();
    });
    expect(harness.link().offers).toEqual(["v=0 offer"]);

    act(() => {
      harness.link().setStatus("connected");
    });
    expect(screen.getByRole("status")).toHaveTextContent("Connected");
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
    expect(within(localTile).getByTestId("muted-indicator")).toHaveAccessibleName(
      "Ada is muted",
    );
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

  it("peer-left returns to waiting with a dismissible notice, and a new peer gets a fresh PeerLink", async () => {
    getRoomMock.mockResolvedValue(roomInfo());
    const harness = renderRoom();
    await enterCall(harness, "Ada", GRACE);
    const firstLink = harness.link();

    act(() => {
      harness.signaling().emit({ type: "peer-left", peerId: GRACE.id });
    });

    expect(
      await screen.findByRole("heading", { name: "Waiting for someone to join" }),
    ).toBeInTheDocument();
    expect(firstLink.destroyed).toBe(1);
    const notice = screen.getByRole("status");
    expect(notice).toHaveTextContent("Grace left the meeting");
    expect(screen.getByLabelText("Invite link")).toHaveValue(roomShareUrl(ROOM_ID));
    expect(screen.queryByTestId("tile-remote")).not.toBeInTheDocument();
    // Local media and the waiting-room controls stay usable.
    expect(screen.getByTestId("local-video")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Mute microphone" })).toBeEnabled();

    await harness.user.click(screen.getByRole("button", { name: "Dismiss notification" }));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();

    await bringPeer(harness, LINUS);
    expect(harness.links).toHaveLength(2);
    expect(harness.link()).not.toBe(firstLink);
    expect(harness.link().role).toBe("initiator");
    expect(screen.getByTestId("tile-remote")).toHaveAccessibleName("Linus's tile");
    expect(harness.fetchIceServers).toHaveBeenCalledTimes(1);
    harness.link().sendOffer("v=0 fresh-offer");
    expect(harness.signaling().sent.at(-1)).toEqual({ type: "offer", sdp: "v=0 fresh-offer" });
  });
});

// ---------------------------------------------------------------------------
// Rejections
// ---------------------------------------------------------------------------

describe("RoomPage session integration: join rejections", () => {
  it("turns a room-full join rejection into Meeting is full and stops lobby media", async () => {
    getRoomMock.mockResolvedValue(roomInfo({ participantCount: 1 }));
    const harness = renderRoom();
    await joinFromLobby(harness, "Ada");
    const local = createdStreams[0];

    await act(async () => {
      harness
        .signaling()
        .emit({ type: "error", code: "room-full", message: "This meeting is already full." });
    });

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
      harness.signaling().emit({ type: "peer-joined", peer: GRACE });
      harness.signaling().emitClose({ code: 4002, reason: "room-full" });
    });
    expect(screen.getByRole("heading", { name: "Meeting is full" })).toBeInTheDocument();
  });

  it("turns a room-not-found join rejection into Meeting not found and stops lobby media", async () => {
    getRoomMock.mockResolvedValue(roomInfo());
    const harness = renderRoom();
    await joinFromLobby(harness, "Ada");
    const local = createdStreams[0];

    await act(async () => {
      harness
        .signaling()
        .emit({ type: "error", code: "room-not-found", message: "Meeting not found" });
    });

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

    await act(async () => {
      harness.signaling().emit({
        type: "error",
        code: "invalid-name",
        message: "Display name must be between 1 and 40 characters",
      });
    });

    expect(
      await screen.findByRole("heading", { name: "Ready to join?" }),
    ).toBeInTheDocument();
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
});

// ---------------------------------------------------------------------------
// Loss, leave, rejoin, home
// ---------------------------------------------------------------------------

describe("RoomPage session integration: connection loss, leave, and rejoin", () => {
  it("shows the connection-lost overlay at lost status and retries through the session", async () => {
    getRoomMock.mockResolvedValue(roomInfo());
    const harness = renderRoom();
    await enterCall(harness, "Ada", GRACE);

    act(() => {
      harness.link().setStatus("lost");
    });

    const overlay = await screen.findByRole("alert");
    expect(within(overlay).getByRole("heading", { name: "Connection lost" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Reconnecting…");
    expect(createdStreams[0].audio.stop).not.toHaveBeenCalled();

    await harness.user.click(within(overlay).getByRole("button", { name: "Retry" }));
    expect(harness.link().retries).toBe(1);
    expect(harness.link().destroyed).toBe(0);
    expect(harness.signals).toHaveLength(1);

    // Reconnect clears the overlay.
    act(() => {
      harness.link().setStatus("connected");
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Connected");
  });

  it("unexpected signaling close shows Ended 'Connection lost' and releases all media", async () => {
    getRoomMock.mockResolvedValue(roomInfo());
    const harness = renderRoom();
    await enterCall(harness, "Ada", GRACE);
    const firstLink = harness.link();
    const local = createdStreams[0];

    act(() => {
      harness.signaling().emitClose({ code: 1006, reason: "abnormal", expected: false });
    });

    expect(
      await screen.findByRole("heading", { name: "Connection lost" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Rejoin" })).toBeEnabled();
    expect(screen.getByRole("link", { name: "Home" })).toHaveAttribute("href", "/");
    expect(firstLink.destroyed).toBe(1);
    expect(local.audio.stop).toHaveBeenCalledTimes(1);
    expect(local.video.stop).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("tile-remote")).not.toBeInTheDocument();
    expect(screen.queryByTestId("tile-local")).not.toBeInTheDocument();
  });

  it("Leave from a call shows 'You left', stops media, notifies the server, and Rejoin re-checks the room into the lobby with the saved name", async () => {
    getRoomMock.mockResolvedValue(roomInfo());
    const harness = renderRoom();
    await enterCall(harness, "Ada", GRACE);
    const firstLink = harness.link();
    const firstMedia = createdStreams[0];
    const firstSignaling = harness.signaling();

    await harness.user.click(screen.getByRole("button", { name: "Leave" }));

    expect(await screen.findByRole("heading", { name: "You left" })).toBeInTheDocument();
    expect(firstLink.destroyed).toBe(1);
    expect(firstSignaling.leaveCalls).toBe(1);
    expect(firstMedia.audio.stop).toHaveBeenCalledTimes(1);
    expect(firstMedia.video.stop).toHaveBeenCalledTimes(1);
    expect(firstMedia.audio.readyState).toBe("ended");
    expect(window.sessionStorage.getItem(DISPLAY_NAME_STORAGE_KEY)).toBe("Ada");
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

    // Joining again opens a fresh session for the same room.
    await harness.user.click(screen.getByRole("button", { name: "Join meeting" }));
    expect(screen.getByRole("heading", { name: "Joining meeting…" })).toBeInTheDocument();
    expect(harness.signals).toHaveLength(2);
    expect(harness.signaling().sent[0]).toEqual({
      type: "join",
      roomId: ROOM_ID,
      name: "Ada",
    });
    await act(async () => {
      harness
        .signaling()
        .emit({ type: "joined", roomId: ROOM_ID, self: SELF, peer: GRACE });
      await flushMicrotasks();
    });
    expect(screen.getByRole("heading", { name: /with Grace/i })).toBeInTheDocument();
    expect(harness.link().role).toBe("answerer");
  });

  it("Leave from the waiting room leads to 'You left'; Home returns to the landing page", async () => {
    getRoomMock.mockResolvedValue(roomInfo());
    const harness = renderRoom();
    await joinFromLobby(harness, "Ada");
    await admitAlone(harness);

    await harness.user.click(screen.getByRole("button", { name: "Leave" }));

    expect(await screen.findByRole("heading", { name: "You left" })).toBeInTheDocument();
    expect(createdStreams[0].audio.stop).toHaveBeenCalledTimes(1);
    expect(harness.signaling().leaveCalls).toBe(1);

    await harness.user.click(screen.getByRole("link", { name: "Home" }));
    expect(await screen.findByTestId("landing-route")).toBeInTheDocument();
  });

  it("Leave from the lost overlay ends the call and releases media", async () => {
    getRoomMock.mockResolvedValue(roomInfo());
    const harness = renderRoom();
    await enterCall(harness, "Ada", GRACE);

    act(() => {
      harness.link().setStatus("lost");
    });
    const overlay = await screen.findByRole("alert");
    await harness.user.click(within(overlay).getByRole("button", { name: "Leave" }));

    expect(await screen.findByRole("heading", { name: "You left" })).toBeInTheDocument();
    expect(createdStreams[0].audio.stop).toHaveBeenCalledTimes(1);
    expect(createdStreams[0].video.stop).toHaveBeenCalledTimes(1);
    expect(harness.signaling().leaveCalls).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Entry states still work with the session layer mounted
// ---------------------------------------------------------------------------

describe("RoomPage session integration: entry states", () => {
  it("shows Meeting not found for an unknown room without creating a session or acquiring media", async () => {
    const { ApiError } = await import("../src/lib/api");
    getRoomMock.mockRejectedValue(new ApiError("room-not-found", "Meeting not found", 404));
    renderRoom();

    expect(await screen.findByRole("heading", { name: "Meeting not found" })).toBeInTheDocument();
    expect(acquireLocalMediaMock).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Rejoin" })).not.toBeInTheDocument();
  });

  it("shows Meeting is full from the advisory check without acquiring media", async () => {
    getRoomMock.mockResolvedValue(roomInfo({ participantCount: 2, full: true }));
    renderRoom();

    expect(await screen.findByRole("heading", { name: "Meeting is full" })).toBeInTheDocument();
    expect(acquireLocalMediaMock).not.toHaveBeenCalled();
    expect(screen.queryByRole("heading", { name: "Ready to join?" })).not.toBeInTheDocument();
  });
});
