import http from "node:http";
import type { IceServer, ServerConfig } from "./config.js";
import { createHttpHandler } from "./http.js";
import { RoomRegistry } from "./rooms.js";
import { attachSignaling, type SignalingServer } from "./ws.js";

export interface MeetingServer {
  config: ServerConfig;
  httpServer: http.Server;
  registry: RoomRegistry;
  signaling: SignalingServer;
  /** Start listening and resolve with the actual port (useful with port 0). */
  listen(port?: number, host?: string): Promise<number>;
  /** Stop accepting connections, release timers, and resolve when closed. */
  close(): Promise<void>;
}

/**
 * Build an isolated server instance (HTTP + WebSocket signaling + room
 * registry). Tests create one per suite on an ephemeral port; `src/index.ts`
 * creates the process-wide one.
 */
export interface CreateServerDeps {
  /** Injectable Metered TURN fetcher (tests); defaults to the real one. */
  fetchMeteredIceServers?: () => Promise<IceServer[]>;
}

export function createServer(config: ServerConfig, deps: CreateServerDeps = {}): MeetingServer {
  const registry = new RoomRegistry({
    graceMs: config.roomGraceMs,
    maxRooms: config.maxRooms,
    createLimitPerMinute: config.roomCreateLimitPerMinute,
    maxParticipants: config.maxParticipants,
  });
  const httpServer = http.createServer();
  const httpHandler = createHttpHandler({
    config,
    registry,
    fetchMeteredIceServers: deps.fetchMeteredIceServers,
  });
  httpServer.on("request", httpHandler);
  const signaling = attachSignaling(httpServer, config, registry);

  let closing: Promise<void> | null = null;

  const meetingServer: MeetingServer = {
    config,
    httpServer,
    registry,
    signaling,

    listen(port = config.port, host) {
      return new Promise<number>((resolve, reject) => {
        const onError = (error: Error) => {
          httpServer.off("listening", onListening);
          reject(error);
        };
        const onListening = () => {
          httpServer.off("error", onError);
          const address = httpServer.address();
          resolve(address !== null && typeof address === "object" ? address.port : port);
        };
        httpServer.once("error", onError);
        httpServer.once("listening", onListening);
        if (host === undefined) httpServer.listen(port);
        else httpServer.listen(port, host);
      });
    },

    close() {
      if (closing) return closing;
      closing = (async () => {
        registry.dispose();
        await signaling.close();
        if (!httpServer.listening) return;
        await new Promise<void>((resolve, reject) => {
          httpServer.close((error) => {
            if (error) reject(error);
            else resolve();
          });
          httpServer.closeIdleConnections?.();
        });
      })();
      return closing;
    },
  };

  return meetingServer;
}
