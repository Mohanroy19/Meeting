# Meeting — multi-party peer-to-peer video meetings with host controls

A Zoom/Meet-style web app: start a meeting, share the link, and talk over a live browser video call. **No accounts** and **no installs** for guests — they join from a link with a display name. Audio and video travel directly between browsers over WebRTC (DTLS-SRTP) in a full mesh; the server only handles room state, signaling, in-call chat, and moderation commands.

There is **no fixed participant cap by default**: the host, two guests, or more can all be in the same room. Full-mesh WebRTC upload cost grows with every added peer (each browser sends its media once per peer), so **"unlimited" means no application-level seat limit, not a scalability guarantee** — the app works best in small groups, and an SFU is out of scope. Operators who want a hard ceiling can set the optional `MAX_PARTICIPANTS` environment variable.

## Highlights

- **Guest by link** — the host clicks **New meeting**, copies the invite link, and guests join by entering a display name in the lobby.
- **Lobby preview** — muted, mirrored camera preview, device notices, and a display-name form (1–40 characters) before joining.
- **Group call view** — a responsive grid with your local tile plus every remote tile, role badges, camera-off placeholders with initials, muted indicators driven by signaled state, per-peer reconnecting notes, an aggregate status pill (Connecting / Connected / Reconnecting), and a connection-lost overlay with Retry / Leave only when every remote link is down.
- **Moderation and roles** — one host, optional co-hosts, and participants. Moderators can force-mute / ask to unmute, turn off a camera / ask to turn it on, block chat, remove (kick) a participant, lock the meeting, toggle the waiting room, admit or reject waiting visitors, disable chat globally, and (host only) Mute All and End Meeting for Everyone.
- **Waiting room** — optional approval step before a visitor is admitted; only hosts and co-hosts see the waiting list.
- **In-call chat** — plain-text messages visible to every admitted participant (including the sender), no history for late joiners; can be disabled globally or blocked per participant (blocked users stay read-only).
- **Resilient media** — graceful fallbacks to audio-only or receive-only when devices or permissions are missing; automatic per-peer ICE-restart recovery with a 15-second lost timer; "Rejoin" re-checks the room and returns to the lobby with the saved name.
- **Room safeguards** — server-issued host token, 10-minute grace period for empty rooms, `MAX_ROOMS` capacity cap, per-IP creation rate limit, 64 KiB signaling frame limit, and a WebSocket heartbeat that cleans up dead connections.
- **Accessible dark UI** — semantic roles and live regions, keyboard-visible focus rings, responsive layout (tiles side by side when there is room, stacked on narrow screens; side panels reflow to a single column).

## Roles, permissions, and moderation behavior

Roles are `host`, `co-host`, and `participant`. There is exactly one host whenever at least one participant is admitted.

- **Host token:** `POST /api/rooms` returns a random 128-bit `hostToken` once. The client stores it in `sessionStorage` under `meeting:hostToken:<roomId>` and sends it with `join`. A valid token is the only way to claim host, bypasses the lock and the waiting room (never the optional capacity cap), and stays valid for reclaiming host on a later join — even after the host leaves, is kicked, or the tab reloads in the same session. The token is never included in any server broadcast.
- **Host continuity:** when the host leaves or disconnects, the earliest-admitted co-host becomes host; if there is no co-host, the earliest-admitted participant does. If the room is admitted without a host, the earliest-admitted participant is promoted. When a valid token holder joins while another host exists, the newcomer becomes host and the previous host becomes a co-host.
- **Co-hosts** are granted or revoked by the host (`set-cohost`). A demoted previous host becomes a co-host.
- **Lock** rejects new non-host joins with `room-locked`; already-admitted participants and existing waiters are unaffected.
- **Waiting room** (off by default): while enabled, non-host joins wait on a "Waiting for the host to let you in" screen with only a muted preview and Leave. Moderators see them under "Waiting to join" and can Admit or Reject. Turning the waiting room off auto-admits everyone waiting in arrival order (regardless of lock); if the optional cap fills, the overflow is rejected as `room-full`.
- **Force mute** turns the target's microphone off and locks it: the target's toggle is disabled and labeled "Muted by host", and the server refuses re-enabling while locked. **Ask to unmute** clears the lock and shows the target a prompt naming the moderator; accepting turns the microphone on, dismissing keeps it off, and the unlocked user can then use their own toggle. **Turning off a participant's camera is different: it is not a lock** — the camera goes off for everyone, but only that user can turn it back on, and they may do so at any time with their own toggle (or by accepting an **Ask to turn on camera** prompt). A moderator can never turn someone else's camera on for them.
- **Chat** messages are 1–2000 characters after trimming. Global **Disable chat** locks every composer with an explanation; **Block chat** makes one participant read-only while still receiving messages. A block survives global chat toggles and role changes while the person stays in the room and resets when they leave or are kicked.
- **Remove (kick)** disconnects the target with "You were removed from the meeting" (no Rejoin) and notifies the others; it is **not** a ban, so the removed person can open the room link again under the room's current rules.
- **End meeting for everyone** (host only, behind a confirmation step) deletes the room immediately: every admitted participant and waiting visitor sees an ended screen naming the host, the host token is cleared, and the link shows "Meeting not found" afterwards.

| Action | Host | Co-host | Participant |
|---|---|---|---|
| Mute / ask unmute, camera off / ask camera on, block chat / unblock, remove — targeting another admitted participant | Any other participant, including co-hosts | Only `participant`-role targets (never the host, another co-host, or self) | No |
| Make / remove co-host, Mute all, End meeting for everyone | Yes | No | No |
| Lock / unlock, waiting room on/off, Admit / Reject, Disable / Enable chat | Yes | Yes | No |
| Send chat (when chat is enabled and not blocked), toggle own mic/camera unless locked, Leave | Yes | Yes | Yes |

