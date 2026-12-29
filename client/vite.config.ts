import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// In development the client runs on http://localhost:5173 and proxies API and
// WebSocket traffic to the signaling server on http://localhost:3001, so the
// browser sees a single origin and the server's default ALLOWED_ORIGINS matches.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": {
        target: "http://localhost:3001",
        changeOrigin: false,
      },
      "/ws": {
        target: "ws://localhost:3001",
        ws: true,
        changeOrigin: false,
      },
    },
  },
});
