import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { MediaState } from "../src/call/protocol";
import { WaitingRoom, type WaitingRoomProps } from "../src/components/WaitingRoom";
import { FakeMediaStream, FakeMediaStreamTrack } from "./fakes/webrtc";
import {
  DEFAULT_SETTINGS,
  MEDIA_ON,
  mockActions,
  selfInfo,
  waitingInfo,
} from "./fakes/meeting";

const ROOM_URL = "https://meet.example.test/room/AbCdEfGhIjKlMnOpQrStUv";

function streamOf(...kinds: Array<"audio" | "video">): MediaStream {
  return new FakeMediaStream(
    kinds.map((kind) => new FakeMediaStreamTrack(kind)),
  ) as unknown as MediaStream;
}

function setup(overrides: Partial<WaitingRoomProps> = {}) {
  const actions = overrides.actions ?? mockActions();
  const props: WaitingRoomProps = {
    roomUrl: ROOM_URL,
    self: selfInfo({ id: "p1", name: "Ada", role: "host" }),
    selfMediaState: MEDIA_ON,
    selfAudioLocked: false,
    selfVideoLocked: false,
    selfChatBlocked: false,
    localStream: streamOf("audio", "video"),
    hasAudio: true,
    hasVideo: true,
    peers: [],
    settings: DEFAULT_SETTINGS,
    waiting: [],
    chatMessages: [],
    notice: null,
    prompt: null,
    actions,
    ...overrides,
  };
  const result = render(<WaitingRoom {...props} />);
  return { ...result, props, actions };
}

