import { createHmac } from "node:crypto";

export const DEFAULT_PORT = 3001;
export const DEFAULT_ALLOWED_ORIGINS = ["http://localhost:5173"];
export const DEFAULT_ROOM_GRACE_MS = 600_000;
export const DEFAULT_MAX_ROOMS = 5000;
export const DEFAULT_ROOM_CREATE_LIMIT_PER_MINUTE = 60;
export const DEFAULT_STUN_URLS = ["stun:stun.l.google.com:19302"];
export const DEFAULT_HEARTBEAT_INTERVAL_MS = 10_000;

/**
 * Free public TURN relay (Metered's openrelay demo service) used only as a
 * fallback when the operator has not configured TURN. Without any relay,
 * participants behind symmetric NATs / carrier CGNAT (common on mobile)
 * can never establish a peer-to-peer path and sit at "Reconnecting…".
 * The fallback is best-effort public infrastructure, not a guarantee:
 * operators who need reliability should set TURN_URLS / TURN_USERNAME /
 * TURN_CREDENTIAL, or set PUBLIC_TURN_FALLBACK=0 to disable the fallback.
 */
export const PUBLIC_TURN_FALLBACK = {
  urls: [
    "turn:openrelay.metered.ca:80",
    "turn:openrelay.metered.ca:443",
    "turns:openrelay.metered.ca:443",
    "turn:openrelay.metered.ca:3478",
  ],
  username: "openrelayproject",
  credential: "openrelayproject",
} as const;

/**
 * Metered's static-auth relay host as an additional public fallback.
 * `openrelay.metered.ca` name-resolves to unroutable addresses on some
 * ISPs/carrier DNS (observed in production: clients gather zero relay
 * candidates), while `staticauth.openrelay.metered.ca` resolves normally.
 * Static auth uses ephemeral credentials: username = expiry (unix
 * seconds), credential = base64(HMAC-SHA1(secret, username)), where the
 * secret below is the one Metered publishes for its open-relay static
 * auth service. Generated server-side per `/api/ice-servers` response.
 */
export const PUBLIC_TURN_STATIC_AUTH = {
  urls: [
    "turn:staticauth.openrelay.metered.ca:80",
    "turn:staticauth.openrelay.metered.ca:443",
    "turns:staticauth.openrelay.metered.ca:443",
  ],
  secret: "openrelayprojectsecret",
  ttlSeconds: 3600,
} as const;