The same matrix is enforced in the UI (controls are only rendered when allowed, via `client/src/call/permissions.ts`) and on the server for every command, so direct protocol attempts are rejected with `permission-denied`.

## Architecture

```
┌──────────────────┐        ┌──────────────────┐        ┌──────────────────┐
│ Browser A (React)│◀──────▶│ Browser B (React)│◀──────▶│ Browser C (React)│
│ CallSession      │  P2P   │ CallSession      │  P2P   │ CallSession      │
│ + per-peer links │  mesh  │ + per-peer links │        │ + per-peer links │
└───────┬──────────┘        └───────┬──────────┘        └───────┬──────────┘
        │ REST + WSS /ws (signaling, chat, moderation; no media) │
        └───────────────────────────┼───────────────────────────┘
                                    ▼
                    ┌─────────────────────────────────┐
                    │  Signaling server (Node.js)     │
                    │  REST API · in-memory rooms     │
                    │  WebSocket relay (no media)     │
                    └─────────────────────────────────┘
```

| Piece | Technology | Responsibility |
|---|---|---|
| `client/` | React 19, TypeScript, Vite, React Router, plain CSS | Landing page, room entry/lobby/waiting-approval/solo/call/ended screens, mesh call engine (`CallSession`, per-peer `PeerLink`, signaling client, media acquisition), moderation/chat/settings panels. |
| `server/` | Node.js, TypeScript, `ws`, `zod` | `POST /api/rooms`, `GET /api/rooms/:roomId`, `GET /api/ice-servers`, `GET /health`, and the `/ws` signaling server with roles, waiting room, moderation, chat, targeted relay, heartbeat, and cleanup. |
| `e2e/` | Playwright + Chromium (fake media devices) | End-to-end browser tests: smoke, two-party call, controls, reconnect/leave, multi-party mesh, moderation/roles, chat, waiting room, lock, kick, end meeting, protocol-level permission checks, optional-cap capacity, and responsive layout. |
| `openspec/` | OpenSpec | Capability specs, design decisions, and task tracking for the `add-p2p-video-meetings` change. |

**Call flow in one paragraph.** The host creates a room (`POST /api/rooms` → `roomId` + `hostToken`), then everyone opens `/room/<roomId>` and joins over WebSocket (`join`, with the stored token when present). The server assigns roles/admission and sends the newcomer a full `joined` snapshot (`self`, all admitted `participants`, `settings`, and `waiting` for moderators) and broadcasts `room-state` to the others. Each client keeps a `Map<peerId, PeerLink>` and creates one RTCPeerConnection per remote participant: for every pair, the participant with the lexicographically smaller participant id is the **initiator** (creates the offer), the other answers, and ICE candidates are trickled through the server. If a link drops, the initiator renegotiates with an ICE restart (or the answerer sends `restart-request`). Only signaling, chat, and moderation pass through the backend — media streams never do.

More detail lives in [`server/README.md`](server/README.md) (REST + WebSocket protocol, env vars, permission rules) and [`client/README.md`](client/README.md) (routes, client env vars, structure).

## Repository layout

```
.
├── package.json          convenience scripts (dev, build, test, e2e, install:all)
├── client/               React + Vite frontend (Vercel config included)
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

Open **http://localhost:5173**, click **New meeting**, and share the `/room/<roomId>` link. Open the link in a second (or third) browser window or private window to try a group call on one machine. All windows share the same camera device in that case; the E2E suite covers multi-party calls with separate fake devices.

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

### Trying a call without several physical devices

Open the meeting link in a normal window (host) and one or two private/incognito windows (guests), using different display names. A single webcam/microphone can be opened by multiple windows on the same machine; some operating systems or browsers may only allow one window to use the device at a time — if another window falls back to receive-only, that is the documented device fallback working as designed.

The Playwright suite (`npm run e2e`) exercises two- and three-party flows headlessly with Chromium's fake media devices.

## Environment variables

Server and client configuration are documented in their own READMEs and `.env.example` files. Copy the example to `.env` in each package (or set the variables in your shell / hosting dashboard).

### Server (`server/.env.example`)

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3001` | HTTP + WebSocket listening port (`0` picks a free port). |
| `ALLOWED_ORIGINS` | `http://localhost:5173` | Comma-separated exact browser origins allowed for CORS and WebSocket upgrades. |
| `ROOM_GRACE_MS` | `600000` | How long an empty room (zero admitted participants) stays joinable (10 minutes). Rooms with admitted participants never expire; waiters do not keep a room alive. |
| `MAX_ROOMS` | `5000` | Maximum number of rooms held in memory; further creation returns `503 { "error": "capacity" }`. |
| `ROOM_CREATE_LIMIT_PER_MINUTE` | `60` | Per-IP room creation limit (fixed one-minute window); returns `429 { "error": "rate-limited" }`. |
| `MAX_PARTICIPANTS` | unset (unlimited) | Optional admitted-participant cap per room. Unset, empty, or `0` = no fixed cap. Otherwise an integer from `2` to `10000`. Applies to every join, including host-token holders; the waiting list has no cap. |
| `STUN_URLS` | `stun:stun.l.google.com:19302` | Comma-separated STUN URLs handed to browsers. |
| `TURN_URLS` | unset | Comma-separated TURN URLs (`turn:`/`turns:`). Must be set together with the two credentials below. |
| `TURN_USERNAME` | unset | TURN credential username. |
| `TURN_CREDENTIAL` | unset | TURN credential password. |
| `PUBLIC_TURN_FALLBACK` | `1` | Advertise a free public TURN relay (Metered openrelay) when no TURN is configured, so symmetric-NAT/mobile participants can relay. Set `0` to disable; a configured TURN relay always wins. Best-effort public service — configure your own TURN for reliability. |

