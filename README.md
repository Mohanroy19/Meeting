# Meeting — two-person peer-to-peer video calls

A small Zoom/Meet-style web app: start a meeting, share the link, and talk over a live browser video call. Exactly **two people per room**, **no accounts**, **no installs** for guests. Audio and video travel directly between the two browsers over WebRTC (DTLS-SRTP); the server only handles room state and WebRTC signaling.

## Highlights

- **Guest by link** — the host clicks **New meeting**, copies the invite link, and the guest joins by entering a display name in the lobby.
- **Lobby preview** — muted, mirrored camera preview, device notices, and a display-name form (1–40 characters) before joining.
- **Waiting room** — while alone in the room, share/copy the invite link and keep your camera and microphone toggles ready.
- **Two-tile call view** — remote and local tiles, camera-off placeholders with initials, muted indicators driven by signaled state, status pill (Connecting / Connected / Reconnecting), and a connection-lost overlay with Retry / Leave.
- **Resilient media** — graceful fallbacks to audio-only or receive-only when devices or permissions are missing; automatic ICE-restart recovery with a 15-second lost timer; "Rejoin" re-checks the room and returns to the lobby with the saved name.
- **Room safeguards** — 2-participant cap, 10-minute grace period for empty rooms, room capacity cap, per-IP creation rate limit, 64 KiB signaling frame limit, and a WebSocket heartbeat that cleans up dead connections.
- **Accessible dark UI** — semantic roles and live regions, keyboard-visible focus rings, responsive layout (tiles side by side on desktop/landscape, stacked in mobile portrait).

## Architecture

```
┌───────────────────────────┐                ┌───────────────────────────┐
│  Browser A (React SPA)    │                │  Browser B (React SPA)    │
│  Landing / Lobby / Call   │                │  Landing / Lobby / Call   │
│  CallSession + PeerLink   │                │  CallSession + PeerLink   │
└──────┬───────────┬────────┘                └───────┬───────────┬───────┘
       │ REST      │ WSS /ws (signaling)             │           │
       └───────────┴───────────────┬─────────────────┴───────────┘
                                   ▼
                   ┌─────────────────────────────────┐
                   │  Signaling server (Node.js)     │
                   │  REST API · in-memory rooms     │
                   │  WebSocket relay (no media)     │
                   └─────────────────────────────────┘

   Browser A  ◀══════ WebRTC: audio + video, peer-to-peer ══════▶  Browser B
```

| Piece | Technology | Responsibility |
|---|---|---|
| `client/` | React 19, TypeScript, Vite, React Router, plain CSS | Landing page, room entry/lobby/waiting/call/ended screens, call engine (`CallSession`, `PeerLink`, signaling client, media acquisition). |
| `server/` | Node.js, TypeScript, `ws`, `zod` | `POST /api/rooms`, `GET /api/rooms/:roomId`, `GET /api/ice-servers`, `GET /health`, and the `/ws` signaling relay with room admission, relay, heartbeat, and cleanup. |
| `e2e/` | Playwright + Chromium (fake media devices) | End-to-end browser tests: smoke, two-party call, controls, capacity/reconnect/leave, and responsive layout. |
| `openspec/` | OpenSpec | Capability specs, design decisions, and task tracking for the `add-p2p-video-meetings` change. |

**Call flow in one paragraph.** The host creates a room (`POST /api/rooms`), then both participants open `/room/<roomId>` and join over WebSocket (`join`). The server admits at most two participants and sends `joined` (plus `peer-joined` to the existing participant). The existing participant is the **initiator**: it creates the RTCPeerConnection offer for audio and video, and the newcomer answers. ICE candidates are trickled through the server. If the connection drops, the initiator renegotiates with an ICE restart (or the answerer sends `restart-request`). Only the server's signaling and room metadata pass through the backend — the media streams do not.

More detail lives in [`server/README.md`](server/README.md) (REST + WebSocket protocol, env vars) and [`client/README.md`](client/README.md) (routes, client env vars, structure).

## Repository layout

```
.
├── package.json          convenience scripts (dev, build, test, e2e, install:all)
├── client/               React + Vite frontend
├── server/               Node HTTP + WebSocket signaling server
├── e2e/                  Playwright end-to-end tests
└── openspec/             OpenSpec specs, change proposal/design/tasks
```

