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
export function getServerUrl(raw: string | undefined = import.meta.env.VITE_SERVER_URL): string {
  const value = (raw ?? "").trim();
  return value === "" ? "" : value.replace(/\/+$/, "");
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
  if (ws !== "") return ws.replace(/\/+$/, "");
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