Invalid values stop the server at startup with a `Configuration error: …` message. Partial TURN configuration (any one of `TURN_URLS`, `TURN_USERNAME`, `TURN_CREDENTIAL` without the others) is a startup error.

When `MAX_PARTICIPANTS` is reached, the room check reports `full: true` with `maxParticipants`, and joins/admissions are rejected with `room-full` (the visitor sees "Meeting is full" while the admitted call keeps running).

### Client (`client/.env.example`)

| Variable | Default | Purpose |
|---|---|---|
| `VITE_SERVER_URL` | empty | Public origin of the signaling server, e.g. `https://meeting-signal.onrender.com`. Empty = same-origin (REST via relative `/api/...`, WebSocket via `ws(s)://<page host>/ws`). Vite inlines this at **build time**, so rebuild/redeploy after changing it. Never put TURN credentials here. On Vercel you may leave this empty and use the `/api` proxy below instead. |
| `VITE_WS_SERVER_URL` | empty | Signaling WebSocket origin for production builds. On Vercel, REST is proxied same-origin by the `/api` function, but Vercel rewrites do **not** proxy WebSocket upgrades (verified: handshake 404), so browsers connect directly to the signaling server: set this to the deployed signaling origin and leave `VITE_SERVER_URL` empty. Falls back to `VITE_SERVER_URL` when unset. |
| `SIGNALING_SERVER_URL` (Vercel runtime env) | unset | Target of the `/api/[...path]` Vercel proxy functions. Set it (Production and Preview) to the deployed signaling server origin, e.g. `https://meeting-signal.onrender.com`. Without it `/api/*` returns JSON `500 api-proxy-not-configured` instead of the host's HTML 404. Verify with `npm run smoke:api -- <deployed-url>`. |
| `VITE_APP_NAME` | `Meeting` | Product name shown in the header/brand link. |

## Testing

| Command | What it runs |
|---|---|
| `npm test` | Server and client unit/integration suites (`npm --prefix server test && npm --prefix client test`). |
| `npm --prefix server test` | Server Vitest suite: config, protocol schemas, room registry, HTTP/REST, WebSocket signaling integration tests. |
| `npm --prefix client test` | Client Vitest + Testing Library suite: helpers, permissions matrix, mesh call engine, moderation/chat/waiting components, room integration tests. |
| `npm run build` | Production builds for both packages (server `tsc`, client `tsc --noEmit && vite build`). |
| `npm run e2e` | Playwright end-to-end suite (`npm --prefix e2e test`), both the default and optional-cap projects. |
| `npm --prefix e2e run test:cap` | Only the optional-cap project (`capacity-cap.spec.ts`). |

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

- Playwright starts two complete client/server pairs itself:
  - **Default project `chromium`:** server on `:3001` with `MAX_PARTICIPANTS` explicitly empty (unlimited default) and `ALLOWED_ORIGINS=http://localhost:5173`; Vite dev server on `:5173` with `VITE_SERVER_URL` empty (same-origin proxy to `:3001`).
  - **Optional-cap project `chromium-cap`** (only `capacity-cap.spec.ts`): a second server on `:3002` compiled to `server/dist/cap` with `MAX_PARTICIPANTS=3` and `ALLOWED_ORIGINS=http://localhost:5174`; a second Vite dev server on `:5174` (started with `--bypass-lock` because Vite 8 locks one dev server per project) with `VITE_SERVER_URL=http://localhost:3002` so the browser talks to the capped server directly.
