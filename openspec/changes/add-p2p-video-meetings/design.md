# Design

## Context

See `proposal.md` for motivation and `specs/` for the behavioral contract. The repository is greenfield: only `openspec/` exists under `Meeting app/`. The design must produce a publicly deployable website where two people have a live browser call with no accounts, no database, and no paid media service required.

Constraints that shape the approach:

- Exactly two participants per room (product decision).
- Camera/microphone access requires a secure context: HTTPS in production, `localhost` in development.
- Guest join assumes no installed software and no sign-in.
- Free-tier hosting should be sufficient: a static frontend and one small long-lived Node process.

## Goals / Non-Goals

**Goals:**

- A dead-simple operational model: two deployable folders, `client/` and `server/`, no database, no media server, no vendor SDK required.
- A reliable 1:1 media session over WebRTC with deterministic negotiation (no glare), graceful device fallback, and visible connection recovery.
- Signaling hardening proportionate to a public unauthenticated endpoint: origin allowlist, strict message validation, size limits, bounded rooms, and rate limiting.
- Everything testable locally, including an automated two-browser call test using fake media devices.

**Non-Goals:**

- Scaling beyond one signaling process or beyond two participants per room.
- Persistence of rooms, messages, or recordings across server restarts.
- Account security, room passwords, waiting-room approval, or host controls.
- TURN credential provisioning (we only consume credentials from environment variables).
- Native apps.

## Decisions

### D1. Repository layout: two independent packages plus an E2E package

```
Meeting app/
  client/          React + TypeScript + Vite SPA (static build)
    src/
      pages/       LandingPage.tsx, RoomPage.tsx
      components/  Lobby, WaitingRoom, CallView, VideoTile, ControlBar, ...
      call/        CallSession.ts, media.ts, signaling.ts, protocol.ts, callState.ts
      lib/         api.ts, roomLink.ts, config.ts
      styles.css
    test/          Vitest + Testing Library specs
  server/          Node + TypeScript HTTP + WebSocket service
    src/
      index.ts     bootstrap (reads config, starts HTTP+WS server)
      server.ts    createServer(config) → http.Server + room registry (testable factory)
      http.ts      REST routes + CORS
      ws.ts        upgrade handling, connection lifecycle, message routing
      rooms.ts     in-memory RoomRegistry
      protocol.ts  zod schemas + message/error types
      config.ts    env parsing with defaults
    test/          Vitest unit + WebSocket integration specs
  e2e/             Playwright specs (spawns client + server with fake media)
  package.json     convenience scripts only (concurrently, no workspaces)
  README.md
```

- **Why separate packages, not npm workspaces:** Vercel/Netlify/Cloudflare Pages can deploy `client/` and Render/Railway/Fly can deploy `server/` with their own lockfiles and no monorepo configuration. The root `package.json` only delegates scripts (`npm --prefix client ...`) for developer convenience.
- **Alternative considered:** a single full-stack Next.js app. Rejected because it adds SSR that this app never uses, and long-lived WebSocket servers deploy more awkwardly on serverless-first platforms.

### D2. Stack versions and dependencies

- **Client:** React 19, TypeScript (strict), Vite, `react-router-dom`, plain CSS with custom properties. No UI kit, no state library. Tests: Vitest, `@testing-library/react`, `jsdom`.
- **Server:** Node 20+ (target Node 22), TypeScript ESM, `ws` for WebSockets, `zod` for message validation. Built-in `node:http` routing for five endpoints; no Express. Dev: `tsx watch`; prod: `tsc` → `node dist/index.js`. Tests: Vitest.
- **E2E:** `@playwright/test` + Chromium with `--use-fake-device-for-media-stream --use-fake-ui-for-media-stream`.

### D3. Room model and lifecycle (server, in memory)

```ts
type MediaState = { audioEnabled: boolean; videoEnabled: boolean };

interface Participant {
  id: string;            // 128-bit random, base64url
  name: string;          // trimmed, 1..40 chars
  ws: WebSocket;
  mediaState: MediaState; // starts as the state captured on join
  alive: boolean;        // heartbeat tracking
}

interface Room {
  id: string;                        // randomBytes(16).toString('base64url') → 22 chars, 128 bits
  participants: Map<string, Participant>; // size 0..2
  expiresAt: number | null;          // null while occupied
  expiryTimer: NodeJS.Timeout | null;
}
```