describe("WaitingRoom", () => {
  it("shows the waiting heading, shareable invite link with copy control, and local preview", () => {
    const { props } = setup();

    expect(
      screen.getByRole("heading", { level: 1, name: "Waiting for someone to join" }),
    ).toBeInTheDocument();
    const link = screen.getByLabelText("Invite link") as HTMLInputElement;
    expect(link.value).toBe(ROOM_URL);
    expect(link).toHaveAttribute("readonly");
    expect(screen.getByRole("button", { name: "Copy link" })).toBeEnabled();

    const tile = screen.getByTestId("tile-local");
    expect(tile).toHaveAccessibleName("Ada's tile");
    expect(within(tile).getByText("Ada")).toBeInTheDocument();
    expect(within(tile).getByText("You")).toBeInTheDocument();
    expect(within(tile).getByText("Host")).toBeInTheDocument();
    const video = screen.getByTestId("local-video") as HTMLVideoElement;
    expect(video.srcObject).toBe(props.localStream);
    expect(video.muted).toBe(true);

    expect(screen.queryByTestId("muted-indicator")).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows a dismissible room notice with status semantics", async () => {
    const user = userEvent.setup();
    const { props, rerender } = setup({ notice: "Grace left the meeting" });

    const notice = screen.getByRole("status");
    expect(notice).toHaveTextContent("Grace left the meeting");
    expect(within(notice).getByRole("button", { name: "Dismiss notification" })).toHaveTextContent(
      "Dismiss",
    );

    await user.click(screen.getByRole("button", { name: "Dismiss notification" }));
    expect(props.actions.onDismissNotice).toHaveBeenCalledTimes(1);

    rerender(<WaitingRoom {...props} notice={null} />);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("wires the controls and reflects the local media state and toggles", async () => {
    const user = userEvent.setup();
    const { props, rerender } = setup();

    await user.click(screen.getByRole("button", { name: "Mute microphone" }));
    await user.click(screen.getByRole("button", { name: "Turn off camera" }));
    await user.click(screen.getByRole("button", { name: "Leave" }));
    expect(props.actions.onToggleAudio).toHaveBeenCalledTimes(1);
    expect(props.actions.onToggleVideo).toHaveBeenCalledTimes(1);
    expect(props.actions.onLeave).toHaveBeenCalledTimes(1);

    const off: MediaState = { audioEnabled: false, videoEnabled: false };
    rerender(<WaitingRoom {...props} selfMediaState={off} />);
    expect(screen.getByRole("button", { name: "Unmute microphone" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "Turn on camera" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const tile = screen.getByTestId("tile-local");
    expect(within(tile).getByTestId("muted-indicator")).toHaveAccessibleName("Ada is muted");
    expect(within(tile).getByTestId("camera-off-placeholder")).toBeInTheDocument();
  });

  it("keeps toggles enabled when no local tracks were acquired (clicking acquires on demand)", () => {
    setup({
      localStream: null,
      selfMediaState: { audioEnabled: false, videoEnabled: false },
      hasAudio: false,
      hasVideo: false,
    });
    expect(screen.getByRole("button", { name: "Unmute microphone" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Turn on camera" })).toBeEnabled();
    expect(screen.getByTestId("camera-off-placeholder")).toBeInTheDocument();
  });

  it("disables the locked toggles and explains when a moderator forced mute/camera off", () => {
    setup({
      selfMediaState: { audioEnabled: false, videoEnabled: false },
      selfAudioLocked: true,
      selfVideoLocked: true,
    });
    expect(screen.getByRole("button", { name: "Unmute microphone" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Turn on camera" })).toBeDisabled();
    expect(screen.getByTestId("control-locks")).toHaveTextContent("Muted by host");
    expect(screen.getByTestId("control-locks")).toHaveTextContent("Camera turned off by host");
  });

  it("shows the solo host moderator panels: settings, waiting list, participants, and chat", async () => {
    const user = userEvent.setup();
    const { props, actions } = setup({
      waiting: [waitingInfo("w1", "Linus")],
      settings: { ...DEFAULT_SETTINGS, waitingRoomEnabled: true },
    });

    expect(screen.getByRole("heading", { name: "Participants" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Meeting settings" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Waiting to join" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Chat" })).toBeInTheDocument();
    expect(screen.getByTestId("waiting-w1")).toHaveTextContent("Linus");

    await user.click(screen.getByRole("button", { name: "Admit Linus" }));
    expect(actions.onAdmitWaiting).toHaveBeenCalledWith("w1");
    await user.click(screen.getByRole("button", { name: "Reject Linus" }));
    expect(actions.onRejectWaiting).toHaveBeenCalledWith("w1");

    await user.click(screen.getByRole("button", { name: "Lock meeting" }));
    expect(actions.onSetLocked).toHaveBeenCalledWith(true);
    await user.click(screen.getByRole("button", { name: "Waiting room" }));
    expect(actions.onSetWaitingRoom).toHaveBeenCalledWith(false);
    await user.click(screen.getByRole("button", { name: "Disable chat" }));
    expect(actions.onSetChatEnabled).toHaveBeenCalledWith(false);
    expect(props.actions.onMuteAll).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Mute all" }));
    expect(actions.onMuteAll).toHaveBeenCalledTimes(1);
  });

  it("hides moderator panels and only shows minimal panels to a regular participant", () => {
    setup({ self: selfInfo({ id: "p3", name: "Linus", role: "participant" }) });

    expect(screen.getByRole("heading", { name: "Participants" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Meeting settings" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Waiting to join" })).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Chat" })).toBeInTheDocument();
    expect(screen.getByTestId("participant-p3")).toBeInTheDocument();
  });

  it("shows the waiting list to a moderator only while the waiting room is on or someone is waiting", () => {
    const { rerender, props } = setup({
      self: selfInfo({ role: "co-host" }),
      waiting: [],
      settings: DEFAULT_SETTINGS,
    });
    expect(screen.queryByRole("heading", { name: "Waiting to join" })).not.toBeInTheDocument();

    rerender(
      <WaitingRoom
        {...props}
        settings={{ ...DEFAULT_SETTINGS, waitingRoomEnabled: true }}
        waiting={[]}
      />,
    );
    const list = screen.getByRole("heading", { name: "Waiting to join" }).closest("section")!;
    expect(within(list).getByText("No one is waiting right now.")).toBeInTheDocument();
  });

  it("renders an incoming ask prompt with accept and dismiss", async () => {
    const user = userEvent.setup();
    const { actions } = setup({
      prompt: {
        action: "ask-camera-on",
        byName: "Grace",
        message: "Grace asked you to turn on your camera",
      },
    });

    const prompt = screen.getByRole("alertdialog");
    expect(prompt).toHaveTextContent("Grace asked you to turn on your camera");
    await user.click(within(prompt).getByRole("button", { name: "Turn on camera" }));
    expect(actions.onAcceptPrompt).toHaveBeenCalledTimes(1);
    await user.click(within(prompt).getByRole("button", { name: "Dismiss" }));
    expect(actions.onDismissPrompt).toHaveBeenCalledTimes(1);
  });
});
