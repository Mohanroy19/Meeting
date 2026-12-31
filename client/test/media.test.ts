import { afterEach, describe, expect, it, vi } from "vitest";
import {
  INSECURE_CONTEXT_NOTICE,
  acquireLocalMedia,
  acquireTrack,
  deriveMediaState,
  getTrack,
  hasLiveTrack,
  setTrackEnabled,
  stopAllTracks,
  type MediaKind,
} from "../src/call/media";

interface FakeTrack {
  kind: MediaKind;
  enabled: boolean;
  readyState: MediaStreamTrackState;
  stop: ReturnType<typeof vi.fn>;
}

function fakeTrack(kind: MediaKind, options: { enabled?: boolean; readyState?: MediaStreamTrackState } = {}): FakeTrack {
  const track: FakeTrack = {
    kind,
    enabled: options.enabled ?? true,
    readyState: options.readyState ?? "live",
    stop: vi.fn(() => {
      track.readyState = "ended";
    }),
  };
  return track;
}

function fakeStream(tracks: FakeTrack[]): MediaStream {
  return {
    getTracks: () => tracks,
    getAudioTracks: () => tracks.filter((track) => track.kind === "audio"),
    getVideoTracks: () => tracks.filter((track) => track.kind === "video"),
  } as unknown as MediaStream;
}

function mediaError(name: string): Error {
  const error = new Error(`fake ${name}`);
  error.name = name;
  return error;
}

type GetUserMediaMock = ReturnType<typeof vi.fn<(constraints?: MediaStreamConstraints) => Promise<MediaStream>>>;

function stubMediaEnvironment(options: { secure?: boolean; getUserMedia?: GetUserMediaMock; omitDevices?: boolean }) {
  Object.defineProperty(window, "isSecureContext", {
    configurable: true,
    value: options.secure ?? true,
  });
  const mediaDevices =
    options.omitDevices === true
      ? undefined
      : options.getUserMedia
        ? { getUserMedia: options.getUserMedia }
        : undefined;
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: mediaDevices });
}

afterEach(() => {
  Reflect.deleteProperty(window, "isSecureContext");
  Reflect.deleteProperty(navigator, "mediaDevices");
});

describe("acquireTrack", () => {
  it("acquires only the requested device kind", async () => {
    const video = fakeTrack("video");
    const getUserMedia: GetUserMediaMock = vi.fn(async () => fakeStream([video]));
    stubMediaEnvironment({ getUserMedia });

    const result = await acquireTrack("video");

    expect(getUserMedia).toHaveBeenCalledWith({ video: true });
    expect(result).toEqual({ track: video, notice: null });
  });

  it("reports a busy camera instead of throwing", async () => {
    const getUserMedia: GetUserMediaMock = vi.fn(async () => {
      throw mediaError("NotReadableError");
    });
    stubMediaEnvironment({ getUserMedia });

    const result = await acquireTrack("video");

    expect(result.track).toBeNull();
    expect(result.notice).toContain("in use by another app");
  });
});

