import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  WaitingApproval,
  type WaitingApprovalProps,
} from "../src/components/WaitingApproval";
import { FakeMediaStream, FakeMediaStreamTrack } from "./fakes/webrtc";
import { MEDIA_ON } from "./fakes/meeting";

function streamOf(...kinds: Array<"audio" | "video">): MediaStream {
  return new FakeMediaStream(
    kinds.map((kind) => new FakeMediaStreamTrack(kind)),
  ) as unknown as MediaStream;
}

function setup(overrides: Partial<WaitingApprovalProps> = {}) {
  const props: WaitingApprovalProps = {
    selfName: "Grace",
    localStream: streamOf("audio", "video"),
    mediaState: MEDIA_ON,
    onLeave: vi.fn(),
    ...overrides,
  };
  const result = render(<WaitingApproval {...props} />);
  return { ...result, props };
}

describe("WaitingApproval", () => {
  it("tells the visitor they are waiting for the host and shows their local preview", () => {
    const { props } = setup();

    expect(
      screen.getByRole("heading", { level: 1, name: "Waiting for the host to let you in" }),
    ).toBeInTheDocument();
    expect(screen.getAllByText("Grace").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(/your request to join has been sent/i)).toBeInTheDocument();

    const preview = screen.getByTestId("tile-local");
    expect(preview).toHaveAccessibleName("Grace's tile");
    expect(within(preview).getByText("You")).toBeInTheDocument();
    const video = screen.getByTestId("local-video") as HTMLVideoElement;
    expect(video.srcObject).toBe(props.localStream);
    expect(video.muted).toBe(true);
  });

  it("offers only Leave: no peer media, chat, participants, settings, or media toggles", () => {
    setup();
    expect(screen.getByRole("button", { name: "Leave" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Mute microphone" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Turn off camera" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Chat" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Participants" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Meeting settings" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Waiting to join" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Invite link")).not.toBeInTheDocument();
    expect(screen.queryByRole("listitem")).not.toBeInTheDocument();
  });

  it("calls onLeave from the Leave button", async () => {
    const user = userEvent.setup();
    const { props } = setup();
    await user.click(screen.getByRole("button", { name: "Leave" }));
    expect(props.onLeave).toHaveBeenCalledTimes(1);
  });

  it("shows a camera-off placeholder when the local camera is off or missing", () => {
    setup({
      localStream: null,
      mediaState: { audioEnabled: false, videoEnabled: false },
    });
    expect(screen.getByTestId("camera-off-placeholder")).toBeInTheDocument();
    expect(screen.queryByTestId("local-video")).not.toBeInTheDocument();
    expect(screen.getByTestId("muted-indicator")).toHaveAccessibleName("Grace is muted");
  });

  it("falls back to Guest when the display name is blank", () => {
    setup({ selfName: "   " });
    expect(screen.getAllByText("Guest").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByTestId("tile-local")).toHaveAccessibleName("Guest's tile");
  });
});