- **Creation:** `POST /api/rooms` generates the ID, stores an empty room, schedules expiry at `now + ROOM_GRACE_MS` (default 10 minutes), returns `201 { roomId }`.
- **Admission:** first participant admitted → clear expiry timer, `expiresAt = null`, reply `joined` with `peer: null`. Second admitted → reply `joined` with the existing participant as `peer`, and send `peer-joined` to the existing participant.
- **Departure:** removing a participant either leaves one participant (room stays alive indefinitely, slot free for a newcomer) or leaves zero (schedule expiry at `now + ROOM_GRACE_MS`).
- **Expiry:** timer fires → if still empty and still the same timer generation, delete the room. Timer is cleared on admission. A monotonic generation/`expiresAt` check prevents stale timers from deleting a re-occupied room.
- **Restart:** all rooms are lost. This is accepted for an ephemeral, account-free product; the client shows "Meeting not found"/rejoin flow. Documented limitation.
- **Safeguards:** `MAX_ROOMS` (default 5000) → `503` when full; per-IP creation rate limit (default 60/min, in-memory fixed window) → `429`. Both are trivial because there is one process.
- **Alternatives considered:** a database (unnecessary state for anonymous ephemeral rooms); storing rooms on the client (signaling still requires server-side capacity enforcement, so server memory is the simplest authority).

### D4. REST API and client configuration

All responses JSON. CORS headers are emitted only for origins in `ALLOWED_ORIGINS`.

| Method | Path | Response |
|---|---|---|
| `GET` | `/health` | `200 { status: "ok" }` |
| `POST` | `/api/rooms` | `201 { roomId }`, `429 { error: "rate-limited" }`, `503 { error: "capacity" }` |
| `GET` | `/api/rooms/:roomId` | `200 { roomId, participantCount, full }`, `404 { error: "room-not-found" }` |
| `GET` | `/api/ice-servers` | `200 { iceServers: RTCIceServer[] }` |

- `GET /api/rooms/:roomId` powers the "Meeting not found" state on page load and lets the lobby show "full" early; the WebSocket admission remains authoritative (a room can fill between check and join).
- `/api/ice-servers` returns `[{ urls: STUN_URLS }]` plus, when `TURN_URL` is set, `{ urls: TURN_URLS, username: TURN_USERNAME, credential: TURN_CREDENTIAL }`. TURN secrets stay in server env and rotate without rebuilding the client. `Cache-Control: no-store`.
- **Client server-URL resolution:** `VITE_SERVER_URL` (optional). Empty → same origin (dev: Vite proxies `/api` and `/ws` to `http://localhost:3001` with `strictPort: true` on port 5173). Set in production → REST calls go to that origin; WebSocket URL is derived (`http→ws`, `https→wss`, path `/ws`).
- **Alternative considered:** embedding ICE config at client build time via `VITE_*` vars. Rejected because TURN credentials would be baked into the static bundle and require a rebuild to rotate.

### D5. Signaling WebSocket protocol

Endpoint: `/ws` on the same HTTP server. One JSON object per WebSocket text frame. Every field is validated with zod; unknown keys are stripped. Payloads are small; SDP is the largest field.

**Client → server**

| `type` | Fields | Notes |
|---|---|---|
| `join` | `roomId`, `name` | Must be the first valid message |
| `leave` | — | Graceful departure |
| `offer` | `sdp` (string) | Relayed to the peer |
| `answer` | `sdp` (string) | Relayed to the peer |
| `ice-candidate` | `candidate: { candidate, sdpMid, sdpMLineIndex, usernameFragment? }` | Relayed to the peer |
| `media-state` | `audioEnabled`, `videoEnabled` | Stored on participant, then relayed |
| `restart-request` | — | Answerer asks initiator to restart ICE; relayed |

**Server → client**

| `type` | Fields |
|---|---|
| `joined` | `roomId`, `self: { id, name }`, `peer: PeerInfo \| null` |
| `peer-joined` | `peer: PeerInfo` |
| `peer-left` | `peerId` |
| `offer` / `answer` | `from`, `sdp` |
| `ice-candidate` | `from`, `candidate` |
| `media-state` | `from`, `audioEnabled`, `videoEnabled` |
| `restart-request` | `from` |
| `error` | `code`, `message` |