describe("acquireLocalMedia", () => {
  it("acquires camera and microphone together and reports no notice", async () => {
    const stream = fakeStream([fakeTrack("audio"), fakeTrack("video")]);
    const seenThis: unknown[] = [];
    const getUserMedia: GetUserMediaMock = vi.fn(function (this: unknown) {
      seenThis.push(this);
      return Promise.resolve(stream);
    });
    stubMediaEnvironment({ getUserMedia });

    const result = await acquireLocalMedia();

    expect(result).toEqual({ stream, mode: "audio-video", notice: null });
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true, video: true });
    // The method must be invoked on the mediaDevices object (browsers require `this`).
    expect(seenThis).toEqual([navigator.mediaDevices]);
  });

  it("falls back to microphone only when the combined request fails, with a camera notice", async () => {
    const audioStream = fakeStream([fakeTrack("audio")]);
    const getUserMedia: GetUserMediaMock = vi
      .fn()
      .mockRejectedValueOnce(mediaError("NotAllowedError"))
      .mockResolvedValueOnce(audioStream);
    stubMediaEnvironment({ getUserMedia });

    const result = await acquireLocalMedia();

    expect(result.stream).toBe(audioStream);
    expect(result.mode).toBe("audio-only");
    expect(result.notice).toContain("Camera access was blocked or denied.");
    expect(result.notice).toMatch(/audio only/i);
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(getUserMedia).toHaveBeenNthCalledWith(1, { audio: true, video: true });
    expect(getUserMedia).toHaveBeenNthCalledWith(2, { audio: true });
  });

  it.each([
    ["NotAllowedError", "Camera access was blocked or denied."],
    ["NotFoundError", "No camera was found on this device."],
    ["NotReadableError", "The camera couldn't be started"],
    ["SecurityError", "Camera access was blocked by the browser."],
    ["SomeUnknownError", "The camera couldn't be accessed."],
  ])("maps a %s camera failure to a helpful audio-only notice", async (name, expected) => {
    const audioStream = fakeStream([fakeTrack("audio")]);
    const getUserMedia: GetUserMediaMock = vi
      .fn()
      .mockRejectedValueOnce(mediaError(name))
      .mockResolvedValueOnce(audioStream);
    stubMediaEnvironment({ getUserMedia });

    const result = await acquireLocalMedia();

    expect(result.mode).toBe("audio-only");
    expect(result.notice).toContain(expected);
    expect(result.notice).toMatch(/audio only/i);
  });

  it("joins in receive-only mode with a combined notice when both devices are unavailable", async () => {
    const getUserMedia: GetUserMediaMock = vi
      .fn()
      .mockRejectedValueOnce(mediaError("NotFoundError"))
      .mockRejectedValueOnce(mediaError("NotFoundError"));
    stubMediaEnvironment({ getUserMedia });

    const result = await acquireLocalMedia();

    expect(result.stream).toBeNull();
    expect(result.mode).toBe("receive-only");
    expect(result.notice).toContain("No camera or microphone was found on this device.");
    expect(result.notice).toMatch(/receive-only mode/i);
    expect(result.notice).toMatch(/won't see or hear you/i);
    expect(getUserMedia).toHaveBeenCalledTimes(2);
  });

  it("combines distinct camera and microphone failure reasons", async () => {
    const getUserMedia: GetUserMediaMock = vi
      .fn()
      .mockRejectedValueOnce(mediaError("NotAllowedError"))
      .mockRejectedValueOnce(mediaError("NotReadableError"));
    stubMediaEnvironment({ getUserMedia });

    const result = await acquireLocalMedia();

    expect(result.mode).toBe("receive-only");
    expect(result.stream).toBeNull();
    expect(result.notice).toContain("Camera access was blocked or denied.");
    expect(result.notice).toContain("The microphone couldn't be started");
    expect(result.notice).toMatch(/receive-only mode/i);
  });

  it("combines matching permission denials into one sentence", async () => {
    const getUserMedia: GetUserMediaMock = vi
      .fn()
      .mockRejectedValueOnce(mediaError("NotAllowedError"))
      .mockRejectedValueOnce(mediaError("NotAllowedError"));
    stubMediaEnvironment({ getUserMedia });

    const result = await acquireLocalMedia();

    expect(result.notice).toContain("Camera and microphone access were blocked or denied.");
    expect(result.notice).toMatch(/receive-only mode/i);
  });

  it("handles non-object rejections without throwing", async () => {
    const getUserMedia: GetUserMediaMock = vi
      .fn()
      .mockRejectedValueOnce("nope")
      .mockResolvedValueOnce(fakeStream([fakeTrack("audio")]));
    stubMediaEnvironment({ getUserMedia });

    const result = await acquireLocalMedia();

    expect(result.mode).toBe("audio-only");
    expect(result.notice).toContain("The camera couldn't be accessed.");
  });

  it("skips capture entirely in an insecure context", async () => {
    const getUserMedia: GetUserMediaMock = vi.fn();
    stubMediaEnvironment({ secure: false, getUserMedia });

    const result = await acquireLocalMedia();

    expect(result).toEqual({
      stream: null,
      mode: "receive-only",
      notice: INSECURE_CONTEXT_NOTICE,
    });
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it("skips capture when the media API is missing", async () => {
    stubMediaEnvironment({ secure: true, omitDevices: true });
    await expect(acquireLocalMedia()).resolves.toEqual({
      stream: null,
      mode: "receive-only",
      notice: INSECURE_CONTEXT_NOTICE,
    });

    stubMediaEnvironment({ secure: true });
    await expect(acquireLocalMedia()).resolves.toEqual({
      stream: null,
      mode: "receive-only",
      notice: INSECURE_CONTEXT_NOTICE,
    });
  });
});

describe("track helpers", () => {
  it("finds the first track of each kind", () => {
    const audio = fakeTrack("audio");
    const video = fakeTrack("video");
    const stream = fakeStream([audio, video]);
    expect(getTrack(stream, "audio")).toBe(audio);
    expect(getTrack(stream, "video")).toBe(video);
    expect(getTrack(stream, "video")).toBe(video);
    expect(getTrack(null, "audio")).toBeNull();
    expect(getTrack(fakeStream([video]), "audio")).toBeNull();
  });

  it("toggles a track's enabled flag and reports whether it could", () => {
    const audio = fakeTrack("audio");
    const stream = fakeStream([audio]);

    expect(setTrackEnabled(stream, "audio", false)).toBe(true);
    expect(audio.enabled).toBe(false);
    expect(setTrackEnabled(stream, "video", false)).toBe(false);
    expect(setTrackEnabled(null, "audio", true)).toBe(false);
    expect(setTrackEnabled(stream, "audio", true)).toBe(true);
    expect(audio.enabled).toBe(true);
  });

  it("derives media state from live, enabled tracks", () => {
    const audio = fakeTrack("audio");
    const video = fakeTrack("video");

    expect(deriveMediaState(fakeStream([audio, video]))).toEqual({
      audioEnabled: true,
      videoEnabled: true,
    });
    expect(deriveMediaState(null)).toEqual({ audioEnabled: false, videoEnabled: false });
    expect(deriveMediaState(fakeStream([audio]))).toEqual({
      audioEnabled: true,
      videoEnabled: false,
    });

    video.enabled = false;
    expect(deriveMediaState(fakeStream([audio, video]))).toEqual({
      audioEnabled: true,
      videoEnabled: false,
    });

    video.enabled = true;
    video.readyState = "ended";
    expect(deriveMediaState(fakeStream([audio, video]))).toEqual({
      audioEnabled: true,
      videoEnabled: false,
    });
  });

  it("reports whether a live track exists", () => {
    const ended = fakeTrack("video", { readyState: "ended" });
    const live = fakeTrack("audio");
    const stream = fakeStream([live, ended]);
    expect(hasLiveTrack(stream, "audio")).toBe(true);
    expect(hasLiveTrack(stream, "video")).toBe(false);
    expect(hasLiveTrack(null, "audio")).toBe(false);
  });

  it("stops every track and tolerates null or throwing stop()", () => {
    const audio = fakeTrack("audio");
    const video = fakeTrack("video");
    stopAllTracks(fakeStream([audio, video]));

    expect(audio.stop).toHaveBeenCalledTimes(1);
    expect(video.stop).toHaveBeenCalledTimes(1);
    expect(audio.readyState).toBe("ended");
    expect(video.readyState).toBe("ended");

    expect(() => stopAllTracks(null)).not.toThrow();

    const broken = fakeTrack("audio");
    broken.stop.mockImplementation(() => {
      throw new Error("already stopped");
    });
    expect(() => stopAllTracks(fakeStream([broken]))).not.toThrow();
    expect(broken.stop).toHaveBeenCalledTimes(1);
  });
});