The three packages (`client`, `server`, `e2e`) are independent npm packages with their own `package.json` and lockfile. The root has only `concurrently` for the combined dev script and delegates to each package with `npm --prefix`.

## Prerequisites

- **Node.js 24 LTS** (24.15 or newer) is recommended. The build/test tooling's engine ranges cover Node `22.22+`, `24.15+`, and `26+` (Vitest 5, jsdom, Vite 8). Odd-numbered releases such as Node 25 fall outside some of those ranges and show non-fatal npm `EBADENGINE` warnings, though every command in this README was verified on Node 25.2.1. The compiled server itself runs on Node 20+.
- **npm** (bundled with Node.js).
- A modern browser with WebRTC (`RTCPeerConnection`) and camera/microphone access. Camera/mic require a **secure context**: `http://localhost` in development, or HTTPS in production.
- For end-to-end tests: Playwright's Chromium build (`npx playwright install chromium`, see below).

## Quick start

```bash
npm run install:all   # installs root, client, server, and e2e dependencies
npm run dev           # starts server (:3001) and client (:5173) together
```

Open **http://localhost:5173**, click **New meeting**, and share the `/room/<roomId>` link. To try a call on one machine, open the link in a second browser window (or a private window). Both windows share the same camera device in that case; the E2E suite covers two-party calls with separate fake devices.

What `npm run dev` starts:

- `npm run dev:server` → `tsx watch src/index.ts` in `server/`, listening on **http://localhost:3001** (health check: `http://localhost:3001/health`).
- `npm run dev:client` → `vite` in `client/`, listening on **http://localhost:5173** (strict port). Vite proxies `/api` and `/ws` to `http://localhost:3001`, so the browser sees a single origin and no `VITE_SERVER_URL` is needed in development.

You can also run each half in its own terminal:

```bash
npm run dev:server
npm run dev:client
```

Or work inside a single package:

```bash
cd server && npm run dev      # watch mode
cd client && npm run dev      # Vite dev server on :5173
```

### Trying a call without two physical devices

Open the meeting link in a normal window (host) and a private/incognito window (guest), using different display names. A single webcam/microphone can be opened by both windows on the same machine; some operating systems or browsers may only allow one window to use the device at a time — if the second window falls back to receive-only, that is the documented device fallback working as designed.

The Playwright suite (`npm run e2e`) exercises the full two-party flow headlessly with Chromium's fake media devices.

## Environment variables

Server and client configuration are documented in their own READMEs and `.env.example` files. Copy the example to `.env` in each package (or set the variables in your shell / hosting dashboard).

### Server (`server/.env.example`)

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3001` | HTTP + WebSocket listening port (`0` picks a free port). |
| `ALLOWED_ORIGINS` | `http://localhost:5173` | Comma-separated exact browser origins allowed for CORS and WebSocket upgrades. |
| `ROOM_GRACE_MS` | `600000` | How long an empty room stays joinable (10 minutes). |
| `MAX_ROOMS` | `5000` | Maximum number of rooms held in memory; further creation returns `503 { "error": "capacity" }`. |
| `ROOM_CREATE_LIMIT_PER_MINUTE` | `60` | Per-IP room creation limit (fixed one-minute window); returns `429 { "error": "rate-limited" }`. |
| `STUN_URLS` | `stun:stun.l.google.com:19302` | Comma-separated STUN URLs handed to browsers. |
| `TURN_URLS` | unset | Comma-separated TURN URLs (`turn:`/`turns:`). Must be set together with the two credentials below. |
| `TURN_USERNAME` | unset | TURN credential username. |
| `TURN_CREDENTIAL` | unset | TURN credential password. |

Invalid values stop the server at startup with a `Configuration error: …` message. Partial TURN configuration (any one of `TURN_URLS`, `TURN_USERNAME`, `TURN_CREDENTIAL` without the others) is a startup error.

### Client (`client/.env.example`)