`PeerInfo = { id, name, mediaState }`.

**Rules**

- Join failures: send `error` (`room-not-found` | `room-full` | `invalid-name`) then close with app close code `4001` / `4002` / `4003`.
- Offer/answer with no peer → `error` code `no-peer`, nothing relayed. `ice-candidate` with no peer → dropped silently. Other message types before a successful join → `error` code `not-joined` (message dropped).
- After an explicit `leave`: remove participant, notify peer, close the socket with `1000`.
- **Unexpected close/error:** the `close` handler is the single cleanup path (idempotent), so explicit leave and abrupt drops converge. Heartbeat: server pings every 10 s; any socket that has not ponged since the previous ping is terminated → dead connections detected in ≤ 20 s (satisfies the 30 s requirement).
- **Message size:** application check rejects frames > 64 KiB with `error` code `message-too-large`; `ws` `maxPayload` is set to 256 KiB as a hard backstop (frames beyond that close with 1009).
- **Malformed / unrecognized message:** `error` code `invalid-message`; if the connection was never admitted, close with `4000`. Repeated invalid messages from an admitted participant are answered with errors but do not affect the peer.
- **Origin enforcement:** HTTP `upgrade` handled manually with `noServer: true`; path must be `/ws` and `Origin` header must be in `ALLOWED_ORIGINS`, otherwise respond `403` before upgrading. Non-browser clients (tests) must send an allowed `Origin` header.
- **Alternatives considered:** Socket.IO (adds a protocol layer and reconnection semantics we do not need — rejoining is an explicit user action); server-assigned initiator roles (unnecessary, see D7).

### D6. Server configuration

| Env var | Default | Purpose |
|---|---|---|
| `PORT` | `3001` | HTTP + WS port |
| `ALLOWED_ORIGINS` | `http://localhost:5173` | Comma-separated exact origins for WS upgrade + CORS |
| `ROOM_GRACE_MS` | `600000` | Empty-room grace period (lowered in tests) |
| `MAX_ROOMS` | `5000` | Hard room cap |
| `ROOM_CREATE_LIMIT_PER_MINUTE` | `60` | Per-IP room creation limit |
| `STUN_URLS` | `stun:stun.l.google.com:19302` | Comma-separated STUN URLs |
| `TURN_URLS` | unset | Comma-separated TURN URLs (enables TURN when set with credentials) |
| `TURN_USERNAME`, `TURN_CREDENTIAL` | unset | TURN credentials |

`server/.env.example` documents all of them; config is parsed and validated once at startup. `ROOM_GRACE_MS` is configurable so integration tests can exercise expiry in milliseconds instead of ten minutes.

### D7. Client architecture: `CallSession` with fixed initiator role

A single non-React `CallSession` class owns all WebRTC/WebSocket/media resources; React talks to it through a thin `useCallSession` hook that subscribes to state snapshots. This keeps timers, tracks, and sockets out of component re-renders and makes the logic unit-testable.

```
RoomPage
  ├─ status: checking | not-found | full | lobby | ended
  └─ session (after lobby): waiting | calling(connecting|connected|interrupted|lost)
       ├─ SignalingClient  (WebSocket, typed send/receive, close events)
       ├─ LocalMedia       (stream, mode, notices, audioEnabled, videoEnabled)
       └─ PeerLink         (RTCPeerConnection per peer, remote MediaStream, recovery timers)
```

**Roles (glare-free negotiation):** the participant already in the room when the other arrives is the **initiator**; the newcomer is the **answerer**. Concretely:

- Newcomer receives `joined` → creates `PeerLink` only when it has a peer, as answerer; waits for the offer.
- Existing participant receives `peer-joined` → creates a fresh `PeerLink` as initiator, creates the offer, sends it.
- When a peer leaves, both sides destroy their `PeerLink`; the remaining participant becomes initiator for the next `peer-joined`.

Because only the initiator ever creates offers (including ICE-restart offers), there is no offer collision, so the full "perfect negotiation" politeness dance is unnecessary. The answerer may request a restart via `restart-request`.

