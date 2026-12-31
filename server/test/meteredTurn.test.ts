import { describe, expect, it, vi } from "vitest";
import { createMeteredTurnFetcher } from "../src/meteredTurn.js";

const config = { apiKey: "key-123", appName: "my-app" };

function jsonResponse(body: unknown, ok = true): Response {
  return {
    ok,
    json: async () => body,
  } as Response;
}

describe("createMeteredTurnFetcher", () => {
  it("fetches and normalizes TURN entries from the credentials endpoint", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse([
        { urls: ["stun:a.relay.metered.ca:80", "turn:a.relay.metered.ca:80"], username: "u", credential: "c" },
        { urls: "turn:b.relay.metered.ca:443", username: "u2", credential: "c2" },
        { urls: ["turn:c.relay.metered.ca:80"] },
        "garbage",
      ]),
    );
    const fetcher = createMeteredTurnFetcher(config, fetchImpl as unknown as typeof fetch);
    const servers = await fetcher.fetchIceServers();
    expect(servers).toEqual([
      { urls: ["turn:a.relay.metered.ca:80"], username: "u", credential: "c" },
      { urls: ["turn:b.relay.metered.ca:443"], username: "u2", credential: "c2" },
    ]);
    const calledUrl = String((fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0]);
    expect(calledUrl).toBe(
      "https://my-app.metered.live/api/v1/turn/credentials?apiKey=key-123",
    );
  });

  it("accepts a wrapped { iceServers } response body", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        iceServers: [{ urls: ["turns:a.relay.metered.ca:443"], username: "u", credential: "c" }],
      }),
    );
    const fetcher = createMeteredTurnFetcher(config, fetchImpl as unknown as typeof fetch);
    await expect(fetcher.fetchIceServers()).resolves.toEqual([
      { urls: ["turns:a.relay.metered.ca:443"], username: "u", credential: "c" },
    ]);
  });

  it("returns [] on HTTP failure and on network errors", async () => {
    const failingStatus = createMeteredTurnFetcher(
      config,
      (async () => jsonResponse({}, false)) as unknown as typeof fetch,
    );
    await expect(failingStatus.fetchIceServers()).resolves.toEqual([]);

    const throwing = createMeteredTurnFetcher(
      config,
      (async () => {
        throw new Error("network down");
      }) as unknown as typeof fetch,
    );
    await expect(throwing.fetchIceServers()).resolves.toEqual([]);
  });

  it("caches successful results within the TTL", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse([{ urls: ["turn:a.relay.metered.ca:80"], username: "u", credential: "c" }]),
    );
    const fetcher = createMeteredTurnFetcher(config, fetchImpl as unknown as typeof fetch);
    await fetcher.fetchIceServers();
    await fetcher.fetchIceServers();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
