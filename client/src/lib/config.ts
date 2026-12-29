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
  serverUrl: string = getServerUrl(),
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
