export const DEFAULT_APP_NAME = "Meeting";

/** Minimal shape of `window.location` needed to derive the WebSocket URL. */
export interface LocationLike {
  protocol: string;
  host: string;
}

/**
 * Public origin of the signaling server, or `""` for same-origin.
 *
 * Empty/unset `VITE_SERVER_URL` means REST calls go to relative paths
 * (`/api/...`) and the WebSocket connects to the page's own origin. In
 * development Vite proxies `/api` and `/ws` to http://localhost:3001.
 */
/**
 * Trim + validate one configured server origin. Empty means same-origin.
 * Invalid values throw an error naming the variable, so a misconfigured
 * production build fails loudly instead of hanging on opaque URL errors.
 */
function normalizeServerOrigin(value: string, varName: string): string {
  const trimmed = value.replace(/\/+$/, "");
  if (trimmed === "") return "";
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error(
      `Invalid ${varName} "${value}": expected an http:// or https:// origin such as https://signal.example.com`,
    );
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(
      `Invalid ${varName} "${value}": expected an http:// or https:// origin such as https://signal.example.com`,
    );
  }
  return trimmed;
}

export function getServerUrl(raw: string | undefined = import.meta.env.VITE_SERVER_URL): string {
  const value = (raw ?? "").trim();
  return value === "" ? "" : normalizeServerOrigin(value, "VITE_SERVER_URL");
}

/**
 * Non-throwing endpoint configuration check for diagnostics UI: returns a
 * human-readable error naming the offending variable, or null when the
 * configured origins are valid (including unset/same-origin).
 */
export function getEndpointConfigError(
  rawWs: string | undefined = import.meta.env.VITE_WS_SERVER_URL,
  rawApi: string | undefined = import.meta.env.VITE_SERVER_URL,
): string | null {
  try {
    getWsServerUrl(rawWs, rawApi);
    getServerUrl(rawApi);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * Server origin for the WebSocket endpoint specifically.
 *
 * On Vercel, REST stays same-origin (the `/api` proxy function forwards to
 * the signaling server), but WebSocket upgrades cannot go through that
 * function, so production builds set `VITE_WS_SERVER_URL` to the deployed
 * signaling server while leaving `VITE_SERVER_URL` empty. When unset, the
 * WS origin falls back to `VITE_SERVER_URL` (previous behavior).
 */
export function getWsServerUrl(
  rawWs: string | undefined = import.meta.env.VITE_WS_SERVER_URL,
  rawApi: string | undefined = import.meta.env.VITE_SERVER_URL,
): string {
  const ws = (rawWs ?? "").trim();
  if (ws !== "") return normalizeServerOrigin(ws, "VITE_WS_SERVER_URL");
  return getServerUrl(rawApi);
}

/** Display name for the app, falling back to a neutral default. */
export function getAppName(raw: string | undefined = import.meta.env.VITE_APP_NAME): string {
  const value = (raw ?? "").trim();
  return value === "" ? DEFAULT_APP_NAME : value;
}

/** Absolute or same-origin URL for a server REST path such as `/api/rooms`. */
export function apiUrl(path: string, serverUrl: string = getServerUrl()): string {
  return `${serverUrl}${path}`;
}

/**
 * WebSocket URL of the signaling endpoint.
 *
 * Same-origin (`serverUrl === ""`) derives the scheme from the page protocol.
 * An absolute server URL maps `http:` → `ws:` and `https:` → `wss:` and always
 * uses the `/ws` path.
 */
export function wsUrl(
  serverUrl: string = getWsServerUrl(),
  location: LocationLike = window.location,
): string {
  if (serverUrl === "") {
    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    return `${protocol}//${location.host}/ws`;
  }
  const url = new URL(serverUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = "/ws";
  url.search = "";
  url.hash = "";
  return url.toString();
}

/**
 * Ordered, de-duplicated WebSocket URL candidates for signaling retries:
 * the configured WS origin first, then same-origin, then the configured
 * API origin. On restrictive networks the primary origin's handshake may
 * hang or be blocked while a secondary one succeeds, so pre-open retries
 * cycle through this list (see `SignalingClient`).
 */
export function wsUrlCandidates(
  location: LocationLike = window.location,
  rawWs: string | undefined = import.meta.env.VITE_WS_SERVER_URL,
  rawApi: string | undefined = import.meta.env.VITE_SERVER_URL,
): string[] {
  const candidates: string[] = [];
  const add = (url: string): void => {
    if (!candidates.includes(url)) candidates.push(url);
  };
  add(wsUrl(getWsServerUrl(rawWs, rawApi), location));
  add(wsUrl("", location));
  const apiOrigin = getServerUrl(rawApi);
  if (apiOrigin !== "") add(wsUrl(apiOrigin, location));
  return candidates;
}