**PeerLink setup:**

1. Fetch `/api/ice-servers` once per session (cache the result; refetch on manual retry only if it failed).
2. `new RTCPeerConnection({ iceServers })`; `remoteStream = new MediaStream()`; `pc.ontrack = e => remoteStream.addTrack(e.track)`.
3. Media lines: always negotiate one audio and one video m-line so receive-only and audio-only participants still receive both directions.
   - **Initiator:** for each kind, `pc.addTrack(track, localStream)` if a local track exists, else `pc.addTransceiver(kind, { direction: "recvonly" })`; then `createOffer` → `setLocalDescription` → send offer.
   - **Answerer:** `setRemoteDescription(offer)` first, then `pc.addTrack(track, localStream)` for each local track (attaches to the offered transceiver), then `createAnswer` → `setLocalDescription` → send answer.
4. Trickle ICE: send every non-null `e.candidate.toJSON()` via `ice-candidate`. Remote candidates arriving before `remoteDescription` is set are queued and flushed afterwards.
5. Incoming `offer` on an existing `PeerLink` is only an ICE-restart renegotiation: `setRemoteDescription(offer)` → `createAnswer` (local tracks remain attached) → `setLocalDescription` → send answer. Incoming `answer` is passed to `setRemoteDescription(answer)`.

**Connection status and recovery** (pure helpers in `callState.ts`, timer-driven in `PeerLink`):

- `connecting`: initial, or after a retry.
- `connected`: `connectionState === "connected"` (or ICE `completed`/`connected`).
- `interrupted`: `disconnected` or `failed`. Start a 15 s lost-timer (reset whenever `connected` returns).
  - Initiator: on `disconnected`, after a 2 s debounce still not connected → ICE-restart offer; on `failed` → ICE-restart immediately (if no restart in flight; back off at most once per 3 s).
  - Answerer: on `failed` (or `disconnected` still present after 3 s) send `restart-request`; initiator answers a `restart-request` with an ICE-restart offer.
- `lost`: lost-timer expires. UI shows the connection-lost overlay with **Retry** and **Leave**.
  - Retry → initiator performs an ICE restart; answerer sends `restart-request`; status returns to `connecting` and the 15 s timer restarts.
  - `connected` at any point clears timers and the overlay.
- `peer-left` or signaling socket loss always destroys the `PeerLink` first, so late events from an old connection are ignored (guard with a per-link epoch/generation).

**Signaling socket loss while joined:** if the WebSocket closes unexpectedly (not initiated by Leave), the session stops local media, destroys the peer link, and the page shows the ended screen with a "connection lost" message plus Rejoin/Home. Automatic signalling reconnection is out of scope; Rejoin performs a fresh lobby join.

**Media handling (`media.ts`):**

- `acquireLocalMedia()`: if `!navigator.mediaDevices?.getUserMedia` or `!window.isSecureContext`, skip straight to receive-only. Otherwise try `{ audio: true, video: true }`; on failure try `{ audio: true }`; on failure return no stream. Map `NotAllowedError` / `NotFoundError` / `NotReadableError` to human-readable notices. Acquisition happens in the lobby so the preview is visible before joining; the same stream is then published on join.
- **Toggles:** flip `track.enabled` on the local audio/video track and send `media-state`. The remote UI renders muted/camera-off indicators from the signaled state, not from remote track `mute` events (inconsistent across browsers). Track objects remain attached, so toggling is instant and race-free. `RTCRtpSender.replaceTrack(null)` was considered to save bandwidth while muted, but its async races buy little for a 2-person call.
- **Tracks:** stopped and released on leave, lobby unmount, `pagehide`, `beforeunload`, and after a join rejection. Local preview `<video muted autoPlay playsInline>`; remote `<video autoPlay playsInline>`; call `video.play()` and, if the promise rejects (autoplay policy), show a "Tap to enable audio" affordance.
- **Initial media state:** defaults to `{ audioEnabled: hasAudio, videoEnabled: hasVideo }` and is sent immediately after admission, so a peer that joined first receives accurate state.
- `main.tsx` does not use `<StrictMode>`: its development-only double effect invocation would acquire and release the camera twice and trigger duplicate permission prompts. This is recorded in a code comment.

