import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CallStatus } from "../src/call/callState";
import type { MediaState } from "../src/call/protocol";
import { CallView, type CallViewProps } from "../src/components/CallView";
import { StatusPill } from "../src/components/StatusPill";
import { FakeMediaStream, FakeMediaStreamTrack } from "./fakes/webrtc";

const ON: MediaState = { audioEnabled: true, videoEnabled: true };
const OFF: MediaState = { audioEnabled: false, videoEnabled: false };

function streamOf(...kinds: Array<"audio" | "video">): MediaStream {
  return new FakeMediaStream(
    kinds.map((kind) => new FakeMediaStreamTrack(kind)),
  ) as unknown as MediaStream;
}

function setup(overrides: Partial<CallViewProps> = {}) {
  const props: CallViewProps = {
    selfName: "Ada",
    peerName: "Grace",
    status: "connected",
    localStream: streamOf("audio", "video"),
    remoteStream: streamOf("audio", "video"),
    localMediaState: ON,
    peerMediaState: ON,
    hasAudio: true,
    hasVideo: true,
    onToggleAudio: vi.fn(),
    onToggleVideo: vi.fn(),
    onRetry: vi.fn(),
    onLeave: vi.fn(),
    ...overrides,
  };
  const result = render(<CallView {...props} />);
  return { ...result, props };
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
  it("renders the status pill, both tiles with streams, labels, and You tag", () => {
    const { props } = setup();

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("You’re with Grace");
    expect(screen.getByRole("status")).toHaveTextContent("Connected");

    const remote = screen.getByTestId("tile-remote");
    expect(within(remote).getByText("Grace")).toBeInTheDocument();
    const remoteVideo = within(remote).getByTestId("remote-video") as HTMLVideoElement;
    expect(remoteVideo.srcObject).toBe(props.remoteStream);
    expect(remoteVideo.muted).toBe(false);

    const local = screen.getByTestId("tile-local");
    expect(within(local).getByText("Ada")).toBeInTheDocument();
    expect(within(local).getByText("You")).toBeInTheDocument();
    const localVideo = within(local).getByTestId("local-video") as HTMLVideoElement;
    expect(localVideo.srcObject).toBe(props.localStream);
    expect(localVideo.muted).toBe(true);

    expect(screen.getByRole("button", { name: "Mute microphone" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Turn off camera" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Leave" })).toBeEnabled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("reflects peer media state with a muted indicator and camera-off placeholder", () => {
    setup({ peerMediaState: OFF });

    const remote = screen.getByTestId("tile-remote");
    expect(within(remote).getByTestId("muted-indicator")).toHaveAccessibleName("Grace is muted");
    expect(within(remote).getByTestId("camera-off-placeholder")).toBeInTheDocument();
    expect(within(remote).getByText("Camera off")).toBeInTheDocument();
    expect(within(remote).queryByTestId("remote-video")).not.toBeInTheDocument();

    // The local tile is unaffected by the peer's state.
    expect(within(screen.getByTestId("tile-local")).getByTestId("local-video")).toBeInTheDocument();
    expect(
      within(screen.getByTestId("tile-local")).queryByTestId("muted-indicator"),
    ).not.toBeInTheDocument();
  });

  it("reflects the local participant's muted and camera-off state in their own tile", () => {
    setup({ localMediaState: OFF });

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

    expect(props.onToggleAudio).toHaveBeenCalledTimes(1);
    expect(props.onToggleVideo).toHaveBeenCalledTimes(1);
    expect(props.onLeave).toHaveBeenCalledTimes(1);
    expect(props.onRetry).not.toHaveBeenCalled();
  });

  it("disables toggles for tracks that were not acquired", () => {
    setup({
      localMediaState: OFF,
      hasAudio: false,
      hasVideo: false,
      localStream: null,
    });
    expect(screen.getByRole("button", { name: "Unmute microphone" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Turn on camera" })).toBeDisabled();
  });

  it("shows Reconnecting… with controls during an interruption, without the lost overlay", () => {
    setup({ status: "interrupted" });

    expect(screen.getByRole("status")).toHaveTextContent("Reconnecting…");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Mute microphone" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Leave" })).toBeEnabled();
  });

  it("shows the connection-lost alert overlay with Retry and Leave when status is lost", async () => {
    const user = userEvent.setup();
    const { props } = setup({ status: "lost" });

    expect(screen.getByRole("status")).toHaveTextContent("Reconnecting…");
    const overlay = screen.getByRole("alert");
    expect(overlay).toHaveAccessibleName("Connection lost");
    expect(within(overlay).getByRole("heading", { name: "Connection lost" })).toBeInTheDocument();
    expect(within(overlay).getByText(/connection to Grace dropped/i)).toBeInTheDocument();

    // Tiles remain visible underneath, but the normal control bar is replaced
    // by the overlay actions (so there is a single Retry/Leave pair).
    expect(screen.getByTestId("tile-remote")).toBeInTheDocument();
    expect(screen.getByTestId("tile-local")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mute microphone" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Leave" })).toHaveLength(1);

    await user.click(within(overlay).getByRole("button", { name: "Retry" }));
    expect(props.onRetry).toHaveBeenCalledTimes(1);
    expect(props.onLeave).not.toHaveBeenCalled();

    await user.click(within(overlay).getByRole("button", { name: "Leave" }));
    expect(props.onLeave).toHaveBeenCalledTimes(1);
  });

  it("falls back to a neutral peer name when none is available", () => {
    setup({ peerName: "   ", status: "connecting" });
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("You’re with Guest");
    expect(screen.getByRole("status")).toHaveTextContent("Connecting…");
  });
});
