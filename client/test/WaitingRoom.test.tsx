import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { MediaState } from "../src/call/protocol";
import { WaitingRoom, type WaitingRoomProps } from "../src/components/WaitingRoom";
import { FakeMediaStream, FakeMediaStreamTrack } from "./fakes/webrtc";

const ROOM_URL = "https://meet.example.test/room/AbCdEfGhIjKlMnOpQrStUv";
const ON: MediaState = { audioEnabled: true, videoEnabled: true };

function streamOf(...kinds: Array<"audio" | "video">): MediaStream {
  return new FakeMediaStream(
    kinds.map((kind) => new FakeMediaStreamTrack(kind)),
  ) as unknown as MediaStream;
}

function setup(overrides: Partial<WaitingRoomProps> = {}) {
  const props: WaitingRoomProps = {
    roomUrl: ROOM_URL,
    selfName: "Ada",
    localStream: streamOf("audio", "video"),
    mediaState: ON,
    hasAudio: true,
    hasVideo: true,
    notice: null,
    onDismissNotice: vi.fn(),
    onToggleAudio: vi.fn(),
    onToggleVideo: vi.fn(),
    onLeave: vi.fn(),
    ...overrides,
  };
  const result = render(<WaitingRoom {...props} />);
  return { ...result, props };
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
    const video = screen.getByTestId("local-video") as HTMLVideoElement;
    expect(video.srcObject).toBe(props.localStream);
    expect(video.muted).toBe(true);

    expect(screen.queryByTestId("muted-indicator")).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows a dismissible peer-left notice with status semantics", async () => {
    const user = userEvent.setup();
    const { props, rerender } = setup({ notice: "Grace left the meeting" });

    const notice = screen.getByRole("status");
    expect(notice).toHaveTextContent("Grace left the meeting");
    expect(within(notice).getByRole("button", { name: "Dismiss notification" })).toHaveTextContent(
      "Dismiss",
    );

    await user.click(screen.getByRole("button", { name: "Dismiss notification" }));
    expect(props.onDismissNotice).toHaveBeenCalledTimes(1);

    rerender(<WaitingRoom {...props} notice={null} />);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("wires the controls and reflects the local media state and toggles", async () => {
    const user = userEvent.setup();
    const { props, rerender } = setup();

    await user.click(screen.getByRole("button", { name: "Mute microphone" }));
    await user.click(screen.getByRole("button", { name: "Turn off camera" }));
    await user.click(screen.getByRole("button", { name: "Leave" }));
    expect(props.onToggleAudio).toHaveBeenCalledTimes(1);
    expect(props.onToggleVideo).toHaveBeenCalledTimes(1);
    expect(props.onLeave).toHaveBeenCalledTimes(1);

    const off: MediaState = { audioEnabled: false, videoEnabled: false };
    rerender(<WaitingRoom {...props} mediaState={off} />);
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

  it("disables toggles when no local tracks were acquired", () => {
    setup({
      localStream: null,
      mediaState: { audioEnabled: false, videoEnabled: false },
      hasAudio: false,
      hasVideo: false,
    });
    expect(screen.getByRole("button", { name: "Unmute microphone" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Turn on camera" })).toBeDisabled();
    expect(screen.getByTestId("camera-off-placeholder")).toBeInTheDocument();
  });
});