### D8. Page states and UI flow

**Landing (`/`)**

- "New meeting" → `POST /api/rooms` → `navigate("/room/" + roomId)`. Disabled while pending; shows an error banner if the server is unreachable.
- "Join a meeting" input accepts a full URL (parsed with `new URL`, path must match `/room/<id>`; also accept a bare `<id>`). Valid → navigate; invalid → inline validation message. Room ID format check: 16–64 URL-safe characters to avoid rejecting future formats while catching junk. The server remains the authority on existence.

**Room page (`/room/:roomId`)** — top-level states:

| State | Trigger | Screen |
|---|---|---|
| `checking` | mount | spinner |
| `not-found` | `GET` 404, or join rejected `room-not-found` | "Meeting not found" + Home / New meeting |
| `full` | early check `full` (advisory) or join rejected `room-full` | "Meeting is full" + Home |
| `lobby` | room exists | name input (prefilled from `sessionStorage`), local preview, device notices, room link + copy, Join, Leave/Back |
| `waiting` | admitted, no peer | "Waiting for someone to join", link + copy, local preview, controls (mic/cam/leave) |
| `calling` | admitted with peer | two-tile grid, controls, status pill/overlay |
| `ended` | Leave clicked, or unexpected signaling close | "You left" (or "Connection lost") + Rejoin + Home |

- The "full" advisory from `GET` is not final; the join rejection is. If a `full` or `not-found` result arrives after lobby media was acquired, tracks are stopped before showing the state.
- Rejoin from `ended` re-runs the room check and acquisition, returning to `lobby` with the saved name prefilled.
- Copy link uses `navigator.clipboard.writeText(window.location.href)`; failure shows a "Copy failed — select and copy the link" fallback with the link text visible.
- **Waiting/peer-left:** `peer-left` → session state becomes `waiting` with a dismissible notice "`<name>` left the meeting" (cleared on next `peer-joined`).
- **Call layout:** responsive two-tile grid (side by side on landscape/desktop, stacked on narrow portrait). Tile shows video or a camera-off placeholder (initial + name); overlay labels: name, muted icon, "You" tag. Controls: mic toggle, camera toggle, Leave; each toggle is a `<button aria-pressed>` with an accessible name ("Mute microphone"/"Unmute microphone", "Turn off camera"/"Turn on camera") and is disabled when the track was not acquired. Status pill: "Connecting…", "Connected", "Reconnecting…". Lost overlay covers the tiles with Retry/Leave.
- Notices and status updates use `role="status"`; overlays use `role="alert"` where appropriate. Styling is a single dark-theme `styles.css` with CSS variables, system font stack, and mobile breakpoints.

### D9. Testing strategy

- **Server unit tests (Vitest):** room ID length/entropy shape, room creation/expiry with fake timers and a short `ROOM_GRACE_MS`, re-occupying a room cancels expiry, name trimming/validation, capacity, rate limit and `MAX_ROOMS`, ICE-server response with and without TURN env.
- **Server integration tests (Vitest, real `ws` clients against `createServer()` on an ephemeral port):** join admission and all rejection reasons, `joined` snapshots, `peer-joined`/`peer-left` isolation, offer/answer/ICE/media-state/restart-request relay, no-peer errors, malformed/oversized/not-joined handling, origin rejection (403), explicit leave and abrupt socket termination freeing the slot, heartbeat detection (short intervals injected via config).
- **Client unit tests (Vitest + Testing Library):** landing link/code parsing, name validation, room-link helpers, `callState.ts` status transitions and the 15 s lost timer (fake timers), media fallback sequencing with mocked `getUserMedia`, `CallSession` signaling/media-state orchestration with a fake signaling transport and stubbed `RTCPeerConnection`.
- **E2E (Playwright, Chromium, fake media):** two browser contexts, permissions granted, assertions:
  1. Start meeting → lobby preview visible (`videoWidth > 0`) → guest opens link, enters name, joins → both show two tiles, remote videos have live frames, status "Connected".
  2. Mute → remote shows muted indicator; unmute clears it; camera off → remote shows placeholder; camera on restores.
  3. Refresh the guest page while host stays → guest rejoins and media resumes.
  4. Third visitor is rejected with "Meeting is full"; the existing call stays connected.
  5. Leave → leaver sees ended screen, host sees waiting + left notice; leaver rejoins and reconnects.
  6. Unknown room link → "Meeting not found".