| Variable | Default | Purpose |
|---|---|---|
| `VITE_SERVER_URL` | empty | Public origin of the signaling server, e.g. `https://meeting-signal.onrender.com`. Empty = same-origin (REST via relative `/api/...`, WebSocket via `ws(s)://<page host>/ws`). Vite inlines this at **build time**, so rebuild/redeploy after changing it. Never put TURN credentials here. |
| `VITE_APP_NAME` | `Meeting` | Product name shown in the header/brand link. |

## Testing

| Command | What it runs |
|---|---|
| `npm test` | Server and client unit/integration suites (`npm --prefix server test && npm --prefix client test`). |
| `npm --prefix server test` | Server Vitest suite: config, protocol schemas, room registry, HTTP/REST, WebSocket signaling integration tests. |
| `npm --prefix client test` | Client Vitest + Testing Library suite: helpers, call engine, lobby/call components, room integration tests. |
| `npm run build` | Production builds for both packages (server `tsc`, client `tsc --noEmit && vite build`). |
| `npm run e2e` | Playwright end-to-end suite (`npm --prefix e2e test`). |

### End-to-end tests (Playwright)

One-time browser install:

```bash
cd e2e
npx playwright install chromium
```

On a minimal Linux machine you may also need system libraries: `npx playwright install --with-deps chromium`.

Then, from the repository root:

```bash
npm run e2e
```

How the E2E setup works (`e2e/playwright.config.ts`):

- Playwright starts both services itself: the server is built and started from `server/` on port `3001` with `ALLOWED_ORIGINS=http://localhost:5173`, and the Vite dev server starts on port `5173`. Locally an already-running dev server is reused (`reuseExistingServer: !CI`); in CI fresh servers are always started.
- Chromium launches with `--use-fake-device-for-media-stream`, `--use-fake-ui-for-media-stream`, and `--autoplay-policy=no-user-gesture-required`, so real WebRTC calls run headlessly with synthetic camera video/audio.
- `e2e/fixtures.ts` grants camera/microphone permissions to every isolated browser context and exposes an `openParticipant()` fixture for multi-party scenarios.

| Spec | Covers |
|---|---|
| `e2e/tests/smoke.spec.ts` | Landing page loads with primary actions; `/health` responds through the app origin. |
| `e2e/tests/two-party-call.spec.ts` | Host creates a meeting, guest joins from the invite link; both reach "Connected", see two tiles, and remote video decodes with advancing `currentTime` (both join orders). |
| `e2e/tests/controls.spec.ts` | Mute/unmute and camera off/on are reflected on the remote tile, button `aria-pressed` flips, and the call stays connected. |
| `e2e/tests/capacity-resilience.spec.ts` | Third visitor sees "Meeting is full" while the pair stays connected; guest reload → host waiting + left notice → guest rejoins; guest leaves → ended screen → Rejoin reconnects; unknown room shows "Meeting not found". |
| `e2e/tests/responsive.spec.ts` | At 375×667 and 1440×900: no horizontal overflow, visible keyboard focus indicator, readable in-viewport controls, and tiles side by side on desktop / stacked in portrait. |

Artifacts: the HTML report is written to `e2e/playwright-report/` (open with `npm --prefix e2e run report`) and traces/screenshots for failures to `e2e/test-results/`; both are git-ignored. Traces are kept on failure and there are no retries, so a flaky test shows up as a failure.

## Deployment runbook

The app splits cleanly into a static frontend and one small stateful signaling server. Deploy the **server first** so you know its URL, then build the client with that URL baked in.

### 1. Deploy the signaling server (Render, Railway, Fly.io, or any Node host)

Requirements for any host:

- **Root directory:** `server/`
- **Build command:** `npm install && npm run build`
- **Start command:** `npm start` (runs `node dist/index.js`)
- **Health check path:** `/health` → `200 { "status": "ok" }`
- **WebSocket support:** the host/proxy must forward HTTP upgrades for `/ws` (Render, Railway, and Fly.io web services do this out of the box; self-managed nginx must set `proxy_http_version 1.1`, `Upgrade`, and `Connection "upgrade"` for `/ws`). The server also validates the browser `Origin` on the upgrade, so the client origin must be listed in `ALLOWED_ORIGINS`.
- **Single instance only:** rooms, participants, rate limits, and heartbeats are in memory. Do **not** enable autoscaling / multiple replicas; a second instance would not share rooms, and a restart drops all active rooms (participants see "Connection lost" and a later join attempt shows "Meeting not found"). Keep the service at one instance and, ideally, always-on.
- **HTTPS:** terminate TLS at the platform (Render/Railway/Fly do this by default). The client derives `wss://` automatically from an `https://` `VITE_SERVER_URL`. The server trusts the first `X-Forwarded-For` entry for per-IP room-creation rate limiting, which matches these proxies.