- Locally an already-running dev server is reused (`reuseExistingServer: !CI`); in CI fresh servers are always started. Restart any old `npm run dev` you have running before relying on the E2E run, because the reused server keeps its old configuration.
- Chromium launches with `--use-fake-device-for-media-stream`, `--use-fake-ui-for-media-stream`, and `--autoplay-policy=no-user-gesture-required`, so real WebRTC calls run headlessly with synthetic camera video/audio.
- `e2e/fixtures.ts` grants camera/microphone permissions to every isolated browser context (for the active project's `baseURL`) and exposes an `openParticipant({ viewport? })` fixture for multi-party scenarios.
- Each test drives two to four browser pages with real WebRTC video, so the config caps local workers at 3 (`1` in CI) to keep fake-device encoding from starving ICE/DTLS.

| Spec | Covers |
|---|---|
| `e2e/tests/smoke.spec.ts` | Landing page loads with primary actions; `/health` responds through the app origin. |
| `e2e/tests/two-party-call.spec.ts` | Host creates a meeting, guest joins from the invite link; both reach "Connected", see both tiles, and remote video decodes with advancing `currentTime` (both join orders). |
| `e2e/tests/controls.spec.ts` | Mute/unmute and camera off/on are reflected on the remote tile, button `aria-pressed` flips, and the call stays connected (guest and host toggles). |
| `e2e/tests/capacity-resilience.spec.ts` | Guest reload → host solo room + "left the meeting" notice → guest rejoins; guest leaves → ended screen → Rejoin reconnects; unknown room shows "Meeting not found" (from a direct URL or pasted on the landing page). |
| `e2e/tests/mesh.spec.ts` | Unlimited default: host plus two guests are all admitted with no cap configured; each sees live video from the other two, sees all three in the participant list, and no "Meeting is full" appears. |
| `e2e/tests/moderation.spec.ts` | Regular participant sees no moderation/settings controls; host force-mute → guest toggle disabled + "Muted by host" + muted indicators → ask-to-unmute accept restores audio / dismiss stays muted; camera off → placeholder → ask-camera-on accept/dismiss; promote/demote co-host badges and panel visibility; co-host blocks/unblocks chat, mutes and kicks a regular participant but cannot target the host/self or see host-only controls; host-only Mute all mutes and locks everyone else including co-hosts while the host stays unmuted. |
| `e2e/tests/chat.spec.ts` | Messages appear for sender and receiver as plain text; global disable locks all composers with an explanation and keeps history readable, re-enable restores sending; blocking a guest makes them read-only while still receiving messages, unblock restores sending. |
| `e2e/tests/waiting-room.spec.ts` | Host enables the waiting room, a guest waits on the approval screen (preview + Leave only), is admitted, another is rejected and sees the declined screen with no Rejoin; a co-host can admit one waiter and reject another; disabling the waiting room auto-admits waiting visitors. |
| `e2e/tests/lock.spec.ts` | Locked room turns away new visitors and lobby joins with "Meeting is locked", keeps the existing call connected and video flowing, and allows joining again after unlock. |
| `e2e/tests/kick.spec.ts` | Host removes a participant, who sees "You were removed from the meeting" naming the moderator and no Rejoin; the others stay connected; the removed user can rejoin under room rules (not a ban). |
| `e2e/tests/end-meeting.spec.ts` | Host confirms End meeting for everyone; host, admitted guest, and waiting guest all see the attributed ended screen with no Rejoin; the host token is cleared; REST lookup is 404 and later visits show "Meeting not found". |
| `e2e/tests/protocol.spec.ts` | Raw WebSocket probes against the default server: participant and co-host direct commands outside the permission matrix are rejected with `permission-denied`, and chat while disabled is rejected with `chat-disabled`. |
| `e2e/tests/capacity-cap.spec.ts` | Optional-cap project (`MAX_PARTICIPANTS=3`): the fourth visitor sees "Meeting is full" (both at the room check and when losing a lobby race), while the three admitted participants stay connected; REST reports `full: true, maxParticipants: 3`. |
| `e2e/tests/responsive.spec.ts` | At 375×667 and 1440×900 across landing, lobby, solo room, and two-party call: no horizontal overflow, visible keyboard focus indicator, readable in-viewport controls, side panels within the viewport, tiles side by side on desktop / stacked in portrait. |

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
- **Single instance only:** rooms, participants, host tokens, waiting lists, chat, rate limits, and heartbeats are in memory. Do **not** enable autoscaling / multiple replicas; a second instance would not share rooms, and a restart drops all active rooms (participants see "Connection lost" and a later join attempt shows "Meeting not found"). Keep the service at one instance and, ideally, always-on.
- **HTTPS:** terminate TLS at the platform (Render/Railway/Fly do this by default). The client derives `wss://` automatically from an `https://` `VITE_SERVER_URL`. The server trusts the first `X-Forwarded-For` entry for per-IP room-creation rate limiting, which matches these proxies.

Environment variables to set on the host:

| Variable | Value |
|---|---|
| `ALLOWED_ORIGINS` | Exact public origin of the deployed client, e.g. `https://meeting.example.com` (comma-separate multiple origins; no path). |
| `PORT` | Usually injected by the platform; the server defaults to `3001` if unset. |
| `MAX_PARTICIPANTS` | Optional hard cap on admitted participants per room (integer `2`–`10000`); leave unset or `0` for no fixed cap. |
| `STUN_URLS` | Optional; defaults to `stun:stun.l.google.com:19302`. |
| `ROOM_GRACE_MS`, `MAX_ROOMS`, `ROOM_CREATE_LIMIT_PER_MINUTE` | Optional; defaults `600000`, `5000`, `60`. |
| `TURN_URLS`, `TURN_USERNAME`, `TURN_CREDENTIAL` | Optional; set all three to enable TURN (see below). |

Platform notes:

- **Render:** New → Web Service → connect the repo → root directory `server`, build `npm install && npm run build`, start `npm start`, health check path `/health`. WebSockets and HTTPS work on the default `onrender.com` domain. Use an always-on instance type (free instances sleep — see Troubleshooting).
- **Railway:** New Project → deploy from repo → set the service root directory to `server`; Railway detects the npm build/start (`npm run build`, `npm start`), provides `PORT`, and supports WebSockets. Generate a public domain, then set `ALLOWED_ORIGINS` to the client origin and redeploy if needed.
- **Fly.io:** deploy a single machine from `server/` (build with `npm run build`, run `npm start`, listening on your configured `PORT`/internal port, e.g. `3001`), expose it over HTTPS on port 443, and keep one machine (`fly scale count 1`). Set secrets with `fly secrets set ALLOWED_ORIGINS=https://meeting.example.com` (and TURN/`MAX_PARTICIPANTS` variables if used).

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
2. On the server host, set `ALLOWED_ORIGINS=https://<your-vercel-origin>` (for example `https://meeting-indigo-omega.vercel.app`) and redeploy/restart it. Include custom domains or preview origins as a comma-separated list if needed; origins must be exact (`scheme://host[:port]`, no path, no trailing slash).
3. In the Vercel project → **Settings → Environment Variables**, choose one wiring: **(a) Same-origin proxy (recommended on Vercel):** set `SIGNALING_SERVER_URL` = `https://<your-server-host>` for **Production** and **Preview** (the `/api/[...path]` functions forward REST there), leave `VITE_SERVER_URL` empty, and set `VITE_WS_SERVER_URL` = `https://<your-server-host>` so WebSockets connect directly. **(b) Direct:** set `VITE_SERVER_URL` = `https://<your-server-host>` (REST + WS both cross-origin; server `ALLOWED_ORIGINS` from step 2 is required). Do not put TURN credentials or moderator secrets here; TURN env vars belong on the signaling server.
4. Redeploy the Vercel project: **Deployments → ⋯ → Redeploy** with the existing build cache disabled (or push a commit). `VITE_*` variables are baked into the bundle during the build, so an already-built deployment keeps calling the old URL until it is rebuilt. If the production URL returns *"The deployment could not be found on Vercel"*, there is no live deployment right now: create/relink the Vercel project to this GitHub repository (`main` branch) and redeploy with the variables above, then use the project's new production URL as `<your-vercel-origin>` in step 2.
5. Verify with `npm run smoke:api -- https://<your-vercel-origin>` (room create + lookup + JSON 404 must pass). With wiring (a), the browser's Network tab shows same-origin `POST /api/rooms` → `201` and a `wss://<your-server-host>/ws` connection; with wiring (b) both go to the server host. Opening `https://<your-vercel-origin>/room/<roomId>` directly returns the app HTML (`200`), not a 404. Copy the invite link from the lobby — it must start with `https://<your-vercel-origin>` (invite links always use the current page origin, never a hard-coded `http://localhost:5173`).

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
4. Open the invite link on a second and third device/network, join, and confirm everyone reaches **Connected** with live video from every other participant and two-way audio.
5. Open DevTools → Application → Session Storage on the host: `meeting:hostToken:<roomId>` is present. Clear it and rejoin (or join from another browser with the link): the newcomer is not host; reload the original tab without clearing it and join: the host role is reclaimed (any previous host becomes a co-host).
6. As host, open the Participants panel and exercise moderation: mute a guest (their toggle disables and shows "Muted by host"), ask them to unmute, turn off their camera, promote them to co-host and back, block/unblock their chat, and use **Mute all**. Lock the meeting and confirm a new visitor sees "Meeting is locked"; unlock it again.
7. Turn on the waiting room, join from another browser, and confirm the visitor waits until admitted; reject another visitor and confirm the declined screen. Disable the waiting room and confirm any waiter is admitted automatically.
8. Send chat messages from two sides; disable chat globally and confirm both composers lock; re-enable it.
9. Remove (kick) a guest and confirm they see "You were removed from the meeting" with no Rejoin while the others stay connected; confirm they can rejoin from the link afterwards.
10. Click **End meeting for everyone** → **End for everyone** and confirm every admitted participant and waiting visitor sees the host-attributed ended screen; the room link then shows "Meeting not found". If you deployed with `MAX_PARTICIPANTS`, confirm the next visitor beyond the cap sees "Meeting is full" while the call keeps running.

## TURN setup

STUN alone works for most home and office networks, but symmetric NATs (common on cellular data and some corporate networks) can prevent a direct peer-to-peer path. With a group call, every pair of participants needs a working path; configure TURN before relying on larger calls across restrictive networks. The app does **not** provision TURN for you; bring your own credentials:

- a self-hosted [coturn](https://github.com/coturn/coturn) server, or
- a managed TURN service (for example Metered, Twilio Network Traversal, Xirsys, or similar).

Then set **all three** server variables and restart the server:

```bash
TURN_URLS=turn:turn.example.com:3478,turns:turn.example.com:5349
TURN_USERNAME=your-username
TURN_CREDENTIAL=your-credential
```

Notes:

- TURN is enabled only when `TURN_URLS`, `TURN_USERNAME`, and `TURN_CREDENTIAL` are all present; a partial configuration fails startup with a `Configuration error`. When no TURN relay is configured, the server advertises Metered's free public openrelay TURN as a fallback (disable with `PUBLIC_TURN_FALLBACK=0`); it is best-effort public infrastructure and a configured relay always takes precedence over it.
- `TURN_URLS` entries must start with `turn:` or `turns:`. Prefer including a `turns:` endpoint on port `5349` for networks that block non-TLS traffic.
- Credentials stay in server environment variables and are returned to browsers at runtime through `GET /api/ice-servers` (never baked into the client bundle). Use dedicated TURN credentials and rotate them if your provider supports short-lived credentials.
- Verify the server now advertises TURN:
  ```bash
  curl https://<your-server-host>/api/ice-servers
  # {"iceServers":[{"urls":["stun:..."]},{"urls":["turn:..."],"username":"...","credential":"..."}]}
  ```
- To confirm a call actually uses the relay, open `chrome://webrtc-internals` (Chrome/Edge) or `about:webrtc` (Firefox) during a call and check that a selected candidate pair includes a `relay` candidate, or test from a cellular network that previously could not connect.

## Cross-network connectivity check

When the app works on one network but not another (different Wi-Fi, mobile data, captive portal, ISP filtering), work through this list in order:

1. **Required environment variables** (full tables in [Environment variables](#environment-variables) above): on Vercel set `SIGNALING_SERVER_URL` (REST proxy target) and `VITE_WS_SERVER_URL` (direct WebSocket origin), leaving `VITE_SERVER_URL` empty — or set `VITE_SERVER_URL` alone for the direct wiring. On the signaling server set `ALLOWED_ORIGINS` to the exact frontend origin; to also allow Vercel preview deployments add the opt-in pattern `https://*.vercel.app` (trusts every subdomain of `vercel.app` — only if previews must call the server directly).
2. **Open the debug panel:** append `?debug=1` to the app URL (for example `https://meeting-yne6.vercel.app/?debug=1`; in local development the panel is always shown). It displays the resolved API base and WebSocket URL, any configuration error, and runs an HTTP probe (`GET /api/ice-servers`) plus a WebSocket probe — hit **Run check** after changing networks.
3. **Test on two distinct networks:** first on your home/office Wi-Fi (baseline: HTTP probe `HTTP 200`, WebSocket probe `connected`), then on a mobile hotspot or a different Wi-Fi. Compare the panel results:
   - *Configuration shows an `Invalid VITE_…` error* → fix the named env var on Vercel and redeploy (values are baked in at build time).
   - *HTTP probe fails but the same URL works in a desktop browser* → the network blocks the API host/port; try the other wiring (same-origin proxy vs direct) or a different network.
   - *HTTP probe passes but WebSocket probe stays `reconnecting`/`failed`* → check `VITE_WS_SERVER_URL` points at the signaling server (not the Vercel host — Vercel cannot proxy WebSocket upgrades) and that the exact browser origin is in the server's `ALLOWED_ORIGINS`.
   - *Both probes pass but a peer tile shows "Reconnecting…" with video frozen* → signaling is healthy; that is the media path (NAT/TURN), not this checklist — see [TURN setup](#turn-setup) (own relay via `TURN_*` or `METERED_TURN_*`).

There is no analytics/Sentry in the client, so ad-blocker or content-filter `ERR_BLOCKED_BY_CLIENT` noise never blocks room creation or joining; if a browser extension blocks requests, the debug panel's HTTP/WS probes show the real first-party failure instead.

## Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| Lobby says camera/microphone were blocked, or the app is receive-only | The page is not in a secure context or permission was denied. Use `http://localhost` or HTTPS (not a plain-HTTP LAN IP such as `http://192.168.x.x`). Check the browser's site permissions and OS camera/mic privacy settings. The app intentionally falls back to audio-only or receive-only rather than failing. |
| Call stays on "Connecting…" or keeps showing "Reconnecting…" then "Connection lost" | A direct P2P path could not be established (symmetric NAT, firewall blocking UDP, restrictive corporate network). Configure TURN on the server (all three TURN variables) with a `turns:` endpoint, restart, and retry. Also make sure both browsers can reach `https://<server>/api/ice-servers` and the WebSocket upgrade to `/ws` succeeds (browser dev tools → Network → WS). In a group, check whether only one peer's tile is reconnecting — each pair has its own connection. |
| `POST /api/rooms` returns 404 on a hosted client (for example Vercel) | Either `VITE_SERVER_URL` is empty **and** the `/api` proxy is not configured, or the proxy target server is down. Diagnose with `npm run smoke:api -- https://<your-deployed-url>` (it distinguishes HTML 404 from JSON errors). Fix: deploy the signaling server; on Vercel set `SIGNALING_SERVER_URL=https://<server-host>` (proxy for REST) and build with `VITE_WS_SERVER_URL=https://<server-host>` while leaving `VITE_SERVER_URL` empty — or set `VITE_SERVER_URL` to the server origin and skip the proxy. Redeploy after changing build-time vars, and add the client origin to the server's `ALLOWED_ORIGINS`. |
| Opening an invite link (`/room/<roomId>`) directly returns 404 | The static host has no SPA fallback. Vercel picks up `client/vercel.json` (root directory `client/`) or the root `vercel.json`; redeploy after these files are present. On Netlify/Cloudflare add the `_redirects` rule shown above. |
| Room page shows "Meeting not found" for a brand-new link | The room expired (empty rooms are removed after `ROOM_GRACE_MS`, default 10 minutes) or was ended by the host, or the server restarted/slept, which clears in-memory rooms. Create a new meeting. On free hosting tiers, cold starts/sleeps cause this — use an always-on instance for real use. |
| "Connection lost" right after opening a meeting on a hosted server | The free instance was cold-starting and dropped the WebSocket, or a proxy timed out the connection. Wait for the instance to wake, then use **Rejoin** or reload. Check the server logs and health endpoint. |
| First request or first join takes 30–60 seconds | The hosting platform put the server to sleep (cold start). The instance needs to boot before `/health`, REST, and WebSocket traffic respond. Use an always-on plan or keep the service warm. |
| WebSocket fails to connect, CORS errors in the console, or `/ws` returns `403` | `ALLOWED_ORIGINS` does not match the browser's exact origin. It must be scheme + host + optional port and include every deployed client origin (for example `https://meeting.example.com`). A missing or unlisted `Origin` is rejected with `403`; non-`/ws` upgrade paths return `404`. |
| WebSocket disconnects immediately behind your own reverse proxy | The proxy must forward upgrade headers for `/ws` (`proxy_http_version 1.1; proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade";`) and should allow long-lived connections. |
| Repeated `wss://<server-host>/ws` failures, then "Connection lost" | The client retries a failing initial connection with bounded backoff (~55s total, sized to outlast a free-tier cold start, then stops and shows Connection lost — no infinite loop), and REST calls likewise retry network/502/504 failures for ~25s of delays before surfacing an error. Check: (1) backend `/health` reachable from the internet, (2) the server hostname resolves on your network/DNS (`nslookup <host>`; some ISP resolvers fail on `*.up.railway.app` — if public DNS like 1.1.1.1 resolves it, move the backend to a host whose domain resolves reliably for your users, e.g. Render `*.onrender.com`, then update `SIGNALING_SERVER_URL` + `VITE_WS_SERVER_URL` and redeploy), (3) `ALLOWED_ORIGINS` includes the exact frontend origin. Note Vercel rewrites cannot proxy `/ws` upgrades (handshake 404), so the browser must reach the signaling host directly for WebSockets. |
| Camera works locally but the deployed site cannot request it | The client is served over plain HTTP or through an insecure tunnel URL. WebRTC and `getUserMedia` require HTTPS (except `localhost`). |
| I created a meeting, closed the tab, and rejoined as a normal participant instead of host | The host token lives in that tab's `sessionStorage`; a new tab/browser has no token. Open the original tab (or rejoin from it before closing) to reclaim host. Anyone with the link can join while the room is open, so share links deliberately. |
| A guest became host | They were the first person admitted to the empty room. When the token holder joins, they take over as host and the previous host becomes a co-host. |
| "Meeting is full" | Only happens when the operator set `MAX_PARTICIPANTS`. The configured number of participants are already admitted (waiting visitors are not counted). Wait for someone to leave, or raise/unset `MAX_PARTICIPANTS` on the server. With no cap configured, joins are never rejected as full. |
| A muted participant cannot unmute themselves | A moderator force-muted them: the control is disabled and labeled "Muted by host" until a host/co-host uses **Ask … to unmute** (or **Mute all** is followed by per-person asks). This is intentional. |
| Chat composer is disabled | Either a host/co-host disabled chat for everyone ("Chat is disabled by a host or co-host.") or a moderator blocked that participant ("Your chat is blocked by a moderator. You can still read messages (read-only)."). Messages remain readable in both cases. |
| A locked-out visitor sees "Meeting is locked" | A host/co-host locked the room. Unlock it in Meeting settings; the visitor can then reload the room link. A valid host token bypasses the lock. |
| A new visitor sees "Waiting for the host to let you in" | The waiting room is enabled. A host or co-host must admit them; turning the waiting room off admits everyone waiting. |
| After a kick, the removed person can still rejoin from the link | That is by design: removing someone is not a ban. Lock the meeting (or use the waiting room and reject them) if they should not rejoin. |
| `POST /api/rooms` returns `429 { "error": "rate-limited" }` | More than `ROOM_CREATE_LIMIT_PER_MINUTE` (default 60) rooms were created from your IP in the current one-minute window. Wait for the window to reset. |
| `POST /api/rooms` returns `503 { "error": "capacity" }` | The server is holding `MAX_ROOMS` (default 5000) rooms. Wait for empty rooms to expire or raise the limit. |
| Server exits immediately with `Configuration error: ...` | An environment variable is invalid (for example a non-numeric `PORT`, malformed `ALLOWED_ORIGINS`, `MAX_PARTICIPANTS` outside `0` or `2`–`10000`, or partial TURN configuration). Fix the value and restart. |
| E2E tests fail with "Executable doesn't exist" | Playwright's browser is not installed. Run `cd e2e && npx playwright install chromium` (add `--with-deps` on Linux). |
| E2E tests time out on video or behave oddly on a busy machine | Each test runs several Chromium pages with real WebRTC video. The config already limits workers to 3; close other heavy browsers/processes. If you had `npm run dev` running, Playwright reuses it locally, so restart it after server changes or stop it before the run so Playwright starts a fresh configured server. |
| `npm run dev` fails because port 5173 or 3001 is in use | Vite uses `strictPort` on 5173 and the server binds 3001 by default. Stop the other dev server/process, or start the server with a different `PORT` (and update the Vite proxy target if you change the server port). |
| Remote video shows "Tap to enable audio" | The browser's autoplay policy blocked audio playback. Clicking the button retries playback inside a user gesture. |
| Tiles are arranged differently than expected on a phone | The call grid uses `auto-fit` tiles (about 17rem minimum) so two tiles sit side by side when the main column is wide enough and stack on narrow screens; at ≤600 px the grid is one column and the side panels stack below the call. This is intentional for readability on phones. |

## Known limitations

- **Full mesh does not scale arbitrarily.** "Unlimited" means there is no application-level seat limit by default; every participant encodes/uploads one stream per peer and decodes every remote stream, so bandwidth, CPU, and the number of WebRTC connections grow with group size. Small groups (roughly 2–6 people on typical devices/networks) are the practical target. An SFU is **out of scope**; use an SFU-based service for large meetings. Operators can set `MAX_PARTICIPANTS` as a ceiling.
- **No accounts or persistent identity.** Guests join by display name (not unique or verified) and anyone with the room link can join under the room's rules (lock, waiting room, optional cap permitting). The host token is a bearer secret stored in the browser tab's `sessionStorage`; anyone who obtains that token (or uses that tab) can claim host. First guest admitted to an empty room temporarily becomes host until a token holder joins.
- **No persistent bans.** Removing a participant ends their session but does not block them from rejoining from the link. Use the lock or the waiting room to control admission.
- **Chat is in-call only.** Messages are broadcast live to admitted participants, are not stored, and are not visible to late joiners; there is no direct messaging, file sharing, or history.
- **Rooms are in memory on a single server instance.** Restarting or redeploying the server drops all rooms, host tokens, waiting lists, and chat. There is no horizontal scaling or multi-region presence sharing.
- **Signaling is not end-to-end encrypted.** Media is encrypted in transit between browsers via WebRTC (DTLS-SRTP), but signaling and moderation/chat messages (SDP, ICE candidates, names, media-state flags, chat text) travel through the server over WSS and are visible to the server. Always deploy behind HTTPS/WSS.
- **TURN is not provisioned automatically.** Without TURN credentials, calls across symmetric NATs or restrictive firewalls may fail to connect — in a mesh, one failed pair degrades that pair's link while other links may stay up.
- **Device fallbacks are intentional.** If the camera is missing/denied, the app joins audio-only; if audio is also unavailable, it joins receive-only with a notice. The Start video / Unmute controls stay enabled in those modes: clicking one acquires the device on demand mid-call and renegotiates with every peer (with a notice if it still cannot be started, e.g. the camera is in use by another window/app on the same machine).
- **Automated browser coverage is Chromium-only.** The UI targets modern Chrome, Edge, Firefox, and Safari, but the Playwright suite runs on Chromium with fake media devices. Real-device Safari/iOS and Firefox behavior should be spot-checked manually.
- **Backgrounded mobile tabs** may pause camera/microphone capture or throttle timers depending on the OS/browser; there is no native mobile app.
- **Rate limiting trusts `X-Forwarded-For`** (first entry) when present, which suits typical hosting proxies. If you expose the server directly without a proxy that overwrites that header, clients could spoof it to evade the per-IP room-creation limit.

## Verification

### Automated checks (recorded 2026-12-29)

| Check | Command | Result |
|---|---|---|
| Server unit + integration tests | `npm --prefix server test` | 353 tests in 6 files passed |
| Client unit + component tests | `npm --prefix client test` | 536 tests in 29 files passed |
| Production builds | `npm run build` | Server `tsc` and client `tsc --noEmit && vite build` succeeded |
| End-to-end (Playwright, Chromium, fake media, 3 workers, no retries) | `npm run e2e` | 30 tests in 14 files passed (28 default unlimited + 2 optional-cap), 3 consecutive green runs |
| Spec validation | `cd openspec && openspec validate "add-p2p-video-meetings" --strict` | Passed |
| Responsive/focus/overflow check | `e2e/tests/responsive.spec.ts` | 375×667 and 1440×900 passed: no horizontal overflow, visible keyboard focus ring, readable in-viewport controls, side panels within viewport, side-by-side vs stacked tiles |
| Production deployment smoke (2026-12-30) | `npm run smoke:api -- https://meeting-yne6.vercel.app` | Passed: `POST /api/rooms` 201 via the `/api` proxy to the Railway signaling server, room lookup 200, unknown room JSON 404; two-browser (Playwright, fake media) join on the production origin reached Connected with live video on both sides |

**Production deployment (2026-12-30):** frontend https://meeting-yne6.vercel.app (Vercel; `SIGNALING_SERVER_URL` + `VITE_WS_SERVER_URL` set for Production/Preview, `VITE_SERVER_URL` empty), signaling server https://meeting-2-70cv.onrender.com (Render free web service `Meeting-2`, root directory `server`, single instance, `ALLOWED_ORIGINS=https://meeting-yne6.vercel.app`). The free instance spins down when idle, so the first visit after inactivity can take ~50s to wake (the client retries briefly, then shows Connection lost — click Rejoin once it's awake). The earlier Railway backend (`*.up.railway.app`) was retired because some networks' DNS cannot resolve that domain at all; `onrender.com` resolves reliably.

### Manual real-world verification

**Status: not yet recorded.** This step requires deploying (or exposing both servers over an HTTPS tunnel) and opening the app on three or more real devices on different networks — at least one on cellular data — optionally with TURN credentials configured. Record the date, environment, and outcome below once performed.

Checklist:

- [ ] Three or more devices on different networks (at least one on cellular data) open the deployed client; one creates a meeting and the others join from the invite link with display names.
- [ ] Every participant sees live video from every other participant and multi-party audio works in both directions.
- [ ] Mute/unmute and camera off/on are reflected on every other participant's screen and the call stays connected.
- [ ] Host force-mutes a guest: the guest's toggle disables with "Muted by host" and the muted indicator appears; **Ask … to unmute** prompts the guest, accept restores audio, dismiss keeps them muted.
- [ ] Host turns off a guest's camera: placeholders appear; **Ask … to turn on camera** prompt accept restores video, dismiss keeps it off.
- [ ] Host promotes a guest to co-host and demotes them: role badges and moderator controls update on all devices. As co-host, they can mute/camera-off/block chat/kick a regular participant and lock/toggle chat/waiting room, but cannot target the host or use Mute all / End meeting.
- [ ] **Mute all** (host) mutes and locks every other participant including co-hosts while the host stays unmuted.
- [ ] Chat: messages appear on all devices including the sender; disabling chat locks every composer; blocking one guest makes them read-only while they still receive messages; unblocking restores sending.
- [ ] Waiting room: host enables it; new guests wait until a host or co-host admits them; a rejected guest sees the declined screen without Rejoin; disabling the waiting room auto-admits anyone waiting.
- [ ] Lock meeting: a new visitor sees "Meeting is locked" while the existing call stays connected; unlocking lets them join.
- [ ] Remove (kick): the removed guest sees "You were removed from the meeting" naming the moderator, with no Rejoin, while the others stay connected; the removed user can rejoin from the link afterwards.
- [ ] End meeting for everyone: the host confirms; every admitted participant and waiting visitor sees the host-attributed ended screen; the link then shows "Meeting not found".
- [ ] Refresh on one device returns the others to the app with a "left the meeting" notice; **Rejoin** reconnects. The host reclaims host on rejoin while the tab's token survives, and the previous host becomes a co-host.
- [ ] With `MAX_PARTICIPANTS` configured (if used), one more visitor than the cap sees "Meeting is full" while the admitted call stays connected.
- [ ] With TURN configured, a network that cannot connect peer-to-peer succeeds through a relay candidate (`relay` in `about:webrtc` / `chrome://webrtc-internals`).

| Date | Client URL / Server health URL | Environment (devices, networks, browser, TURN, MAX_PARTICIPANTS) | Outcome |
|---|---|---|---|
| _pending_ | | | |
