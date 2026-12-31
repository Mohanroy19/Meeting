import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ControlBar, type ControlBarProps } from "../src/components/ControlBar";

function setup(overrides: Partial<ControlBarProps> = {}) {
  const props: ControlBarProps = {
    mediaState: { audioEnabled: true, videoEnabled: true },
    hasAudio: true,
    hasVideo: true,
    onToggleAudio: vi.fn(),
    onToggleVideo: vi.fn(),
    onLeave: vi.fn(),
    ...overrides,
  };
  const result = render(<ControlBar {...props} />);
  return { ...result, props };
}

describe("ControlBar", () => {
  it("renders an accessible control group with unpressed Mute and camera-off actions", () => {
    setup();

    expect(screen.getByRole("group", { name: "Call controls" })).toBeInTheDocument();
    const mute = screen.getByRole("button", { name: "Mute microphone" });
    expect(mute).toHaveAttribute("aria-pressed", "false");
    expect(mute).toBeEnabled();
    expect(mute).toHaveTextContent("Mute");

    const camera = screen.getByRole("button", { name: "Turn off camera" });
    expect(camera).toHaveAttribute("aria-pressed", "false");
    expect(camera).toBeEnabled();
    expect(camera).toHaveTextContent("Stop video");

    expect(screen.getByRole("button", { name: "Leave" })).toBeEnabled();
  });

  it("calls the toggle and leave handlers", async () => {
    const user = userEvent.setup();
    const { props } = setup();

    await user.click(screen.getByRole("button", { name: "Mute microphone" }));
    await user.click(screen.getByRole("button", { name: "Turn off camera" }));
    await user.click(screen.getByRole("button", { name: "Leave" }));

    expect(props.onToggleAudio).toHaveBeenCalledTimes(1);
    expect(props.onToggleVideo).toHaveBeenCalledTimes(1);
    expect(props.onLeave).toHaveBeenCalledTimes(1);
  });

  it("flips accessible names and aria-pressed when muted and camera off", () => {
    setup({ mediaState: { audioEnabled: false, videoEnabled: false } });

    const unmute = screen.getByRole("button", { name: "Unmute microphone" });
    expect(unmute).toHaveAttribute("aria-pressed", "true");
    expect(unmute).toHaveClass("control-btn--off");
    expect(screen.queryByRole("button", { name: "Mute microphone" })).not.toBeInTheDocument();
    expect(unmute).toHaveTextContent("Unmute");

    const camera = screen.getByRole("button", { name: "Turn on camera" });
    expect(camera).toHaveAttribute("aria-pressed", "true");
    expect(camera).toHaveClass("control-btn--off");
    expect(screen.queryByRole("button", { name: "Turn off camera" })).not.toBeInTheDocument();
    expect(camera).toHaveTextContent("Start video");
  });

  it("supports independent audio and video states", () => {
    setup({ mediaState: { audioEnabled: false, videoEnabled: true } });
    expect(screen.getByRole("button", { name: "Unmute microphone" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "Turn off camera" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  it("keeps toggles enabled for devices not yet acquired so clicking acquires them on demand", async () => {
    const user = userEvent.setup();
    const { props } = setup({
      mediaState: { audioEnabled: false, videoEnabled: false },
      hasAudio: false,
      hasVideo: false,
    });

    const audio = screen.getByRole("button", { name: "Unmute microphone" });
    const video = screen.getByRole("button", { name: "Turn on camera" });
    expect(audio).toBeEnabled();
    expect(audio).toHaveAttribute("aria-pressed", "true");
    expect(video).toBeEnabled();
    expect(video).toHaveAttribute("aria-pressed", "true");

    await user.click(audio);
    await user.click(video);
    expect(props.onToggleAudio).toHaveBeenCalledTimes(1);
    expect(props.onToggleVideo).toHaveBeenCalledTimes(1);

    // Leave always stays available.
    await user.click(screen.getByRole("button", { name: "Leave" }));
    expect(props.onLeave).toHaveBeenCalledTimes(1);
  });

  it("keeps the missing device's toggle enabled independently", () => {
    setup({
      mediaState: { audioEnabled: true, videoEnabled: false },
      hasAudio: true,
      hasVideo: false,
    });
    expect(screen.getByRole("button", { name: "Mute microphone" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Turn on camera" })).toBeEnabled();
  });

  it("locks and labels a force-muted microphone and camera until the lock clears", async () => {
    const user = userEvent.setup();
    const { props, rerender } = setup({
      mediaState: { audioEnabled: false, videoEnabled: false },
      audioLocked: true,
      videoLocked: true,
    });

    const audio = screen.getByRole("button", { name: "Unmute microphone" });
    const video = screen.getByRole("button", { name: "Turn on camera" });
    expect(audio).toBeDisabled();
    expect(video).toBeDisabled();
    expect(audio).toHaveClass("control-btn--locked");
    expect(video).toHaveClass("control-btn--locked");

    const locks = screen.getByTestId("control-locks");
    expect(locks).toHaveTextContent("Muted by host");
    expect(locks).toHaveTextContent("Camera turned off by host");

    await user.click(audio);
    await user.click(video);
    expect(props.onToggleAudio).not.toHaveBeenCalled();
    expect(props.onToggleVideo).not.toHaveBeenCalled();

    // Leave remains available while locked.
    await user.click(screen.getByRole("button", { name: "Leave" }));
    expect(props.onLeave).toHaveBeenCalledTimes(1);

    // Only the audio lock: camera stays clickable and only one label shows.
    rerender(
      <ControlBar
        {...props}
        mediaState={{ audioEnabled: false, videoEnabled: true }}
        audioLocked
        videoLocked={false}
      />,
    );
    expect(screen.getByRole("button", { name: "Unmute microphone" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Turn off camera" })).toBeEnabled();
    expect(screen.getByTestId("control-locks")).toHaveTextContent("Muted by host");
    expect(screen.getByTestId("control-locks")).not.toHaveTextContent("Camera turned off by host");
  });
});