Environment variables to set on the host:

| Variable | Value |
|---|---|
| `ALLOWED_ORIGINS` | Exact public origin of the deployed client, e.g. `https://meeting.example.com` (comma-separate multiple origins; no path). |
| `PORT` | Usually injected by the platform; the server defaults to `3001` if unset. |
| `STUN_URLS` | Optional; defaults to `stun:stun.l.google.com:19302`. |
| `ROOM_GRACE_MS`, `MAX_ROOMS`, `ROOM_CREATE_LIMIT_PER_MINUTE` | Optional; defaults `600000`, `5000`, `60`. |
| `TURN_URLS`, `TURN_USERNAME`, `TURN_CREDENTIAL` | Optional; set all three to enable TURN (see below). |

Platform notes:

- **Render:** New → Web Service → connect the repo → root directory `server`, build `npm install && npm run build`, start `npm start`, health check path `/health`. WebSockets and HTTPS work on the default `onrender.com` domain. Use an always-on instance type (free instances sleep — see Troubleshooting).
- **Railway:** New Project → deploy from repo → set the service root directory to `server`; Railway detects the npm build/start (`npm run build`, `npm start`), provides `PORT`, and supports WebSockets. Generate a public domain, then set `ALLOWED_ORIGINS` to the client origin and redeploy if needed.
- **Fly.io:** deploy a single machine from `server/` (build with `npm run build`, run `npm start`, listening on your configured `PORT`/internal port, e.g. `3001`), expose it over HTTPS on port 443, and keep one machine (`fly scale count 1`). Set secrets with `fly secrets set ALLOWED_ORIGINS=https://meeting.example.com` (and TURN variables if used).

Verify the server:

```bash
curl https://<your-server-host>/health
# {"status":"ok"}
```

### 2. Deploy the client (Vercel, Netlify, Cloudflare Pages, or any static host)

The client is a static Vite SPA. It contains **no backend**: `POST /api/rooms`, `GET /api/rooms/:roomId`, `GET /api/ice-servers`, and the `/ws` WebSocket are all served by the Node signaling server from step 1. Vercel Functions are not used for `/api/rooms` because rooms and WebSocket connections live in the signaling server's in-memory, long-lived process — the Vercel deployment hosts only the frontend.

Build settings:

- **Root directory:** `client/` (recommended) — deploying from the repository root also works because the root `vercel.json` sets the install/build commands and `client/dist` as the output directory.
- **Build command:** `npm run build`
- **Output directory:** `dist`
- **Environment variable:** `VITE_SERVER_URL=https://<your-server-host>` (the deployed signaling server from step 1, no trailing slash; optional `VITE_APP_NAME`). This is inlined at **build time** — changing it requires a new build/redeploy. If it is left empty, the built app calls relative `/api/rooms` on the static host itself, which returns **404**.
- **SPA rewrite / fallback:** every route such as `/room/<roomId>` must serve `/index.html`, otherwise opening an invite link directly returns the host's 404 page. Vercel's Vite preset does **not** add this automatically; the checked-in `client/vercel.json` (and root `vercel.json`) rewrites app routes to `/index.html` while leaving `/api/*`, `/health`, `/ws`, and `/assets/*` untouched.

> Deploy the server first and set the client's `VITE_SERVER_URL` at the same time. Then set the server's `ALLOWED_ORIGINS` to the final client origin (for example `https://meeting.example.com`). If the client origin changes (preview deployments, custom domains), add that exact origin to `ALLOWED_ORIGINS` or WebSocket upgrades and CORS requests will be rejected.

Vercel setup checklist:

1. Deploy `server/` using one of the hosts above and confirm `https://<your-server-host>/health` returns `{"status":"ok"}`.
2. On the server host, set `ALLOWED_ORIGINS=https://<your-vercel-origin>` (for example `https://meeting-indol-omega.vercel.app`) and redeploy/restart it. Include custom domains or preview origins as a comma-separated list if needed; origins must be exact (`scheme://host[:port]`, no path, no trailing slash).
3. In the Vercel project → **Settings → Environment Variables**, add `VITE_SERVER_URL` = `https://<your-server-host>` for **Production** (and **Preview** if you use preview deployments). Do not put TURN credentials here; TURN env vars belong on the signaling server.
4. Redeploy the Vercel project: **Deployments → ⋯ → Redeploy** with the existing build cache disabled (or push a commit). `VITE_*` variables are baked into the bundle during the build, so an already-built deployment keeps calling the old URL until it is rebuilt.
5. Verify: `POST https://<your-vercel-origin>/api/...` is no longer used; the browser's Network tab shows `POST https://<your-server-host>/api/rooms` → `201` and a `wss://<your-server-host>/ws` connection. Opening `https://<your-vercel-origin>/room/<roomId>` directly returns the app HTML (`200`), not a 404.

Examples of the SPA fallback:

- **Vercel:** `client/vercel.json` (used when the project root directory is `client/`) and the root `vercel.json` (used when deploying from the repository root) contain the rewrite. They are applied automatically on deploy; no dashboard rewrite is needed.
- **Netlify:** add `client/public/_redirects` (copied into `dist/` by Vite):
  ```
  /*    /index.html   200
  ```
  or set the equivalent redirect in `netlify.toml`.
- **Cloudflare Pages:** build command `npm run build`, output directory `dist`. If the project has no top-level `404.html`, Pages treats it as a single-page app and serves `/index.html` for unknown paths; alternatively add the same `/* /index.html 200` rule via `_redirects`.

### 3. Post-deploy checklist

1. `https://<your-server-host>/health` returns `{"status":"ok"}`.
2. `https://<your-server-host>/api/ice-servers` returns STUN (and TURN, if configured) with `Cache-Control: no-store`.
3. Open the client over HTTPS, click **New meeting**, confirm the lobby preview shows your camera, and copy the invite link.
4. Open the invite link on a second device/network, join, and confirm both sides reach **Connected** with live video and two-way audio.
5. Toggle mute/camera on one side and confirm the other side updates; click **Leave** and confirm the remaining participant returns to the waiting room with a "left the meeting" notice.
6. Try a third visitor while the pair is connected — it should show **Meeting is full**.

## TURN setup

STUN alone works for most home and office networks, but symmetric NATs (common on cellular data and some corporate networks) can prevent a direct peer-to-peer path. In that case configure a TURN relay. The app does **not** provision TURN for you; bring your own credentials:

