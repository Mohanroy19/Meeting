import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AcquiredMedia } from "../src/call/media";
import { Lobby, type LobbyProps } from "../src/components/Lobby";
import {
  DISPLAY_NAME_STORAGE_KEY,
  EMPTY_DISPLAY_NAME_MESSAGE,
  LONG_DISPLAY_NAME_MESSAGE,
  saveDisplayName,
} from "../src/lib/displayName";
import { roomShareUrl } from "../src/lib/roomLink";
import { FakeMediaStream, FakeMediaStreamTrack } from "./fakes/webrtc";

const ROOM_ID = "AbCdEfGhIjKlMnOpQrStUv";

function avStream() {
  const audio = new FakeMediaStreamTrack("audio");
  const video = new FakeMediaStreamTrack("video");
  const fake = new FakeMediaStream([audio, video]);
  return { stream: fake as unknown as MediaStream, audio, video, fake };
}

function audioOnlyStream() {
  const audio = new FakeMediaStreamTrack("audio");
  const fake = new FakeMediaStream([audio]);
  return { stream: fake as unknown as MediaStream, audio, fake };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const AUDIO_ONLY_NOTICE =
  "No camera was found on this device. You can still join with audio only.";
const RECEIVE_ONLY_NOTICE =
  "Camera and microphone access were blocked or denied. You can still join in receive-only mode, but the other participant won't see or hear you.";

interface RenderOptions extends Partial<Omit<LobbyProps, "roomId" | "onJoin">> {
  onJoin?: LobbyProps["onJoin"];
}

function renderLobby(options: RenderOptions = {}) {
  const onJoin = options.onJoin ?? vi.fn();
  const acquireMedia =
    options.acquireMedia ??
    vi.fn<() => Promise<AcquiredMedia>>().mockResolvedValue({
      stream: avStream().stream,
      mode: "audio-video",
      notice: null,
    });
  const props: LobbyProps = {
    roomId: ROOM_ID,
    onJoin,
    acquireMedia,
    ...options,
  };
  const tree = (overrides: Partial<LobbyProps> = {}) => (
    <MemoryRouter initialEntries={[`/room/${ROOM_ID}`]}>
      <Routes>
        <Route path="/" element={<div data-testid="landing-route">Landing page</div>} />
        <Route path={`/room/${ROOM_ID}`} element={<Lobby {...props} {...overrides} />} />
      </Routes>
    </MemoryRouter>
  );
  const utils = render(tree());
  const rerenderLobby = (overrides: Partial<LobbyProps> = {}) => {
    utils.rerender(tree(overrides));
  };
  return { ...utils, rerenderLobby, props, onJoin, acquireMedia };
}

afterEach(() => {
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

describe("Lobby: preview and acquisition", () => {
  it("requests media on mount and shows a live, muted local preview when the camera is granted", async () => {
    const { stream } = avStream();
    const acquireMedia = vi.fn<() => Promise<AcquiredMedia>>().mockResolvedValue({
      stream,
      mode: "audio-video",
      notice: null,
    });
    renderLobby({ acquireMedia });

    expect(screen.getByRole("heading", { level: 1, name: "Ready to join?" })).toBeInTheDocument();
    expect(screen.getByText(ROOM_ID)).toBeInTheDocument();
    expect(screen.getByLabelText("Display name")).toBeInTheDocument();

    const video = (await screen.findByTestId("lobby-preview-video")) as HTMLVideoElement;
    expect(video.srcObject).toBe(stream);
    expect(video.muted).toBe(true);
    expect(video.autoplay).toBe(true);
    expect(video.playsInline).toBe(true);
    expect(screen.queryByTestId("lobby-preview-placeholder")).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(acquireMedia).toHaveBeenCalledTimes(1);

    const invite = screen.getByLabelText("Invite link") as HTMLInputElement;
    expect(invite.value).toBe(roomShareUrl(ROOM_ID));
    expect(invite).toHaveAttribute("readonly");
    expect(screen.getByRole("button", { name: "Copy link" })).toBeEnabled();
  });

  it("disables Join with a pending state while media acquisition is still pending", async () => {
    const pending = deferred<AcquiredMedia>();
    const media = avStream();
    renderLobby({ acquireMedia: vi.fn(() => pending.promise) });

    expect(screen.getByRole("button", { name: "Join meeting" })).toBeDisabled();
    expect(screen.getByTestId("lobby-preview")).toContainElement(
      screen.getByText("Requesting camera and microphone…"),
    );

    await act(async () => {
      pending.resolve({ stream: media.stream, mode: "audio-video", notice: null });
    });

    expect(await screen.findByTestId("lobby-preview-video")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Join meeting" })).toBeEnabled();
  });

  it("shows a camera-off placeholder and audio-only notice when only the microphone was acquired", async () => {
    const media = audioOnlyStream();
    renderLobby({
      acquireMedia: vi.fn().mockResolvedValue({
        stream: media.stream,
        mode: "audio-only",
        notice: AUDIO_ONLY_NOTICE,
      } satisfies AcquiredMedia),
    });

    const placeholder = await screen.findByTestId("lobby-preview-placeholder");
    expect(within(placeholder).getByText("Camera off")).toBeInTheDocument();
    expect(screen.queryByTestId("lobby-preview-video")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(AUDIO_ONLY_NOTICE);
    expect(screen.queryByText("Joining without camera and microphone")).not.toBeInTheDocument();

    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Display name"), "Ada");
    await user.click(screen.getByRole("button", { name: "Join meeting" }));
    expect(screen.getByTestId("lobby-preview-placeholder")).toBeInTheDocument();
  });

  it("shows a placeholder, receive-only hint, and combined notice when no devices were acquired", async () => {
    const user = userEvent.setup();
    const onJoin = vi.fn();
    renderLobby({
      onJoin,
      acquireMedia: vi.fn().mockResolvedValue({
        stream: null,
        mode: "receive-only",
        notice: RECEIVE_ONLY_NOTICE,
      } satisfies AcquiredMedia),
    });

    const placeholder = await screen.findByTestId("lobby-preview-placeholder");
    expect(within(placeholder).getByText("Camera off")).toBeInTheDocument();
    expect(within(placeholder).getByText("Joining without camera and microphone")).toBeInTheDocument();
    expect(screen.queryByTestId("lobby-preview-video")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(RECEIVE_ONLY_NOTICE);

    await user.type(screen.getByLabelText("Display name"), "Ada");
    await user.click(screen.getByRole("button", { name: "Join meeting" }));
    expect(onJoin).toHaveBeenCalledWith("Ada", null);
  });

  it("treats an unexpected acquisition rejection as receive-only instead of crashing", async () => {
    renderLobby({
      acquireMedia: vi.fn().mockRejectedValue(new Error("boom")),
    });

    await screen.findByTestId("lobby-preview-placeholder");
    expect(screen.getByRole("status")).toHaveTextContent(/couldn.t be accessed/i);
    expect(screen.getByText("Joining without camera and microphone")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Join meeting" })).toBeEnabled();
  });

  it("stops late-resolving media if the visitor left while the permission prompt was open", async () => {
    const pending = deferred<AcquiredMedia>();
    const media = avStream();
    const { unmount } = renderLobby({ acquireMedia: vi.fn(() => pending.promise) });

    unmount();
    await act(async () => {
      pending.resolve({ stream: media.stream, mode: "audio-video", notice: null });
      await Promise.resolve();
    });

    expect(media.audio.stop).toHaveBeenCalledTimes(1);
    expect(media.video.stop).toHaveBeenCalledTimes(1);
  });
});

describe("Lobby: display name validation and saved name", () => {
  it("prefills the display name saved in this tab's sessionStorage", async () => {
    saveDisplayName("Grace Hopper");
    renderLobby();
    await screen.findByTestId("lobby-preview-video");
    expect(screen.getByLabelText("Display name")).toHaveValue("Grace Hopper");
  });

  it("rejects a blank or whitespace-only name with an accessible error and does not join", async () => {
    const user = userEvent.setup();
    const { onJoin } = renderLobby();
    await screen.findByTestId("lobby-preview-video");
    const input = screen.getByLabelText("Display name");

    await user.type(input, "   ");
    await user.click(screen.getByRole("button", { name: "Join meeting" }));

    expect(screen.getByRole("alert")).toHaveTextContent(EMPTY_DISPLAY_NAME_MESSAGE);
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveFocus();
    expect(onJoin).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem(DISPLAY_NAME_STORAGE_KEY)).toBeNull();

    // Typing clears the error.
    await user.type(input, "Ada");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(input).not.toHaveAttribute("aria-invalid");
  });

  it("rejects a name longer than 40 characters and accepts exactly 40", async () => {
    const user = userEvent.setup();
    const { onJoin } = renderLobby();
    await screen.findByTestId("lobby-preview-video");
    const input = screen.getByLabelText("Display name");
    const tooLong = "a".repeat(41);

    await user.type(input, tooLong);
    await user.click(screen.getByRole("button", { name: "Join meeting" }));

    expect(screen.getByRole("alert")).toHaveTextContent(LONG_DISPLAY_NAME_MESSAGE);
    expect(onJoin).not.toHaveBeenCalled();
    expect(input).toHaveValue(tooLong);

    const exactlyForty = "b".repeat(40);
    await user.clear(input);
    await user.type(input, exactlyForty);
    await user.click(screen.getByRole("button", { name: "Join meeting" }));

    expect(onJoin).toHaveBeenCalledTimes(1);
    expect(onJoin).toHaveBeenCalledWith(exactlyForty, expect.any(Object));
    expect(window.sessionStorage.getItem(DISPLAY_NAME_STORAGE_KEY)).toBe(exactlyForty);
  });

  it("shows an external error (e.g. server invalid-name) and asks the parent to clear it on edit", async () => {
    const user = userEvent.setup();
    const onClearError = vi.fn();
    renderLobby({ error: "Display name must be between 1 and 40 characters", onClearError });
    await screen.findByTestId("lobby-preview-video");

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Display name must be between 1 and 40 characters",
    );

    await user.type(screen.getByLabelText("Display name"), "A");
    expect(onClearError).toHaveBeenCalled();
  });
});

describe("Lobby: joining, leaving, and media ownership", () => {
  it("submits the trimmed name with the acquired stream, saves the name, and hands the stream to the session", async () => {
    const user = userEvent.setup();
    const media = avStream();
    const onJoin = vi.fn();
    const { unmount } = renderLobby({
      onJoin,
      acquireMedia: vi.fn().mockResolvedValue({
        stream: media.stream,
        mode: "audio-video",
        notice: null,
      } satisfies AcquiredMedia),
    });
    await screen.findByTestId("lobby-preview-video");

    const input = screen.getByLabelText("Display name");
    await user.type(input, "  Ada Lovelace  ");
    await user.click(screen.getByRole("button", { name: "Join meeting" }));

    expect(onJoin).toHaveBeenCalledTimes(1);
    expect(onJoin).toHaveBeenCalledWith("Ada Lovelace", media.stream);
    expect(window.sessionStorage.getItem(DISPLAY_NAME_STORAGE_KEY)).toBe("Ada Lovelace");

    // Ownership moved to the call session: lobby unmount must not stop tracks.
    unmount();
    expect(media.audio.stop).not.toHaveBeenCalled();
    expect(media.video.stop).not.toHaveBeenCalled();
  });

  it("supports submitting with Enter and shows a pending Joining state when joining", async () => {
    const user = userEvent.setup();
    const onJoin = vi.fn();
    const { rerenderLobby } = renderLobby({ onJoin });
    await screen.findByTestId("lobby-preview-video");

    await user.type(screen.getByLabelText("Display name"), "Ada{enter}");
    expect(onJoin).toHaveBeenCalledTimes(1);

    rerenderLobby({ joining: true });
    const pending = screen.getByRole("button", { name: "Joining…" });
    expect(pending).toBeDisabled();
    expect(pending).toHaveAttribute("aria-busy", "true");
    await user.click(pending);
    expect(onJoin).toHaveBeenCalledTimes(1);
  });

  it("keeps the stream and shows an error banner when starting the session throws", async () => {
    const user = userEvent.setup();
    const media = avStream();
    const onJoin = vi.fn(() => {
      throw new Error("Signaling is unavailable");
    });
    const { unmount } = renderLobby({
      onJoin,
      acquireMedia: vi.fn().mockResolvedValue({
        stream: media.stream,
        mode: "audio-video",
        notice: null,
      } satisfies AcquiredMedia),
    });
    await screen.findByTestId("lobby-preview-video");

    await user.type(screen.getByLabelText("Display name"), "Ada");
    await user.click(screen.getByRole("button", { name: "Join meeting" }));

    expect(screen.getByRole("alert")).toHaveTextContent("Signaling is unavailable");
    expect(screen.getByRole("button", { name: "Join meeting" })).toBeEnabled();
    expect(media.audio.stop).not.toHaveBeenCalled();

    unmount();
    expect(media.audio.stop).toHaveBeenCalledTimes(1);
    expect(media.video.stop).toHaveBeenCalledTimes(1);
  });

  it("leaving from the lobby returns home without joining and stops local media", async () => {
    const user = userEvent.setup();
    const media = avStream();
    const onJoin = vi.fn();
    renderLobby({
      onJoin,
      acquireMedia: vi.fn().mockResolvedValue({
        stream: media.stream,
        mode: "audio-video",
        notice: null,
      } satisfies AcquiredMedia),
    });
    await screen.findByTestId("lobby-preview-video");

    expect(screen.getByRole("link", { name: "Leave" })).toHaveAttribute("href", "/");
    await user.click(screen.getByRole("link", { name: "Leave" }));

    expect(await screen.findByTestId("landing-route")).toBeInTheDocument();
    expect(onJoin).not.toHaveBeenCalled();
    expect(media.audio.stop).toHaveBeenCalledTimes(1);
    expect(media.video.stop).toHaveBeenCalledTimes(1);
    expect(media.audio.readyState).toBe("ended");
    expect(media.video.readyState).toBe("ended");
  });

  it("stops local media when the lobby unmounts", async () => {
    const media = avStream();
    const { unmount } = renderLobby({
      acquireMedia: vi.fn().mockResolvedValue({
        stream: media.stream,
        mode: "audio-video",
        notice: null,
      } satisfies AcquiredMedia),
    });
    await screen.findByTestId("lobby-preview-video");

    unmount();
    await waitFor(() => expect(media.audio.stop).toHaveBeenCalledTimes(1));
    expect(media.video.stop).toHaveBeenCalledTimes(1);
  });
});
