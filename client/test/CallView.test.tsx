import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CallStatus } from "../src/call/callState";
import type { ChatMessage } from "../src/call/protocol";
import { CallView, type CallViewProps } from "../src/components/CallView";
import { StatusPill } from "../src/components/StatusPill";
import { FakeMediaStream, FakeMediaStreamTrack } from "./fakes/webrtc";
import {
  DEFAULT_SETTINGS,
  MEDIA_OFF,
  MEDIA_ON,
  mockActions,
  peerInfo,
  selfInfo,
} from "./fakes/meeting";

function streamOf(...kinds: Array<"audio" | "video">): MediaStream {
  return new FakeMediaStream(
    kinds.map((kind) => new FakeMediaStreamTrack(kind)),
  ) as unknown as MediaStream;
}

function setup(overrides: Partial<CallViewProps> = {}) {
  const grace = peerInfo("p2", "Grace");
  const actions = overrides.actions ?? mockActions();
  const props: CallViewProps = {
    self: selfInfo({ id: "p1", name: "Ada", role: "host" }),
    selfMediaState: MEDIA_ON,
    selfAudioLocked: false,
    selfVideoLocked: false,
    selfChatBlocked: false,
    status: "connected",
    localStream: streamOf("audio", "video"),
    peers: [grace],
    peerStreams: { p2: streamOf("audio", "video") },
    peerStatuses: { p2: "connected" },
    settings: DEFAULT_SETTINGS,
    waiting: [],
    chatMessages: [],
    notice: null,
    prompt: null,
    hasAudio: true,
    hasVideo: true,
    actions,
    ...overrides,
  };
  const result = render(<CallView {...props} />);
  return { ...result, props, actions };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("StatusPill", () => {
  it.each([
    ["connecting", "Connecting…"],
    ["connected", "Connected"],
    ["interrupted", "Reconnecting…"],
    ["lost", "Reconnecting…"],
  ] as Array<[CallStatus, string]>)("announces %s as %s", (status, label) => {
    const { rerender } = render(<StatusPill status={status} />);
    const pill = screen.getByRole("status");
    expect(pill).toHaveTextContent(label);
    expect(pill).toHaveAttribute("data-status", status);

    rerender(<StatusPill status="connecting" />);
    expect(screen.getByRole("status")).toHaveTextContent("Connecting…");
    rerender(<StatusPill status="connected" />);
    expect(screen.getByRole("status")).toHaveTextContent("Connected");
    rerender(<StatusPill status="interrupted" />);
    expect(screen.getByRole("status")).toHaveTextContent("Reconnecting…");
  });
});

describe("CallView", () => {
  it("renders the status pill, remote and local tiles with streams, labels, and You tag", () => {
    const { props } = setup();

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("You're with Grace");
    expect(screen.getByRole("status")).toHaveTextContent("Connected");

    const remote = screen.getByTestId("tile-p2");
    expect(within(remote).getByText("Grace")).toBeInTheDocument();
    const remoteVideo = within(remote).getByTestId("video-p2") as HTMLVideoElement;
    expect(remoteVideo.srcObject).toBe(props.peerStreams.p2);
    expect(remoteVideo.muted).toBe(false);

    const local = screen.getByTestId("tile-local");
    expect(within(local).getByText("Ada")).toBeInTheDocument();
    expect(within(local).getByText("You")).toBeInTheDocument();
    expect(within(local).getByText("Host")).toBeInTheDocument();
    const localVideo = within(local).getByTestId("local-video") as HTMLVideoElement;
    expect(localVideo.srcObject).toBe(props.localStream);
    expect(localVideo.muted).toBe(true);

    expect(screen.getByRole("button", { name: "Mute microphone" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Turn off camera" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Leave" })).toBeEnabled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("renders a tile for every remote participant in a group call", () => {
    const linus = peerInfo("p3", "Linus", { role: "co-host" });
    setup({
      peers: [peerInfo("p2", "Grace"), linus],
      peerStreams: { p2: streamOf("audio", "video"), p3: streamOf("audio") },
      peerStatuses: { p2: "connected", p3: "connecting" },
    });

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "You're with Grace, Linus",
    );
    expect(screen.getByTestId("tile-p2")).toBeInTheDocument();
    expect(screen.getByTestId("tile-p3")).toBeInTheDocument();
    expect(screen.getByTestId("tile-local")).toBeInTheDocument();
    expect(within(screen.getByTestId("tile-p3")).getByText("Co-host")).toBeInTheDocument();
    expect(within(screen.getByTestId("tile-p3")).getByTestId("tile-status")).toHaveTextContent(
      "Connecting…",
    );
    expect(screen.getByTestId("tile-p2").closest(".call-view__grid")).toHaveAttribute(
      "data-count",
      "3",
    );
  });

  it("reflects a peer's media state with a muted indicator and camera-off placeholder", () => {
    setup({
      peers: [peerInfo("p2", "Grace", { mediaState: MEDIA_OFF })],
    });

    const remote = screen.getByTestId("tile-p2");
    expect(within(remote).getByTestId("muted-indicator")).toHaveAccessibleName("Grace is muted");
    expect(within(remote).getByTestId("camera-off-placeholder")).toBeInTheDocument();
    expect(within(remote).getByText("Camera off")).toBeInTheDocument();
    expect(within(remote).queryByTestId("video-p2")).not.toBeInTheDocument();

    // The local tile is unaffected by the peer's state.
    expect(within(screen.getByTestId("tile-local")).getByTestId("local-video")).toBeInTheDocument();
    expect(
      within(screen.getByTestId("tile-local")).queryByTestId("muted-indicator"),
    ).not.toBeInTheDocument();
  });

  it("reflects the local participant's muted and camera-off state in their own tile", () => {
    setup({ selfMediaState: MEDIA_OFF });

    const local = screen.getByTestId("tile-local");
    expect(within(local).getByTestId("muted-indicator")).toHaveAccessibleName("Ada is muted");
    expect(within(local).getByTestId("camera-off-placeholder")).toBeInTheDocument();
    expect(within(local).queryByTestId("local-video")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Unmute microphone" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "Turn on camera" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("forwards toggle, retry, and leave callbacks from the controls", async () => {
    const user = userEvent.setup();
    const { props } = setup();

    await user.click(screen.getByRole("button", { name: "Mute microphone" }));
    await user.click(screen.getByRole("button", { name: "Turn off camera" }));
    await user.click(screen.getByRole("button", { name: "Leave" }));

    expect(props.actions.onToggleAudio).toHaveBeenCalledTimes(1);
    expect(props.actions.onToggleVideo).toHaveBeenCalledTimes(1);
    expect(props.actions.onLeave).toHaveBeenCalledTimes(1);
    expect(props.actions.onRetry).not.toHaveBeenCalled();
  });

  it("keeps toggles enabled for tracks not yet acquired so they can be acquired on demand", () => {
    setup({
      selfMediaState: MEDIA_OFF,
      hasAudio: false,
      hasVideo: false,
      localStream: null,
    });
    expect(screen.getByRole("button", { name: "Unmute microphone" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Turn on camera" })).toBeEnabled();
  });

  it("locks toggles and labels them when a moderator forced mute/camera off", () => {
    setup({
      selfMediaState: MEDIA_OFF,
      selfAudioLocked: true,
      selfVideoLocked: true,
    });
    expect(screen.getByRole("button", { name: "Unmute microphone" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Turn on camera" })).toBeDisabled();
    const locks = screen.getByTestId("control-locks");
    expect(locks).toHaveTextContent("Muted by host");
    expect(locks).toHaveTextContent("Camera turned off by host");
  });

  it("shows Reconnecting… with controls during an interruption, without the lost overlay", () => {
    setup({ status: "interrupted", peerStatuses: { p2: "interrupted" } });

    // The aggregate status pill and the peer tile both show the reconnect state.
    const statuses = screen.getAllByRole("status");
    expect(statuses[0]).toHaveTextContent("Reconnecting…");
    expect(within(screen.getByTestId("tile-p2")).getByTestId("tile-status")).toHaveTextContent(
      "Reconnecting…",
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Mute microphone" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Leave" })).toBeEnabled();
  });

  it("shows the connection-lost alert overlay with Retry and Leave when status is lost", async () => {
    const user = userEvent.setup();
    const { props } = setup({ status: "lost", peerStatuses: { p2: "lost" } });

    expect(screen.getByRole("status")).toHaveTextContent("Reconnecting…");
    const overlay = screen.getByRole("alert");
    expect(overlay).toHaveAccessibleName("Connection lost");
    expect(within(overlay).getByRole("heading", { name: "Connection lost" })).toBeInTheDocument();
    expect(within(overlay).getByText(/connection to everyone in this meeting/i)).toBeInTheDocument();

    // Tiles remain visible underneath, but the normal control bar is replaced
    // by the overlay actions (so there is a single Retry/Leave pair).
    expect(screen.getByTestId("tile-p2")).toBeInTheDocument();
    expect(screen.getByTestId("tile-local")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mute microphone" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Leave" })).toHaveLength(1);

    await user.click(within(overlay).getByRole("button", { name: "Retry" }));
    expect(props.actions.onRetry).toHaveBeenCalledTimes(1);
    expect(props.actions.onLeave).not.toHaveBeenCalled();

    await user.click(within(overlay).getByRole("button", { name: "Leave" }));
    expect(props.actions.onLeave).toHaveBeenCalledTimes(1);
  });

  it("does not show the lost overlay when some links are interrupted but not all are lost", () => {
    setup({
      status: "interrupted",
      peers: [peerInfo("p2", "Grace"), peerInfo("p3", "Linus")],
      peerStatuses: { p2: "lost", p3: "connected" },
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(within(screen.getByTestId("tile-p2")).getByTestId("tile-status")).toHaveTextContent(
      "Reconnecting…",
    );
    expect(within(screen.getByTestId("tile-p3")).queryByTestId("tile-status")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Mute microphone" })).toBeEnabled();
  });

  it("falls back to a neutral peer name when none is available", () => {
    setup({ peers: [peerInfo("p2", "   ")], peerStreams: {}, status: "connecting" });
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("You're with Guest");
    const status = screen.getAllByRole("status")[0];
    expect(status).toHaveTextContent("Connecting…");
  });

  it("shows the meeting title without peers for an admitted participant", () => {
    setup({ peers: [], peerStreams: {}, peerStatuses: {}, status: "connecting" });
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("You're in the meeting");
  });

  it("renders moderator panels for the host and host-only actions", () => {
    setup({
      self: selfInfo({ role: "host" }),
      waiting: [{ id: "w1", name: "Linus" }],
    });

    expect(screen.getByRole("heading", { name: "Participants" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Meeting settings" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Waiting to join" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Chat" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Mute all" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "End meeting for everyone" })).toBeInTheDocument();
  });

  it("hides settings, waiting list, and host-only actions from regular participants", () => {
    setup({
      self: selfInfo({ id: "p3", name: "Linus", role: "participant" }),
      peers: [peerInfo("p1", "Ada", { role: "host" }), peerInfo("p2", "Grace")],
      selfChatBlocked: true,
    });

    expect(screen.getByRole("heading", { name: "Participants" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Meeting settings" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Waiting to join" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mute all" })).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Chat" })).toBeInTheDocument();
    expect(screen.getByTestId("chat-explanation")).toHaveTextContent(/blocked/i);
  });

  it("shows co-host settings but not the host-only actions", () => {
    setup({ self: selfInfo({ id: "p2", name: "Grace", role: "co-host" }) });

    expect(screen.getByRole("heading", { name: "Meeting settings" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Lock meeting" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mute all" })).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "End meeting for everyone" }),
    ).not.toBeInTheDocument();
  });

  it("renders a targeted moderation prompt and forwards accept/dismiss", async () => {
    const user = userEvent.setup();
    const { props } = setup({
      prompt: {
        action: "ask-unmute",
        byName: "Grace",
        message: "Grace asked you to unmute",
      },
    });

    const prompt = screen.getByRole("alertdialog");
    expect(prompt).toHaveTextContent("Grace asked you to unmute");
    await user.click(within(prompt).getByRole("button", { name: "Unmute" }));
    expect(props.actions.onAcceptPrompt).toHaveBeenCalledTimes(1);
    await user.click(within(prompt).getByRole("button", { name: "Dismiss" }));
    expect(props.actions.onDismissPrompt).toHaveBeenCalledTimes(1);
  });

  it("renders a dismissible notice above the stage", async () => {
    const user = userEvent.setup();
    const { props } = setup({ notice: "Grace joined the meeting" });

    const notice = screen
      .getByText("Grace joined the meeting")
      .closest('[role="status"]') as HTMLElement;
    expect(notice).not.toBeNull();
    await user.click(within(notice).getByRole("button", { name: "Dismiss notification" }));
    expect(props.actions.onDismissNotice).toHaveBeenCalledTimes(1);
  });

  it("renders chat messages and forwards sends through the composer", async () => {
    const user = userEvent.setup();
    const messages: ChatMessage[] = [
      { id: "m1", from: "p2", name: "Grace", text: "Hello <b>there</b>", sentAt: 1 },
    ];
    const { actions } = setup({ chatMessages: messages });

    const chat = screen.getByRole("region", { name: "Chat" });
    expect(within(chat).getByText("Hello <b>there</b>")).toBeInTheDocument();
    expect(within(chat).queryByText("there", { selector: "b" })).not.toBeInTheDocument();

    await user.type(within(chat).getByLabelText("Message"), "hi all");
    await user.click(within(chat).getByRole("button", { name: "Send" }));
    expect(actions.onSendChat).toHaveBeenCalledWith("hi all");
  });
});