- a self-hosted [coturn](https://github.com/coturn/coturn) server, or
- a managed TURN service (for example Metered, Twilio Network Traversal, Xirsys, or similar).

Then set **all three** server variables and restart the server:

```bash
TURN_URLS=turn:turn.example.com:3478,turns:turn.example.com:5349
TURN_USERNAME=your-username
TURN_CREDENTIAL=your-credential
```

Notes:

- TURN is enabled only when `TURN_URLS`, `TURN_USERNAME`, and `TURN_CREDENTIAL` are all present; a partial configuration fails startup with a `Configuration error`.
- `TURN_URLS` entries must start with `turn:` or `turns:`. Prefer including a `turns:` endpoint on port `5349` for networks that block non-TLS traffic.
- Credentials stay in server environment variables and are returned to browsers at runtime through `GET /api/ice-servers` (never baked into the client bundle). Use dedicated TURN credentials and rotate them if your provider supports short-lived credentials.
- Verify the server now advertises TURN:
  ```bash
  curl https://<your-server-host>/api/ice-servers
  # {"iceServers":[{"urls":["stun:..."]},{"urls":["turn:..."],"username":"...","credential":"..."}]}
  ```
- To confirm a call actually uses the relay, open `chrome://webrtc-internals` (Chrome/Edge) or `about:webrtc` (Firefox) during a call and check that a selected candidate pair includes a `relay` candidate, or test from a cellular network that previously could not connect.

## Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| Lobby says camera/microphone were blocked, or the app is receive-only | The page is not in a secure context or permission was denied. Use `http://localhost` or HTTPS (not a plain-HTTP LAN IP such as `http://192.168.x.x`). Check the browser's site permissions and OS camera/mic privacy settings. The app intentionally falls back to audio-only or receive-only rather than failing. |
| Call stays on "Connecting…" or keeps showing "Reconnecting…" then "Connection lost" | A direct P2P path could not be established (symmetric NAT, firewall blocking UDP, restrictive corporate network). Configure TURN on the server (all three TURN variables) with a `turns:` endpoint, restart, and retry. Also make sure both browsers can reach `https://<server>/api/ice-servers` and the WebSocket upgrade to `/ws` succeeds (browser dev tools → Network → WS). |
| `POST /api/rooms` returns 404 on a hosted client (for example Vercel) | The client was built with `VITE_SERVER_URL` empty, so it requested `/api/rooms` from the static host, which has no backend. Deploy the signaling server, set `VITE_SERVER_URL` to its HTTPS origin in the client host's environment variables, redeploy the client, and add the client origin to the server's `ALLOWED_ORIGINS`. |
| Opening an invite link (`/room/<roomId>`) directly returns 404 | The static host has no SPA fallback. Vercel picks up `client/vercel.json` (root directory `client/`) or the root `vercel.json`; redeploy after these files are present. On Netlify/Cloudflare add the `_redirects` rule shown above. |
| Room page shows "Meeting not found" for a brand-new link | The room expired (empty rooms are removed after `ROOM_GRACE_MS`, default 10 minutes) or the server restarted/slept, which clears in-memory rooms. Create a new meeting. On free hosting tiers, cold starts/sleeps cause this — use an always-on instance for real use. |
| "Connection lost" right after opening a meeting on a hosted server | The free instance was cold-starting and dropped the WebSocket, or a proxy timed out the connection. Wait for the instance to wake, then use **Rejoin** or reload. Check the server logs and health endpoint. |
| First request or first join takes 30–60 seconds | The hosting platform put the server to sleep (cold start). The instance needs to boot before `/health`, REST, and WebSocket traffic respond. Use an always-on plan or keep the service warm. |
| WebSocket fails to connect, CORS errors in the console, or `/ws` returns `403` | `ALLOWED_ORIGINS` does not match the browser's exact origin. It must be scheme + host + optional port and include every deployed client origin (for example `https://meeting.example.com`). A missing or unlisted `Origin` is rejected with `403`; non-`/ws` upgrade paths return `404`. |
| WebSocket disconnects immediately behind your own reverse proxy | The proxy must forward upgrade headers for `/ws` (`proxy_http_version 1.1; proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade";`) and should allow long-lived connections. |
| Camera works locally but the deployed site cannot request it | The client is served over plain HTTP or through an insecure tunnel URL. WebRTC and `getUserMedia` require HTTPS (except `localhost`). |
| "Meeting is full" | Two participants are already connected. The cap is strictly two; wait for someone to leave or start a new meeting. The REST check is advisory; the WebSocket admission is authoritative. |
| `POST /api/rooms` returns `429 { "error": "rate-limited" }` | More than `ROOM_CREATE_LIMIT_PER_MINUTE` (default 60) rooms were created from your IP in the current one-minute window. Wait for the window to reset. |
| `POST /api/rooms` returns `503 { "error": "capacity" }` | The server is holding `MAX_ROOMS` (default 5000) rooms. Wait for empty rooms to expire or raise the limit. |
| Server exits immediately with `Configuration error: ...` | An environment variable is invalid (for example a non-numeric `PORT`, malformed `ALLOWED_ORIGINS`, or partial TURN configuration). Fix the value and restart. |
| E2E tests fail with "Executable doesn't exist" | Playwright's browser is not installed. Run `cd e2e && npx playwright install chromium` (add `--with-deps` on Linux). |
| `npm run dev` fails because port 5173 or 3001 is in use | Vite uses `strictPort` on 5173 and the server binds 3001 by default. Stop the other dev server/process, or start the server with a different `PORT` (and update the Vite proxy target if you change the server port). |
| Remote video shows "Tap to enable audio" | The browser's autoplay policy blocked audio playback. Clicking the button retries playback inside a user gesture. |
| Tiles are stacked or side by side unexpectedly | Tiles are side by side on wide/landscape viewports and stack in narrow portrait viewports (≤ 600 px or ≤ 820 px portrait). This is intentional for readability on phones. |

## Known limitations

- **Exactly two participants per room.** A third visitor gets "Meeting is full"; there is no group calling, waiting list, or host approval.
- **No accounts or authentication.** Anyone with the room link can join until both seats are taken. Display names are not unique or verified. There are no moderator controls (kick, mute others), no room passwords, and no lobby lock.
- **No chat, screen sharing, recording, scheduling, or billing.** These are out of scope.
- **Rooms are in memory on a single server instance.** Restarting or redeploying the server drops all rooms and calls. There is no horizontal scaling or multi-region presence sharing.
- **Signaling is not end-to-end encrypted.** Media is encrypted in transit between browsers via WebRTC (DTLS-SRTP), but signaling messages (SDP, ICE candidates, names, media-state flags) travel through the server over WSS. Always deploy behind HTTPS.
- **TURN is not provisioned automatically.** Without TURN credentials, calls across symmetric NATs or restrictive firewalls may fail to connect.
- **Device fallbacks are intentional.** If the camera is missing/denied, the app joins audio-only; if audio is also unavailable, it joins receive-only with a notice. In receive-only mode there is nothing to unmute or turn on, so those controls are disabled.
- **Automated browser coverage is Chromium-only.** The UI targets modern Chrome, Edge, Firefox, and Safari, but the Playwright suite runs on Chromium with fake media devices. Real-device Safari/iOS and Firefox behavior should be spot-checked manually.
- **Backgrounded mobile tabs** may pause camera/microphone capture or throttle timers depending on the OS/browser; there is no native mobile app.
- **Rate limiting trusts `X-Forwarded-For`** (first entry) when present, which suits typical hosting proxies. If you expose the server directly without a proxy that overwrites that header, clients could spoof it to evade the per-IP room-creation limit.

## Verification

### Automated checks (recorded 2026-12-28)

| Check | Command | Result |
|---|---|---|
| Server unit + integration tests | `npm --prefix server test` | 177 tests in 5 files passed |
| Client unit + component tests | `npm --prefix client test` | 341 tests in 20 files passed |
| Production builds | `npm run build` | Server `tsc` and client `tsc --noEmit && vite build` succeeded |
| End-to-end (Playwright, Chromium, fake media) | `npm run e2e` | 13 tests passed, 3 consecutive runs with no retries |
| Spec validation | `cd openspec && openspec validate "add-p2p-video-meetings" --strict` | Passed |
| Responsive/focus/overflow check | `e2e/tests/responsive.spec.ts` | 375×667 and 1440×900 passed: no horizontal overflow, visible keyboard focus ring, readable in-viewport controls, side-by-side vs stacked tiles |

### Manual real-world verification

**Status: not yet recorded.** This step requires deploying (or exposing both servers over an HTTPS tunnel) and opening the app on two real devices on different networks — one on cellular data — optionally with TURN credentials configured. Record the date, environment, and outcome below once performed.

Checklist:

- [ ] Two devices on different networks (one on cellular data) open the deployed client; one creates a meeting and the other joins from the invite link.
- [ ] Two-way audio and video work and remote video is live on both sides.
- [ ] Mute/unmute and camera off/on are reflected on the remote screen and the call stays connected.
- [ ] Refresh on one device returns the other to the waiting room; **Rejoin** reconnects the call.
- [ ] A third device sees "Meeting is full" while the pair stays connected.
- [ ] With TURN configured, a network that cannot connect peer-to-peer succeeds through a relay candidate (`relay` in `about:webrtc` / `chrome://webrtc-internals`).

| Date | Client URL / Server health URL | Environment (devices, networks, browser, TURN) | Outcome |
|---|---|---|---|
| _pending_ | | | |
