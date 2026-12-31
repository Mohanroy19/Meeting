import type { IceServer, MeteredTurnConfig } from "./config.js";

/** Fetches fresh Metered TURN ICE servers, or [] when unavailable. */
export interface MeteredTurnFetcher {
  fetchIceServers(): Promise<IceServer[]>;
}

const CACHE_TTL_MS = 60_000;
const FETCH_TIMEOUT_MS = 5_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validate/normalize one entry from the Metered credentials response.
 * Only turn/turns URLs with string credentials are kept; anything else
 * is dropped so a malformed upstream response can never poison the list.
 */
function normalizeEntry(value: unknown): IceServer | null {
  if (!isRecord(value)) return null;
  const rawUrls = value.urls;
  const urls: string[] =
    typeof rawUrls === "string"
      ? [rawUrls]
      : Array.isArray(rawUrls) && rawUrls.every((url) => typeof url === "string")
        ? (rawUrls as string[])
        : [];
  const turnUrls = urls.filter((url) => /^turns?:/i.test(url));
  const { username, credential } = value;
  if (
    turnUrls.length === 0 ||
    typeof username !== "string" ||
    username === "" ||
    typeof credential !== "string" ||
    credential === ""
  ) {
    return null;
  }
  return { urls: turnUrls, username, credential };
}

function extractEntries(body: unknown): IceServer[] {
  const list = Array.isArray(body)
    ? body
    : isRecord(body) && Array.isArray(body.iceServers)
      ? body.iceServers
      : null;
  if (list === null) return [];
  const servers: IceServer[] = [];
  for (const entry of list) {
    const normalized = normalizeEntry(entry);
    if (normalized !== null) servers.push(normalized);
  }
  return servers;
}

/**
 * Create a fetcher for Metered Open Relay credentials
 * (`GET https://<appName>.metered.live/api/v1/turn/credentials?apiKey=…`).
 *
 * Credentials returned by Metered can be short-lived, so they are cached
 * only briefly (60s, with in-flight de-duplication) and re-fetched per
 * expiry window. Any failure — network error, timeout, non-2xx, malformed
 * body — resolves to the last cached list if there is one, otherwise [],
 * so `/api/ice-servers` can still fall back to the public relay list.
 */
export function createMeteredTurnFetcher(
  config: MeteredTurnConfig,
  fetchImpl: typeof fetch = globalThis.fetch,
): MeteredTurnFetcher {
  let cache: { servers: IceServer[]; expiresAt: number } | null = null;
  let inFlight: Promise<IceServer[]> | null = null;

  async function doFetch(): Promise<IceServer[]> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const url =
        `https://${config.appName}.metered.live/api/v1/turn/credentials` +
        `?apiKey=${encodeURIComponent(config.apiKey)}`;
      const response = await fetchImpl(url, { signal: controller.signal });
      if (!response.ok) return cache?.servers ?? [];
      const body: unknown = await response.json();
      const servers = extractEntries(body);
      if (servers.length === 0) return cache?.servers ?? [];
      cache = { servers, expiresAt: Date.now() + CACHE_TTL_MS };
      return servers;
    } catch {
      return cache?.servers ?? [];
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    fetchIceServers(): Promise<IceServer[]> {
      if (cache !== null && Date.now() < cache.expiresAt) {
        return Promise.resolve(cache.servers);
      }
      inFlight ??= doFetch().finally(() => {
        inFlight = null;
      });
      return inFlight;
    },
  };
}
