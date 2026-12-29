import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MediaState } from "../src/call/protocol";
import { VideoTile } from "../src/components/VideoTile";
import { FakeMediaStream, FakeMediaStreamTrack } from "./fakes/webrtc";

function streamOf(...kinds: Array<"audio" | "video">): MediaStream {
  return new FakeMediaStream(
    kinds.map((kind) => new FakeMediaStreamTrack(kind)),
  ) as unknown as MediaStream;
}

const ON: MediaState = { audioEnabled: true, videoEnabled: true };
const OFF: MediaState = { audioEnabled: false, videoEnabled: false };

afterEach(() => {
  vi.restoreAllMocks();
});

describe("VideoTile", () => {
  it("renders the remote video with the remote stream and signaled name", () => {
    const stream = streamOf("audio", "video");
    render(<VideoTile stream={stream} name="Grace" mediaState={ON} participant="remote" />);

    const tile = screen.getByTestId("tile-remote");
    expect(within(tile).getByText("Grace")).toBeInTheDocument();
    expect(tile).toHaveAccessibleName("Grace's tile");

    const video = screen.getByTestId("remote-video") as HTMLVideoElement;
    expect(video.srcObject).toBe(stream);
    expect(video.muted).toBe(false);
    expect(video.autoplay).toBe(true);
    expect(video.playsInline).toBe(true);
    expect(within(tile).queryByText("You")).not.toBeInTheDocument();
    expect(within(tile).queryByTestId("camera-off-placeholder")).not.toBeInTheDocument();
    expect(within(tile).queryByTestId("muted-indicator")).not.toBeInTheDocument();
  });

  it("renders a muted, mirrored local preview tagged You", () => {
    const stream = streamOf("audio", "video");
    render(
      <VideoTile stream={stream} name="Ada" mediaState={ON} isLocal participant="local" />,
    );

    const tile = screen.getByTestId("tile-local");
    expect(tile).toHaveAccessibleName("Ada's tile");
    expect(within(tile).getByText("Ada")).toBeInTheDocument();
    expect(within(tile).getByText("You")).toBeInTheDocument();

    const video = screen.getByTestId("local-video") as HTMLVideoElement;
    expect(video.srcObject).toBe(stream);
    expect(video.muted).toBe(true);
    expect(video.autoplay).toBe(true);
    expect(video.playsInline).toBe(true);
    expect(video).toHaveClass("video-tile__video--mirror");
    expect(video).toHaveAccessibleName("Your camera preview");
  });

  it("shows a camera-off placeholder with the initial instead of a video when the signaled camera is off", () => {
    const stream = streamOf("audio", "video");
    render(
      <VideoTile
        stream={stream}
        name="grace"
        mediaState={{ audioEnabled: true, videoEnabled: false }}
        participant="remote"
      />,
    );

    expect(screen.queryByTestId("remote-video")).not.toBeInTheDocument();
    const placeholder = screen.getByTestId("camera-off-placeholder");
    expect(placeholder).toHaveAccessibleName("grace's camera is off");
    expect(within(placeholder).getByText("G")).toBeInTheDocument();
    expect(within(placeholder).getByText("Camera off")).toBeInTheDocument();
    expect(screen.queryByTestId("muted-indicator")).not.toBeInTheDocument();
  });

  it("shows the placeholder when the camera is signaled on but no stream exists yet", () => {
    render(<VideoTile stream={null} name="Grace" mediaState={ON} participant="remote" />);
    expect(screen.queryByTestId("remote-video")).not.toBeInTheDocument();
    expect(screen.getByTestId("camera-off-placeholder")).toBeInTheDocument();
  });

  it("renders a muted indicator driven by the signaled media state", () => {
    const stream = streamOf("audio", "video");
    const { rerender } = render(
      <VideoTile
        stream={stream}
        name="Grace"
        mediaState={{ audioEnabled: false, videoEnabled: true }}
        participant="remote"
      />,
    );

    const indicator = screen.getByTestId("muted-indicator");
    expect(indicator).toHaveAccessibleName("Grace is muted");
    expect(screen.getByTestId("remote-video")).toBeInTheDocument();

    rerender(<VideoTile stream={stream} name="Grace" mediaState={ON} participant="remote" />);
    expect(screen.queryByTestId("muted-indicator")).not.toBeInTheDocument();
  });

  it("shows placeholder and both indicators for a receive-only participant", () => {
    render(
      <VideoTile stream={null} name="Linus" mediaState={OFF} participant="remote" />,
    );
    expect(screen.getByTestId("camera-off-placeholder")).toBeInTheDocument();
    expect(screen.getByTestId("muted-indicator")).toHaveAccessibleName("Linus is muted");
  });

  it("offers 'Tap to enable audio' when remote play() rejects, and retries from the click", async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, "play");
    play.mockRejectedValueOnce(new Error("NotAllowedError"));
    const user = userEvent.setup();
    const stream = streamOf("audio", "video");
    render(<VideoTile stream={stream} name="Grace" mediaState={ON} participant="remote" />);

    const tap = await screen.findByRole("button", { name: "Tap to enable audio" });
    expect(play).toHaveBeenCalledTimes(1);

    play.mockResolvedValueOnce(undefined);
    await user.click(tap);

    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Tap to enable audio" })).not.toBeInTheDocument(),
    );
    expect(play).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("remote-video")).toBeInTheDocument();
  });

  it("keeps the tap affordance if the retry also rejects", async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, "play");
    play.mockRejectedValue(new Error("NotAllowedError"));
    const user = userEvent.setup();
    render(
      <VideoTile stream={streamOf("audio", "video")} name="Grace" mediaState={ON} participant="remote" />,
    );

    const tap = await screen.findByRole("button", { name: "Tap to enable audio" });
    await user.click(tap);

    expect(await screen.findByRole("button", { name: "Tap to enable audio" })).toBeInTheDocument();
  });

  it("never shows the audio gesture affordance for the muted local preview", async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, "play");
    play.mockRejectedValueOnce(new Error("NotAllowedError"));
    render(
      <VideoTile
        stream={streamOf("audio", "video")}
        name="Ada"
        mediaState={ON}
        isLocal
        participant="local"
      />,
    );

    await waitFor(() => expect(play).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: "Tap to enable audio" })).not.toBeInTheDocument();
  });

  it("swaps between video and placeholder as the camera is toggled and reattaches the stream", () => {
    const stream = streamOf("audio", "video");
    const { rerender } = render(
      <VideoTile stream={stream} name="Grace" mediaState={ON} participant="remote" />,
    );
    expect(screen.getByTestId("remote-video")).toBeInTheDocument();

    rerender(
      <VideoTile
        stream={stream}
        name="Grace"
        mediaState={{ audioEnabled: true, videoEnabled: false }}
        participant="remote"
      />,
    );
    expect(screen.queryByTestId("remote-video")).not.toBeInTheDocument();
    expect(screen.getByTestId("camera-off-placeholder")).toBeInTheDocument();

    rerender(<VideoTile stream={stream} name="Grace" mediaState={ON} participant="remote" />);
    const video = screen.getByTestId("remote-video") as HTMLVideoElement;
    expect(video.srcObject).toBe(stream);
  });

  it("falls back to Guest/You labels when the name is blank", () => {
    const { rerender } = render(
      <VideoTile stream={null} name="   " mediaState={OFF} participant="remote" />,
    );
    expect(screen.getByText("Guest")).toBeInTheDocument();

    rerender(<VideoTile stream={null} name="" mediaState={OFF} isLocal participant="local" />);
    expect(screen.getAllByText("You").length).toBeGreaterThan(0);
  });

  it("uses the peer id for stable test ids in a group call", () => {
    const stream = streamOf("audio", "video");
    render(
      <VideoTile
        stream={stream}
        name="Grace"
        mediaState={ON}
        peerId="p2"
        participant="remote"
      />,
    );
    expect(screen.getByTestId("tile-p2")).toHaveAccessibleName("Grace's tile");
    expect(screen.getByTestId("video-p2")).toBeInTheDocument();
  });

  it("shows a role badge only for hosts and co-hosts", () => {
    const { rerender } = render(
      <VideoTile stream={null} name="Ada" mediaState={OFF} role="host" participant="remote" />,
    );
    expect(screen.getByText("Host")).toBeInTheDocument();

    rerender(
      <VideoTile stream={null} name="Ada" mediaState={OFF} role="co-host" participant="remote" />,
    );
    expect(screen.getByText("Co-host")).toBeInTheDocument();

    rerender(
      <VideoTile stream={null} name="Ada" mediaState={OFF} role="participant" participant="remote" />,
    );
    expect(screen.queryByText("Host")).not.toBeInTheDocument();
    expect(screen.queryByText("Co-host")).not.toBeInTheDocument();
  });

  it("shows a per-peer status note such as Reconnecting…", () => {
    const { rerender } = render(
      <VideoTile
        stream={streamOf("audio", "video")}
        name="Grace"
        mediaState={ON}
        statusNote="Reconnecting…"
        participant="remote"
      />,
    );
    expect(screen.getByTestId("tile-status")).toHaveTextContent("Reconnecting…");

    rerender(
      <VideoTile
        stream={streamOf("audio", "video")}
        name="Grace"
        mediaState={ON}
        statusNote={null}
        participant="remote"
      />,
    );
    expect(screen.queryByTestId("tile-status")).not.toBeInTheDocument();
  });
});
