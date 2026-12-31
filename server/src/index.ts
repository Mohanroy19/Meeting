import { ConfigError, loadConfig, type ServerConfig } from "./config.js";
import { createServer } from "./server.js";

function readConfigOrExit(): ServerConfig {
  try {
    return loadConfig(process.env);
  } catch (error) {
    const message = error instanceof ConfigError ? error.message : String(error);
    console.error(`Configuration error: ${message}`);
    process.exit(1);
  }
}

function main(): void {
  const config = readConfigOrExit();
  const server = createServer(config);

  server
    .listen(config.port)
    .then((port) => {
      console.log(`meeting-server listening on port ${port}`);
      console.log(`allowed origins: ${config.allowedOrigins.join(", ")}`);
      console.log(
        `TURN relay: ${
          config.turn
            ? "enabled (configured)"
            : config.meteredTurn
              ? "Metered Open Relay enabled (fresh credentials fetched on demand)"
              : config.publicTurnFallback
                ? "public fallback enabled (set TURN_* or METERED_TURN_* for a dedicated relay)"
                : "not configured"
        }`,
      );
    })
    .catch((error: unknown) => {
      console.error("Failed to start server:", error);
      process.exit(1);
    });

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}, shutting down...`);
    const forceExit = setTimeout(() => process.exit(1), 10_000);
    forceExit.unref();
    server
      .close()
      .then(() => process.exit(0))
      .catch((error: unknown) => {
        console.error("Error while shutting down:", error);
        process.exit(1);
      });
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main();