- **Manual verification before calling it done:** two real devices on different networks (one on cellular data), checking audio/video, toggles, refresh, and — if TURN credentials are configured — a connection through TURN. Automated tests cannot prove NAT traversal.

### D10. Deployment and operations

- **Client (Vercel / Netlify / Cloudflare Pages):** root directory `client/`, build `npm run build`, output `dist/`, SPA fallback rewrite to `/index.html`, env `VITE_SERVER_URL=https://<server-host>` (and optionally `VITE_APP_NAME`).
- **Server (Render Web Service / Railway / Fly.io):** root directory `server/`, build `npm ci && npm run build`, start `npm start`, health check `/health`, env `ALLOWED_ORIGINS=https://<client-host>`, optional TURN vars. Must be a long-lived process with WebSockets enabled, single instance.
- HTTPS is mandatory end to end; camera/mic will not work on plain HTTP outside localhost.
- **Rollback:** stateless deploys; roll back by redeploying the previous client/server build. Rooms live in memory, so a server rollback/restart simply ends active rooms (participants see the ended screen and can start a new meeting).
- README documents local setup (`server` + `client` + `e2e`), env files, test commands, and the deployment runbook.

## Risks / Trade-offs

- **[No TURN by default → some real networks fail to connect]** → TURN is fully supported through env config and documented as the fix; the UI surfaces connection-lost with Retry/Leave instead of hanging. README explains how to add credentials from a TURN provider or self-hosted coturn.
- **[In-memory, single-instance rooms]** → restart loses rooms and the service cannot scale horizontally. Acceptable for an ephemeral 2-person MVP; the grace period covers refreshes, and future work could move rooms to Redis with a pub/sub adapter. `GET /api/rooms/:id` returning 404 after restart is the honest behavior.
- **[Free-tier cold starts / idle spin-down]** → first request after idle can take tens of seconds. Client shows pending states; README suggests a keep-alive ping or a host without spin-down.
- **[Unauthenticated link access]** → anyone holding the link can take a free seat; the two-seat cap and unguessable 128-bit IDs bound exposure. No end-to-end identity or room lock is claimed.
- **[Grace period keeps ended meetings reachable for 10 minutes]** → intentional to make refresh and quick rejoin work; configurable via `ROOM_GRACE_MS`.
- **[Muted tracks still consume some bandwidth]** with `track.enabled = false` → negligible for a two-person call and avoids renegotiation races.
- **[Browser quirks: iOS Safari autoplay/playsInline, permission prompts]** → `muted` local preview, `playsInline` everywhere, handling rejected `play()` promises, and receive-only fallback when capture is impossible. E2E runs on Chromium; manual device checks cover Safari/Firefox.
- **[Signaling frame floods]** → validated schemas, 64 KiB application limit, 256 KiB hard cap, plus per-IP creation limits. No per-socket message rate limit in this version; acceptable for the scope and noted for future hardening.

## Migration Plan

Greenfield delivery; no data migration. Suggested implementation order (detailed in `tasks.md`):

1. Server foundation: config, room registry, REST endpoints, protocol schemas, WebSocket signaling, tests.
2. Client foundation: Vite app, landing page, API client, room check/link helpers, tests.
3. Call engine: media acquisition/fallback, `CallSession`/`PeerLink`, signaling client, recovery logic, unit tests.
4. Call UI: lobby, waiting room, tiles, controls, indicators, lost overlay, ended screen, responsive styling.
5. E2E suite with fake media; fix issues found.
6. Deployment (client + server + HTTPS), TURN configuration if available, manual cross-network verification, README.

## Open Questions

- Final product name/branding and copy (implementation can use a neutral working title with `VITE_APP_NAME`).
- Which TURN provider (or self-hosted coturn) to use when moving beyond STUN-only; this only changes env values, not the design.
- Whether accounts, scheduling, or more participants come next; each would be a separate change (the latter would replace P2P with an SFU).