export function staticauthIceServer(
  nowSeconds: number = Math.floor(Date.now() / 1000),
): IceServer {
  const username = String(nowSeconds + PUBLIC_TURN_STATIC_AUTH.ttlSeconds);
  const credential = createHmac("sha1", PUBLIC_TURN_STATIC_AUTH.secret)
    .update(username)
    .digest("base64");
  return { urls: [...PUBLIC_TURN_STATIC_AUTH.urls], username, credential };
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export interface TurnConfig {
  urls: string[];
  username: string;
  credential: string;
}

/**
 * Metered Open Relay credentials fetched server-side from
 * `https://<appName>.metered.live/api/v1/turn/credentials?apiKey=…`.
 * Fetched credentials can be short-lived, so they are never baked into
 * env vars as static TURN_* values; the server fetches fresh ones.
 */
export interface MeteredTurnConfig {
  apiKey: string;
  appName: string;
}

export interface ServerConfig {
  port: number;
  allowedOrigins: string[];
  roomGraceMs: number;
  maxRooms: number;
  roomCreateLimitPerMinute: number;
  /** Optional operator-imposed admitted-participant cap; null = no fixed cap. */
  maxParticipants: number | null;
  stunUrls: string[];
  turn: TurnConfig | null;
  /** Metered Open Relay fetch config, or null when not configured. */
  meteredTurn: MeteredTurnConfig | null;
  /** Advertise the free public TURN relay when `turn` is not configured. */
  publicTurnFallback: boolean;
  /** Ping interval for dead signaling connections; injectable for tests. */
  heartbeatIntervalMs: number;
}

export interface IceServer {
  urls: string[];
  username?: string;
  credential?: string;
}

const MAX_TIMER_MS = 2_147_483_647;

type Env = Record<string, string | undefined>;

function readValue(env: Env, name: string): string | undefined {
  const raw = env[name];
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  return trimmed === "" ? undefined : trimmed;
}

function parseInteger(
  env: Env,
  name: string,
  defaultValue: number,
  min: number,
  max: number,
): number {
  const raw = readValue(env, name);
  if (raw === undefined) return defaultValue;
  if (!/^\d+$/.test(raw)) {
    throw new ConfigError(`${name} must be an integer, got "${raw}"`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new ConfigError(`${name} must be between ${min} and ${max}, got ${raw}`);
  }
  return value;
}

/**
 * Parse the optional per-room participant cap. Unset, empty, or `0` means no
 * fixed cap (null); any other value must be an integer >= 2 and <= 10000.
 */
function parseMaxParticipants(env: Env): number | null {
  const raw = readValue(env, "MAX_PARTICIPANTS");
  if (raw === undefined) return null;
  if (!/^\d+$/.test(raw)) {
    throw new ConfigError(`MAX_PARTICIPANTS must be an integer, got "${raw}"`);
  }
  const value = Number(raw);
  if (value === 0) return null;
  if (!Number.isSafeInteger(value) || value < 2 || value > 10_000) {
    throw new ConfigError(
      `MAX_PARTICIPANTS must be 0 (unlimited) or an integer between 2 and 10000, got ${raw}`,
    );
  }
  return value;
}

function parseList(env: Env, name: string, defaultValue: string[]): string[] {
  const raw = readValue(env, name);
  if (raw === undefined) return [...defaultValue];
  const items = raw
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  if (items.length === 0) {
    throw new ConfigError(`${name} must contain at least one entry`);
  }
  return items;
}

const WILDCARD_ORIGIN_RE = /^(https?):\/\/\*\.([^/]+)$/i;
const HOSTNAME_RE = /^[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+$/;

function parseOriginEntry(raw: string): string {
  const pattern = WILDCARD_ORIGIN_RE.exec(raw);
  if (pattern === null && raw.includes("*")) {
    // The URL parser accepts "*" in hostnames, so reject malformed
    // wildcard attempts here instead of treating them as exact origins.
    throw new ConfigError(
      `ALLOWED_ORIGINS entry "${raw}" is not a valid wildcard pattern such as https://*.vercel.app`,
    );
  }
  if (pattern !== null) {
    // Opt-in wildcard-subdomain pattern such as https://*.vercel.app
    // (for dynamically generated frontend preview origins). The suffix
    // must be a multi-label hostname with an optional port.
    let suffixUrl: URL;
    try {
      suffixUrl = new URL(`https://${pattern[2]}`);
    } catch {
      throw new ConfigError(
        `ALLOWED_ORIGINS entry "${raw}" is not a valid wildcard pattern such as https://*.vercel.app`,
      );
    }
    if (
      !HOSTNAME_RE.test(suffixUrl.hostname) ||
      suffixUrl.pathname !== "/" ||
      suffixUrl.search !== "" ||
      suffixUrl.hash !== "" ||
      (suffixUrl.port !== "" && !/^\d+$/.test(suffixUrl.port))
    ) {
      throw new ConfigError(
        `ALLOWED_ORIGINS entry "${raw}" is not a valid wildcard pattern such as https://*.vercel.app`,
      );
    }
    const port = suffixUrl.port === "" ? "" : `:${suffixUrl.port}`;
    return `${pattern[1].toLowerCase()}://*.${suffixUrl.hostname.toLowerCase()}${port}`;
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError(`ALLOWED_ORIGINS entry "${raw}" is not a valid origin`);
  }
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "") {
    throw new ConfigError(
      `ALLOWED_ORIGINS entry "${raw}" must be an origin such as https://meeting.example.com`,
    );
  }
  return url.origin;
}

function parseOrigins(env: Env): string[] {
  const rawOrigins = parseList(env, "ALLOWED_ORIGINS", DEFAULT_ALLOWED_ORIGINS);
  const origins = new Set<string>();
  for (const raw of rawOrigins) {
    origins.add(parseOriginEntry(raw));
  }
  return [...origins];
}

function defaultPort(protocol: string): string {
  return protocol === "https:" ? "443" : "80";
}

/**
 * Does `origin` match an allowlist entry (exact origin or an opt-in
 * wildcard-subdomain pattern such as `https://*.vercel.app`)?
 * A pattern matches only proper subdomains (never the apex) with the
 * same scheme and effective port.
 */
export function isOriginAllowed(origin: string, allowedOrigins: readonly string[]): boolean {
  if (allowedOrigins.includes(origin)) return true;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  for (const entry of allowedOrigins) {
    const pattern = WILDCARD_ORIGIN_RE.exec(entry);
    if (pattern === null) continue;
    if (url.protocol !== `${pattern[1].toLowerCase()}:`) continue;
    let suffixUrl: URL;
    try {
      suffixUrl = new URL(`https://${pattern[2]}`);
    } catch {
      continue;
    }
    const suffix = suffixUrl.hostname.toLowerCase();
    const host = url.hostname.toLowerCase();
    if (host === suffix || !host.endsWith(`.${suffix}`)) continue;
    const originPort = url.port || defaultPort(url.protocol);
    const patternPort = suffixUrl.port || defaultPort(`${pattern[1].toLowerCase()}:`);
    if (originPort !== patternPort) continue;
    return true;
  }
  return false;
}

function parseMeteredTurn(env: Env): MeteredTurnConfig | null {
  const apiKey = readValue(env, "METERED_TURN_API_KEY");
  const appName = readValue(env, "METERED_TURN_APP_NAME");
  if (apiKey === undefined && appName === undefined) return null;
  if (apiKey === undefined || appName === undefined) {
    throw new ConfigError(
      "Metered TURN is partially configured: set METERED_TURN_API_KEY and METERED_TURN_APP_NAME together",
    );
  }
  if (!/^[a-zA-Z0-9-]+$/.test(appName)) {
    throw new ConfigError(
      `METERED_TURN_APP_NAME "${appName}" must be a Metered app subdomain (letters, digits, hyphens)`,
    );
  }
  return { apiKey, appName };
}

function parsePublicTurnFallback(env: Env): boolean {
  const raw = readValue(env, "PUBLIC_TURN_FALLBACK");
  if (raw === undefined) return true;
  const normalized = raw.toLowerCase();
  if (normalized === "1" || normalized === "true") return true;
  if (normalized === "0" || normalized === "false") return false;
  throw new ConfigError(`PUBLIC_TURN_FALLBACK must be 0, 1, true or false, got "${raw}"`);
}

function parseStunUrls(env: Env): string[] {
  const urls = parseList(env, "STUN_URLS", DEFAULT_STUN_URLS);
  for (const url of urls) {
    if (!/^stuns?:/i.test(url)) {
      throw new ConfigError(`STUN_URLS entry "${url}" must start with stun: or stuns:`);
    }
  }
  return urls;
}

function parseTurn(env: Env): TurnConfig | null {
  // TURN_URL (singular) is accepted as an alias for TURN_URLS.
  const urlsName =
    readValue(env, "TURN_URLS") !== undefined
      ? "TURN_URLS"
      : readValue(env, "TURN_URL") !== undefined
        ? "TURN_URL"
        : undefined;
  const urls = urlsName === undefined ? undefined : parseList(env, urlsName, []);
  const username = readValue(env, "TURN_USERNAME");
  const credential = readValue(env, "TURN_CREDENTIAL");

  if (urls === undefined && username === undefined && credential === undefined) {
    return null;
  }
  if (urls === undefined || username === undefined || credential === undefined) {
    throw new ConfigError(
      "TURN is partially configured: set TURN_URLS, TURN_USERNAME and TURN_CREDENTIAL together",
    );
  }
  for (const url of urls) {
    if (!/^turns?:/i.test(url)) {
      throw new ConfigError(`TURN_URLS entry "${url}" must start with turn: or turns:`);
    }
  }
  return { urls, username, credential };
}

/**
 * Parse and validate server configuration from environment variables.
 * Throws ConfigError on the first invalid value so a misconfigured server
 * fails at startup instead of at the first call.
 */
export function loadConfig(env: Env = process.env): ServerConfig {
  return {
    port: parseInteger(env, "PORT", DEFAULT_PORT, 0, 65_535),
    allowedOrigins: parseOrigins(env),
    roomGraceMs: parseInteger(env, "ROOM_GRACE_MS", DEFAULT_ROOM_GRACE_MS, 1, MAX_TIMER_MS),
    maxRooms: parseInteger(env, "MAX_ROOMS", DEFAULT_MAX_ROOMS, 1, 1_000_000),
    roomCreateLimitPerMinute: parseInteger(
      env,
      "ROOM_CREATE_LIMIT_PER_MINUTE",
      DEFAULT_ROOM_CREATE_LIMIT_PER_MINUTE,
      1,
      100_000,
    ),
    maxParticipants: parseMaxParticipants(env),
    stunUrls: parseStunUrls(env),
    turn: parseTurn(env),
    meteredTurn: parseMeteredTurn(env),
    publicTurnFallback: parsePublicTurnFallback(env),
    heartbeatIntervalMs: DEFAULT_HEARTBEAT_INTERVAL_MS,
  };
}

/**
 * Build the ICE server list handed to browsers. The operator's TURN relay
 * wins when configured; otherwise the free public fallback relay is
 * advertised (unless disabled) so symmetric-NAT/mobile participants still
 * get a relay candidate.
 */
export function toIceServers(
  config: Pick<ServerConfig, "stunUrls" | "turn" | "publicTurnFallback">,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): IceServer[] {
  const servers: IceServer[] = [{ urls: [...config.stunUrls] }];
  const turn = config.turn ?? (config.publicTurnFallback ? PUBLIC_TURN_FALLBACK : null);
  if (turn) {
    servers.push({
      urls: [...turn.urls],
      username: turn.username,
      credential: turn.credential,
    });
  }
  // Additional public fallback on Metered's static-auth host (see
  // PUBLIC_TURN_STATIC_AUTH) — only on the public-fallback path, never
  // alongside an operator-configured relay.
  if (!config.turn && config.publicTurnFallback) {
    servers.push(staticauthIceServer(nowSeconds));
  }
  return servers;
}
