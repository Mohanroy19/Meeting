import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  API_ERROR_MESSAGES,
  API_RETRY_DELAYS_MS,
  ApiError,
  apiErrorMessage,
  createRoom,
  getIceServers,
  getRoom,
} from "../src/lib/api";

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

function nonJsonResponse(status: number): Response {
  return {
    ok: false,
    status,
    json: async () => {
      throw new SyntaxError("Unexpected token <");
    },
  } as unknown as Response;
}

const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function expectApiError(
  promise: Promise<unknown>,
  code: string,
  status: number | null,
): Promise<ApiError> {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ApiError);
  const apiError = caught as ApiError;
  expect(apiError.code).toBe(code);
  expect(apiError.status).toBe(status);
  expect(apiError.message.length).toBeGreaterThan(0);
  return apiError;
}

/** Advance fake timers past every API retry delay. Caller enables fake timers. */
async function advancePastRetries(): Promise<void> {
  await vi.advanceTimersByTimeAsync(API_RETRY_DELAYS_MS.reduce((sum, ms) => sum + ms, 0));
}

describe("createRoom", () => {
  it("POSTs /api/rooms and returns the room ID and host token", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(201, { roomId: "AbCdEfGhIjKlMnOpQrStUv", hostToken: "tok_123" }),
    );

    await expect(createRoom()).resolves.toEqual({
      roomId: "AbCdEfGhIjKlMnOpQrStUv",
      hostToken: "tok_123",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/rooms");
    expect(init?.method).toBe("POST");
    expect(init?.headers).toMatchObject({ Accept: "application/json" });
  });

  it("uses VITE_SERVER_URL when configured", async () => {
    vi.stubEnv("VITE_SERVER_URL", "https://signal.example.com/");
    fetchMock.mockResolvedValue(
      jsonResponse(201, { roomId: "AbCdEfGhIjKlMnOpQrStUv", hostToken: "tok_123" }),
    );

    await createRoom();
    expect(fetchMock.mock.calls[0][0]).toBe("https://signal.example.com/api/rooms");
  });

  it("maps 429 to rate-limited", async () => {
    fetchMock.mockResolvedValue(jsonResponse(429, { error: "rate-limited" }));
    const error = await expectApiError(createRoom(), "rate-limited", 429);
    expect(error.message).toBe(API_ERROR_MESSAGES["rate-limited"]);
  });

  it("maps 503 to capacity", async () => {
    fetchMock.mockResolvedValue(jsonResponse(503, { error: "capacity" }));
    const error = await expectApiError(createRoom(), "capacity", 503);
    expect(error.message).toBe(API_ERROR_MESSAGES.capacity);
  });

  it("maps network failures to network", async () => {
    vi.useFakeTimers();
    try {
      fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
      const assertion = expectApiError(createRoom(), "network", null);
      await advancePastRetries();
      const error = await assertion;
      expect(error.message).toBe(API_ERROR_MESSAGES.network);
    } finally {
      vi.useRealTimers();
    }
  });

  it("retries transient failures until the server responds", async () => {
    vi.useFakeTimers();
    try {
      fetchMock
        .mockRejectedValueOnce(new TypeError("Failed to fetch"))
        .mockResolvedValueOnce(jsonResponse(502, { error: "api-proxy-unreachable" }))
        .mockResolvedValueOnce(
          jsonResponse(201, { roomId: "AbCdEfGhIjKlMnOpQrStUv", hostToken: "tok_123" }),
        );
      const promise = createRoom();
      await advancePastRetries();
      await expect(promise).resolves.toEqual({
        roomId: "AbCdEfGhIjKlMnOpQrStUv",
        hostToken: "tok_123",
      });
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("maps unexpected statuses and malformed bodies to server", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(500, { error: "boom" }));
    await expectApiError(createRoom(), "server", 500);

    fetchMock.mockResolvedValueOnce(jsonResponse(201, { roomId: "", hostToken: "tok_123" }));
    await expectApiError(createRoom(), "server", 201);

    fetchMock.mockResolvedValueOnce(jsonResponse(201, { roomId: "AbCdEfGhIjKlMnOpQrStUv" }));
    await expectApiError(createRoom(), "server", 201);

    fetchMock.mockResolvedValueOnce(
      jsonResponse(201, { roomId: "AbCdEfGhIjKlMnOpQrStUv", hostToken: "" }),
    );
    await expectApiError(createRoom(), "server", 201);

    fetchMock.mockResolvedValueOnce(jsonResponse(201, { nope: true }));
    await expectApiError(createRoom(), "server", 201);
  });

  it("maps persistent 502 after retries to server", async () => {
    vi.useFakeTimers();
    try {
      fetchMock.mockResolvedValue(nonJsonResponse(502));
      const assertion = expectApiError(createRoom(), "server", 502);
      await advancePastRetries();
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("getRoom", () => {
  it("GETs /api/rooms/:roomId and returns the availability snapshot", async () => {
    const info = {
      roomId: "AbCdEfGhIjKlMnOpQrStUv",
      participantCount: 1,
      maxParticipants: null,
      full: false,
      locked: false,
      waitingRoomEnabled: false,
    };
    fetchMock.mockResolvedValue(jsonResponse(200, info));

    await expect(getRoom("AbCdEfGhIjKlMnOpQrStUv")).resolves.toEqual(info);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/rooms/AbCdEfGhIjKlMnOpQrStUv");
    expect(init?.method).toBeUndefined();
  });

  it("encodes the room ID in the URL", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        roomId: "a/b",
        participantCount: 2,
        maxParticipants: 4,
        full: false,
        locked: true,
        waitingRoomEnabled: true,
      }),
    );
    await expect(getRoom("a/b c?d")).resolves.toEqual({
      roomId: "a/b",
      participantCount: 2,
      maxParticipants: 4,
      full: false,
      locked: true,
      waitingRoomEnabled: true,
    });
    expect(fetchMock.mock.calls[0][0]).toBe("/api/rooms/a%2Fb%20c%3Fd");
  });

  it("maps 404 to room-not-found", async () => {
    fetchMock.mockResolvedValue(jsonResponse(404, { error: "room-not-found" }));
    const error = await expectApiError(getRoom("missing"), "room-not-found", 404);
    expect(error.message).toBe("Meeting not found");
  });

  it("maps 404 even when the body is not JSON", async () => {
    fetchMock.mockResolvedValue(nonJsonResponse(404));
    await expectApiError(getRoom("missing"), "room-not-found", 404);
  });

  it("maps server errors and network failures", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(500, { error: "boom" }));
    await expectApiError(getRoom("room"), "server", 500);

    fetchMock.mockResolvedValueOnce(jsonResponse(200, { roomId: "room", full: "no" }));
    await expectApiError(getRoom("room"), "server", 200);

    // Missing new metadata fields are rejected as malformed.
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, { roomId: "room", participantCount: 0, full: false }),
    );
    await expectApiError(getRoom("room"), "server", 200);

    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, {
        roomId: "room",
        participantCount: 0,
        maxParticipants: "many",
        full: false,
        locked: false,
        waitingRoomEnabled: false,
      }),
    );
    await expectApiError(getRoom("room"), "server", 200);

    vi.useFakeTimers();
    try {
      fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
      const assertion = expectApiError(getRoom("room"), "network", null);
      await advancePastRetries();
      const error = await assertion;
      expect(error.message).toBe(API_ERROR_MESSAGES.network);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("getIceServers", () => {
  it("GETs /api/ice-servers with caching disabled and returns the server list", async () => {
    const iceServers = [
      { urls: ["stun:stun.l.google.com:19302"] },
      {
        urls: ["turn:turn.example.com:3478", "turns:turn.example.com:5349"],
        username: "alice",
        credential: "s3cret",
      },
    ];
    fetchMock.mockResolvedValue(jsonResponse(200, { iceServers }));

    await expect(getIceServers()).resolves.toEqual(iceServers);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/ice-servers");
    expect(init?.cache).toBe("no-store");
  });

  it("rejects malformed server lists", async () => {
    for (const body of [
      { iceServers: "nope" },
      { iceServers: [null] },
      { iceServers: [{ urls: [] }] },
      { iceServers: [{ urls: [123] }] },
      {},
    ]) {
      fetchMock.mockResolvedValueOnce(jsonResponse(200, body));
      await expectApiError(getIceServers(), "server", 200);
    }
  });

  it("maps network failures", async () => {
    vi.useFakeTimers();
    try {
      fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
      const assertion = expectApiError(getIceServers(), "network", null);
      await advancePastRetries();
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("apiErrorMessage", () => {
  it("returns the ApiError message or the fallback for other errors", () => {
    expect(apiErrorMessage(new ApiError("capacity", "Server busy", 503), "fallback")).toBe(
      "Server busy",
    );
    expect(apiErrorMessage(new Error("boom"), "fallback")).toBe("fallback");
    expect(apiErrorMessage("weird", "fallback")).toBe("fallback");
  });
});
