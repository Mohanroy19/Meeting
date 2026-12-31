# Proposal

## Why

The app works on one network but fails on another: restrictive Wi-Fi, ISPs, and captive portals can hang or block the signaling WebSocket handshake, reject preview-deployment origins, or make misconfiguration (bad/missing `VITE_*` env vars) surface as silent hangs instead of actionable errors. Previous runs also showed opaque failures (`ERR_BLOCKED_BY_CLIENT`, `/api/rooms` 404s) with no in-app way to see which URL was resolved or why a request failed. (Cross-network *media* NAT failures are a separate TURN concern, already handled by the Metered TURN fetch.)

## What Changes

- **Endpoint audit + validation:** verify no hardcoded `localhost`/LAN IPs in client `src` (confirmed: none — only a comment); validate `VITE_SERVER_URL` / `VITE_WS_SERVER_URL` at config resolution and surface a clear configuration error naming the offending variable instead of an opaque `TypeError` or silent hang.
- **Signaling resilience:** add a per-attempt WebSocket connect timeout (force-close a CONNECTING socket so bounded exponential backoff actually progresses on networks that hang handshakes), expose connection-state reporting (`connecting` / `connected` / `reconnecting` / `failed`), and retry across candidate WS origins (primary `VITE_WS_SERVER_URL`, then same-origin, then `VITE_SERVER_URL`-derived) so a blocked primary origin is not fatal. HTTP long-polling signaling is explicitly out of scope (backend has none); secondary-origin fallback is the transport fallback.
- **CORS / origin policy:** support opt-in wildcard-subdomain origin patterns in `ALLOWED_ORIGINS` (e.g. `https://*.vercel.app`) for Vercel preview deployments, applied consistently to HTTP CORS and the WebSocket upgrade check. Exact origins remain the default; no behavior change when no pattern is configured.
- **Third-party blocker isolation:** confirm no analytics/Sentry/third-party scripts exist in the client (verified: none in `src` or `index.html`); room creation/joining must never depend on third-party requests. No code change beyond keeping it that way (regression-checked by existing builds/tests).
- **Connectivity debug panel:** add a query-gated (`?debug=1`, also always available in dev builds) panel showing resolved API base, resolved WS URL, config validation errors, an HTTP probe result (status + last error), and a WebSocket probe state — so failures on a phone network can be diagnosed from the device itself.
- **Docs:** document required env vars for production/preview wiring and a two-network test procedure (e.g. home Wi-Fi vs. mobile hotspot) in the README.

## Capabilities

### New Capabilities
- `network-connectivity`: resolved-endpoint validation and diagnostics, signaling connection timeout/backoff/state reporting with secondary-origin fallback, origin-pattern policy for CORS/WebSocket upgrades, and the connectivity debug panel.

### Modified Capabilities
<!-- No existing specs under openspec/specs/ (the p2p change has not been archived), so nothing to modify. -->
- (none)

## Impact

- Client: `client/src/lib/config.ts` (URL validation + WS candidates), `client/src/call/signaling.ts` (timeout, state callbacks, candidate cycling, injectable delays), new `client/src/components/ConnectivityDebugPanel.tsx` mounted from `App.tsx`, plus unit/component tests.
- Server: `server/src/config.ts` (origin-pattern parsing + shared `isOriginAllowed` helper), `server/src/http.ts` (CORS), `server/src/ws.ts` (upgrade check), `server/.env.example`, plus config/HTTP integration tests.
- No protocol, API shape, or default-behavior changes: exact-origin deployments and single-origin signaling behave exactly as before.
- Docs: root `README.md` troubleshooting/quick-check section.
