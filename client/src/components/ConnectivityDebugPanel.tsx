import { useCallback, useEffect, useRef, useState } from "react";
import { SignalingClient } from "../call/signaling";
import {
  apiUrl,
  getEndpointConfigError,
  getServerUrl,
  wsUrl,
} from "../lib/config";

export interface HttpProbeResult {
  status: number | null;
  error: string | null;
  /** Total ICE servers advertised by `/api/ice-servers`, when parsed. */
  totalServers?: number;
  /** How many of them carry TURN relay URLs, when parsed. */
  turnServers?: number;
}

export interface ConnectivityDebugPanelProps {
  /** Displayed API base; defaults to the resolved server origin. */
  apiBase?: string;
  /** Displayed WebSocket URL; defaults to the resolved signaling URL. */
  wsUrlValue?: string;
  /** Configuration error to show, or null; defaults to the live check. */
  configError?: string | null;
  /** Injectable HTTP probe (tests); defaults to a real `/api/ice-servers` fetch. */
  probeHttp?: () => Promise<HttpProbeResult>;
  /** Injectable WebSocket probe (tests); defaults to a real signaling probe socket. */
  probeWs?: () => Promise<string>;
}

/**
 * Whether the connectivity debug panel should render: always in dev
 * builds, and in production only when the URL contains `?debug=1`.
 */
export function isConnectivityDebugEnabled(
  search: string = window.location.search,
  dev: boolean = import.meta.env.DEV,
): boolean {
  if (dev) return true;
  return new URLSearchParams(search).get("debug") === "1";
}

function safeResolve<T>(resolve: () => T, fallback: T): T {
  try {
    return resolve();
  } catch {
    return fallback;
  }
}

async function defaultProbeHttp(): Promise<HttpProbeResult> {
  try {
    const response = await fetch(apiUrl("/api/ice-servers"), { cache: "no-store" });
    let counts: Pick<HttpProbeResult, "totalServers" | "turnServers"> = {};
    if (response.status === 200) {
      try {
        const body: unknown = await response.json();
        if (
          typeof body === "object" &&
          body !== null &&
          Array.isArray((body as { iceServers?: unknown }).iceServers)
        ) {
          const servers = (body as { iceServers: unknown[] }).iceServers;
          const isTurnServer = (server: unknown): boolean => {
            if (typeof server !== "object" || server === null) return false;
            const urls = (server as { urls?: unknown }).urls;
            const list = typeof urls === "string" ? [urls] : Array.isArray(urls) ? urls : [];
            return list.some((url) => typeof url === "string" && /^turns?:/i.test(url));
          };
          counts = {
            totalServers: servers.length,
            turnServers: servers.filter(isTurnServer).length,
          };
        }
      } catch {
        // Status alone is still useful diagnostics when the body is not JSON.
      }
    }
    return {
      status: response.status,
      error: response.status === 200 ? null : `HTTP ${response.status}`,
      ...counts,
    };
  } catch (error) {
    return {
      status: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

const WS_PROBE_TIMEOUT_MS = 12_000;

function defaultProbeWs(): Promise<string> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (state: string): void => {
      if (settled) return;
      settled = true;
      try {
        client.leave();
      } catch {
        // Probe socket is best-effort diagnostics only.
      }
      resolve(state);
    };
    const client = new SignalingClient(
      {
        onMessage: () => undefined,
        onClose: () => finish(client.connectionState),
        onConnectionStateChange: (state) => {
          if (state === "connected" || state === "failed") finish(state);
        },
      },
      // Fail fast: diagnostics should not replay the full cold-start window.
      { reconnectDelaysMs: [500, 1000], connectTimeoutMs: 4_000 },
    );
    setTimeout(() => finish(client.connectionState), WS_PROBE_TIMEOUT_MS);
  });
}

/**
 * Query-gated connectivity diagnostics for restrictive networks: shows
 * the resolved endpoints and probe outcomes so a failure on a phone can
 * be diagnosed from the device itself. Performs only read-only probes
 * (an HTTP GET and a bare signaling socket that immediately leaves).
 */
export default function ConnectivityDebugPanel({
  apiBase,
  wsUrlValue,
  configError,
  probeHttp = defaultProbeHttp,
  probeWs = defaultProbeWs,
}: ConnectivityDebugPanelProps) {
  const resolvedApiBase =
    apiBase ?? safeResolve(() => getServerUrl() || "(same-origin)", "(invalid configuration)");
  const resolvedWsUrl =
    wsUrlValue ?? safeResolve(() => wsUrl(), "(invalid configuration)");
  const resolvedConfigError = configError ?? getEndpointConfigError();

  const [httpResult, setHttpResult] = useState<HttpProbeResult | null>(null);
  const [wsState, setWsState] = useState<string>("not run");
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const runProbes = useCallback(async () => {
    setHttpResult(null);
    setWsState("probing…");
    const [http, ws] = await Promise.all([
      probeHttp().catch(
        (error: unknown): HttpProbeResult => ({
          status: null,
          error: error instanceof Error ? error.message : String(error),
        }),
      ),
      probeWs().catch((error: unknown) =>
        error instanceof Error ? error.message : String(error),
      ),
    ]);
    if (!mountedRef.current) return;
    setHttpResult(http);
    setWsState(ws);
  }, [probeHttp, probeWs]);

  useEffect(() => {
    void runProbes();
  }, [runProbes]);

  const httpText =
    httpResult === null
      ? "probing…"
      : httpResult.error !== null
        ? `${httpResult.status === null ? "failed" : `HTTP ${httpResult.status}`}: ${httpResult.error}`
        : httpResult.totalServers !== undefined
          ? `HTTP ${httpResult.status} (${httpResult.totalServers} ICE servers, ${httpResult.turnServers ?? 0} TURN)`
          : `HTTP ${httpResult.status}`;

  return (
    <section className="connectivity-debug-panel" aria-label="Connectivity diagnostics">
      <div className="connectivity-debug-panel__header">
        <h2 className="connectivity-debug-panel__title">Connectivity diagnostics</h2>
        <button type="button" className="chip" onClick={() => void runProbes()}>
          Run check
        </button>
      </div>
      <dl className="connectivity-debug-panel__list">
        <div>
          <dt>API base</dt>
          <dd data-testid="debug-api-base">{resolvedApiBase}</dd>
        </div>
        <div>
          <dt>WebSocket URL</dt>
          <dd data-testid="debug-ws-url">{resolvedWsUrl}</dd>
        </div>
        <div>
          <dt>Configuration</dt>
          <dd data-testid="debug-config-error">
            {resolvedConfigError ?? "ok"}
          </dd>
        </div>
        <div>
          <dt>HTTP probe (/api/ice-servers)</dt>
          <dd data-testid="debug-http-probe">{httpText}</dd>
        </div>
        <div>
          <dt>WebSocket probe</dt>
          <dd data-testid="debug-ws-probe">{wsState}</dd>
        </div>
      </dl>
    </section>
  );
}
