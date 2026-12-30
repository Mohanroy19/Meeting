# Proposal

## Why

On the Vercel deployment, clicking **New meeting** fails because `POST /api/rooms` returns Vercel's HTML 404: the client is built without a signaling-server URL, so it calls same-origin `/api/rooms` on the static host, which has no backend. The endpoint already exists on the separately deployed Node server; the missing piece is production routing/configuration that makes the deployed site reach it cleanly (JSON responses, never hosting HTML), for both production and preview builds on `main`.

## What Changes

- **Decision (confirmed with user): proxy to the deployed backend.** `/api/rooms` will **not** be reimplemented as Vercel serverless functions. Rooms and WebSocket signaling are stateful and live in the existing Node server (`server/`); serverless copies would lose state between invocations and cannot serve `/ws`.
- Audit and fix Vercel routing (root `vercel.json` and `client/vercel.json`) so same-origin `/api/*` requests are proxied to the deployed signaling server and return its JSON, while the existing SPA fallback keeps serving `/`, `/room/<roomId>`, etc. from `index.html`.
- Preserve the existing wire contract (verified in `server/src/http.ts` and `client/src/lib/api.ts`): `POST /api/rooms` → `201 { roomId, hostToken }`; `GET /api/rooms/:roomId` → room info JSON or `404 { error: "room-not-found" }`. The room *code* is the `roomId` itself, and the *join URL* is derived client-side from the current origin (`roomShareUrl`), so no contract-breaking fields are added.
- Verify the WebSocket path under the production routing choice with a real smoke check (`/ws` upgrade through the deployed origin, or a documented direct-to-backend WS URL), because REST proxying alone does not prove calls connect.
- Add automated coverage + a smoke check script: unit/config tests for the rewrite/proxy rules, and a repeatable script that POSTs `/api/rooms`, GETs the room back, and asserts JSON (not HTML) responses against a base URL.
- Document required environment variables for preview and production (`VITE_SERVER_URL` build-time client config; signaling-server `ALLOWED_ORIGINS` including the exact Vercel origin; any proxy target variable the chosen mechanism needs) in `README.md`.

## Capabilities

### New Capabilities

- None.

### Modified Capabilities

- `static-deployment`: the production-build contract changes from "client must be built with an absolute `VITE_SERVER_URL`" to "same-origin `/api/*` on the deployed site reaches the signaling server (proxied) and always returns JSON"; the in-flight `fix-vercel-deployment-links` change owns the base `static-deployment` spec, and this change adds the API-routing requirements on top of it.

## Impact

- **Config:** `vercel.json` (repo root) and `client/vercel.json` — rewrite/proxy rules for `/api/*` (and verification for `/ws`), keeping the SPA fallback and its `/api/|assets/|health|ws` exclusions coherent.
- **Possibly client config:** `client/src/lib/config.ts` (`apiUrl`/`wsUrl` derivation) only if the WS smoke check shows same-origin `/ws` cannot be proxied — then REST and WS origins are decoupled explicitly instead of both following `VITE_SERVER_URL`.
- **No server protocol change expected:** `server/src/http.ts` already implements POST/GET rooms, rate-limit (429), capacity (503), and JSON 404s; CORS still applies when the browser calls the backend cross-origin directly.
- **Tests/tooling:** new config tests plus a smoke script (e.g. `scripts/smoke-api.mjs`) runnable against localhost, preview, and production base URLs.
- **Ops:** a deployed signaling server URL for the proxy target, and Vercel env vars per environment (Production/Preview). This change does not itself deploy the backend or the Vercel project (operator go-live step, as in `fix-vercel-deployment-links` 4.3).
