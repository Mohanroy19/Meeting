# Design

## Context

See `proposal.md` for motivation. Audited current state:

- This is a **Vite + React SPA** (`client/`) plus a separate **Node/TypeScript `ws` server** (`server/`) — not Next.js (no App Router/Pages Router) and there are no serverless functions today.
- The endpoint already exists where it belongs: `server/src/http.ts` implements `POST /api/rooms` → `201 { roomId, hostToken }` (429 rate-limited, 503 capacity), `GET /api/rooms/:roomId` → info JSON or `404 { error: "room-not-found" }`, plus `/health` and `/api/ice-servers`, with CORS restricted to `ALLOWED_ORIGINS`.
- Client: `createRoom()`/`getRoom()` in `client/src/lib/api.ts` call `apiUrl("/api/rooms")` from `config.ts`; with `VITE_SERVER_URL` empty that is same-origin `/api/rooms`, which on Vercel hits the static host and returns its HTML 404 (SPA rewrite excludes `api/`, so nothing serves it). The client already maps 404/429/503/network to friendly messages *if it receives JSON*.
- Rooms are **in-memory + single-instance** in the Node server and calls need persistent `/ws`; both are incompatible with per-invocation serverless functions. The user confirmed: **proxy to the deployed backend**, do not reimplement rooms as Vercel functions.
- Prior change `fix-vercel-deployment-links` (9/10 tasks, pushed `05c85cf`) established the `static-deployment` capability and proved the rewrite/origin side; its task 4.3 (live redeploy) is still operator-blocked. This change builds on it and resolves the API-origin half.

## Goals / Non-Goals

**Goals:**

- `POST`/`GET /api/rooms` from production **and preview** Vercel origins return backend JSON (201/200/404/429/503 as appropriate), never hosting HTML.
- Keep one source of truth for rooms: the deployed Node server. No duplicated room logic in the frontend repo path served by Vercel.
- Prove the full "New meeting → join → guest joins" flow on the deployed origin, including `/ws`.
- Make the required env/config explicit per environment so the fix survives the next deploy.

**Non-Goals:**

- No Next.js migration, no Pages/API-router restructuring, no serverless reimplementation of rooms/signaling.
- No protocol changes (`{ roomId, hostToken }` stays; room code ≡ `roomId`, join URL still derived client-side via `roomShareUrl`).
- No deploying the backend/Vercel project from code alone — the operator go-live steps remain (documented, then verified by smoke check).

## Decisions

### D1. Proxy `/api/*` to the deployed signaling server from Vercel routing

Add rewrite(s) **before** the SPA fallback in both `vercel.json` files: `/api/:path*` → `https://<deployed-signaling-server>/api/:path*` (external rewrite = proxy), keeping `/assets`, `/health`, `/ws` exclusions on the SPA rule coherent (decide `/health` proxy-or-not explicitly; `/ws` per D2). A committed absolute destination requires the concrete backend host at apply time — acceptable because there is exactly one signaling server; preview deployments then share that backend (rooms are ephemeral anyway). Alternatives considered:

- *Vercel serverless function catch-all proxy* (`api/[...path]` style): can read a per-environment env var for the backend origin and forward method/status/headers — more flexible for previews, but adds function code to maintain and still cannot carry `/ws`. Keep as fallback if the committed rewrite proves too rigid (e.g. different backends per preview).
- *Client built with absolute `VITE_SERVER_URL`* (status quo runbook): works today for REST+WS, but is exactly the configuration that produced the reported bug when unset; the user asked for the deployed origin itself to work, so make same-origin correct instead of relying solely on a build-time env.

### D2. Verify `/ws` explicitly; decouple only if the smoke check fails

REST proxying does not guarantee WebSocket upgrade proxying through Vercel rewrites. The apply phase includes a live smoke check against a real deployment. If same-origin `wss://<vercel-origin>/ws` upgrades succeed through the rewrite, `wsUrl()` stays unchanged (empty `VITE_SERVER_URL` = same origin). If they do not, the fallback is: REST same-origin via proxy, WS direct — implemented by letting `wsUrl()` prefer an explicit server URL (`VITE_SERVER_URL`) while `apiUrl()` uses same-origin when a new documented `VITE_API_PROXY` behavior is on. The fallback is only built if the check fails; the spec requirement (signaling connects from the deployed site) is unchanged either way.

### D3. Smoke script + config tests as the regression net

- Extend the `vercelConfig.test.ts` pattern from `fix-vercel-deployment-links` to assert: `/api` proxy rewrite exists and precedes the SPA fallback, SPA exclusions still exclude `api/` (now handled by the earlier rule), and destinations are well-formed absolute URLs or the documented placeholder.
- Add `scripts/smoke-api.mjs` (Node ≥18 global fetch, no deps): `node scripts/smoke-api.mjs <baseUrl>` → POST `/api/rooms` (expect 201 JSON with `roomId`/`hostToken`), GET `/api/rooms/<id>` (expect 200 JSON + matching id), GET unknown id (expect JSON 404), print PASS/FAIL per step, exit non-zero on HTML/non-JSON. Run it against local server, preview, and production in the gate.

### D4. Env-var contract per environment

Document in README: (a) signaling server deployed first, single instance, `ALLOWED_ORIGINS` = exact Vercel production origin (+ preview origin pattern if previews must call it cross-origin — with same-origin proxying, preview browsers are same-origin to Vercel but the *backend* still sees proxied requests; CORS `Origin` on proxied requests must be considered and tested), (b) client build no longer depends on `VITE_SERVER_URL` for REST on Vercel (remains required for non-Vercel static hosts), (c) proxy target host must match the deployed backend. Partial/missing values must fail the smoke check loudly, not silently 404 in the UI.

## Risks / Trade-offs

- **[Committed absolute backend URL in `vercel.json`]** → Mitigation: smoke/config tests pin its shape; changing backends requires a config commit + redeploy (acceptable: one backend). Fallback D1 keeps the serverless-proxy variant available.
- **[WebSocket upgrade through Vercel rewrites may not work]** → Mitigation: D2 verification gate with a pre-designed fallback (split REST/WS origin derivation); spec scenario covers the observable outcome either way.
- **[CORS/Origin confusion]** → Proxied requests arrive at the backend from Vercel's proxy; `Origin` headers may be the Vercel origin or absent. The server's origin policy must be validated in the smoke check, not assumed.
- **[Two in-flight changes overlap]** → `fix-vercel-deployment-links` task 4.3 and this change's go-live both need the same redeploy; sequence: land this change's routing, push, redeploy once, run smoke + 4.3 checks together. Archive order: this change's `static-deployment` delta assumes the base capability from `fix-vercel-deployment-links`; archive that one first (or fold its spec on archive if needed).

## Migration Plan

1. Land routing/config changes + tests + smoke script; run full gates (server/client tests, builds, E2E, `openspec validate --strict` for all three changes).
2. Push `main`; redeploy Vercel (Production + a Preview) with the proxy target pointing at the deployed signaling server; set/confirm backend `ALLOWED_ORIGINS`.
3. Run `node scripts/smoke-api.mjs <preview-url>` then `<production-url>`; confirm the `/ws` outcome (D2) with a two-browser join on the deployed origin.
4. Rollback: remove the `/api` proxy rewrite (revert commit) and rebuild the client with absolute `VITE_SERVER_URL` (previous runbook path) — no protocol or data migration involved, rooms are ephemeral.
