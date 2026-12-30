# Design

## Context

See `proposal.md` for motivation and `specs/` for the behavioral contract. The repository started greenfield with only `openspec/`; it now contains the initial two-person implementation (`client/`, `server/`, `e2e/`). This revision expands the meeting into a moderated full-mesh call with no fixed participant cap by default, host/co-host controls, a waiting room, in-call chat, and room lock/end controls.

Constraints that shape the approach:

- Full-mesh WebRTC (no SFU, no paid media service): every admitted participant connects directly to every other admitted participant. The server imposes **no fixed participant cap by default**. An operator may set `MAX_PARTICIPANTS` to enforce a ceiling; unset or `0` means unlimited. Because mesh connections and per-client uploads grow with the number of participants, "unlimited" means no application-level seat limit, not a scalability guarantee; SFU-backed large-scale media routing is out of scope.
- Camera/microphone access requires a secure context: HTTPS in production, `localhost` in development.
- Guest join assumes no installed software and no sign-in.
- Free-tier hosting should be sufficient: a static frontend and one small long-lived Node process. Rooms and moderation state are in memory.
- Moderation is only meaningful with server-side authority: the server enforces roles and permissions; the client only mirrors the permission matrix for UX.

## Goals / Non-Goals

**Goals:**

- A dead-simple operational model: two deployable folders, `client/` and `server/`, no database, no media server, no vendor SDK required.
- A reliable multi-participant media session over WebRTC with deterministic per-pair negotiation, graceful device fallback, and visible per-peer connection recovery.
- Server-enforced host/co-host controls covering microphones, cameras, chat, waiting room, lock, removal, and ending the meeting for everyone.
- Signaling hardening proportionate to a public unauthenticated endpoint: origin allowlist, strict message validation, size limits, bounded rooms, rate limiting, and host-token authority.
- Everything testable locally, including automated multi-browser calls using fake media devices.

**Non-Goals:**

- Scaling beyond one signaling process, or guaranteeing usable full-mesh calls at arbitrary scale (SFU media routing would be required and is out of scope).
- Persistence of rooms, chat history, moderation bans, or recordings across server restarts.
- Account security, verified identity, passwords, or provider-provisioned TURN credentials.
- Native apps.

## Decisions

### D1. Repository layout: independent packages plus an E2E package

```
Meeting app/
  client/          React + TypeScript + Vite SPA (static build)
    src/
      pages/       LandingPage.tsx, RoomPage.tsx
      components/  Lobby, WaitingApproval, WaitingRoom, CallView, VideoTile, ControlBar,
                   ParticipantList, MeetingSettings, WaitingList, ChatPanel, ...
      call/        callSession.ts, media.ts, signaling.ts, protocol.ts, callState.ts, peerLink.ts, useCallSession.ts
      lib/         api.ts, roomLink.ts, config.ts, displayName.ts, hostToken.ts
      styles.css
    test/          Vitest + Testing Library specs
  server/          Node + TypeScript HTTP + WebSocket service
    src/
      index.ts     bootstrap (reads config, starts HTTP+WS server)
      server.ts    createServer(config) → http.Server + room registry (testable factory)
      http.ts      REST routes + CORS
      ws.ts        upgrade handling, connection lifecycle, admission, waiting, routing, moderation
      rooms.ts     in-memory RoomRegistry
      protocol.ts  zod schemas + message/error/role types
      config.ts    env parsing with defaults
    test/          Vitest unit + WebSocket integration specs
  e2e/             Playwright specs (spawns client + server with fake media)
  package.json     convenience scripts only (concurrently, no workspaces)
  README.md
```

- **Why separate packages, not npm workspaces:** Vercel/Netlify/Cloudflare Pages deploy `client/` and Render/Railway/Fly deploy `server/` with their own lockfiles and no monorepo configuration. The root `package.json` only delegates scripts.
- **Alternative considered:** a single full-stack Next.js app. Rejected because it adds SSR that this app never uses, and long-lived WebSocket servers deploy more awkwardly on serverless-first platforms.

### D2. Stack versions and dependencies

- **Client:** React 19, TypeScript (strict), Vite, `react-router-dom`, plain CSS with custom properties. No UI kit, no state library. Tests: Vitest, `@testing-library/react`, `jsdom`.
- **Server:** Node 20+ (target Node 22+), TypeScript ESM, `ws` for WebSockets, `zod` for message validation. Built-in `node:http` routing; no Express. Dev: `tsx watch`; prod: `tsc` → `node dist/index.js`. Tests: Vitest.
- **E2E:** `@playwright/test` + Chromium with `--use-fake-device-for-media-stream --use-fake-ui-for-media-stream`.

### D3. Room model and lifecycle (server, in memory)

```ts
type Role = "host" | "co-host" | "participant";
type MediaState = { audioEnabled: boolean; videoEnabled: boolean };

interface Participant {
  id: string;                 // 128-bit random, base64url
  name: string;               // trimmed, 1..40 chars
  ws: WebSocket;
  role: Role;
  mediaState: MediaState;     // authoritative snapped state
  audioLocked: boolean;       // forced mute active until ask-unmute
  videoLocked: boolean;       // retained for compatibility; forced camera-off does not lock
  chatBlocked: boolean;
  alive: boolean;
}

interface Waiter {
  id: string;                 // waiting-list entry id
  name: string;
  ws: WebSocket;
  alive: boolean;
}

interface ChatMessage {
  id: string;
  from: string;               // participant id
  name: string;
  text: string;
  sentAt: number;
}

interface Room {
  id: string;                 // randomBytes(16).toString("base64url") → 22 chars, 128 bits
  hostToken: string;          // secret returned only to the creator; establishes host role
  participants: Map<string, Participant>; // insertion order = admission order; no fixed cap by default
  waiting: Map<string, Waiter>;           // insertion order = arrival order; no fixed cap
  waitingRoomEnabled: boolean;            // default false
  locked: boolean;                        // default false
  chatEnabled: boolean;                   // default true
  createdAt: number;
  expiresAt: number | null;
  expiryTimer: ReturnType<typeof setTimeout> | null;
  expiryGeneration: number;
}
```

- **Creation:** `POST /api/rooms` generates the room ID and `hostToken` (128-bit random, base64url), stores an empty room with defaults (`waitingRoomEnabled: false`, `locked: false`, `chatEnabled: true`), schedules expiry at `now + ROOM_GRACE_MS`, and returns `201 { roomId, hostToken }`. Only the creator receives the token; `GET /api/rooms/:roomId` never exposes it.
- **Capacity:** no fixed cap by default. The optional `MAX_PARTICIPANTS` env var, when set to an integer ≥ 2, caps admitted participants and rejects joins beyond it with `room-full`; unset or `0` means unlimited. The waiting list has no fixed cap. `MAX_CHAT_LENGTH = 2000` characters after trimming.
- **Host authority:** the host is the admitted participant whose join supplied the room's `hostToken`. The server maintains exactly one host whenever a room has at least one admitted participant: if a host-token holder joins while another host is present (for example the original creator returning after a transfer), the newcomer becomes host and the previous host is demoted to co-host; if a participant is admitted into a room with no host, the earliest-admitted participant is promoted to host. Client-supplied role fields are ignored; there are none in the join schema. The original `hostToken` remains valid so the creator can reclaim host on a later join.
- **Admission order for `join`:**
  1. Room must exist (`room-not-found`) and name must be 1..40 trimmed characters (`invalid-name`).
  2. If the optional capacity is configured and the room already has that many admitted participants, reject with `room-full` (applies to every join, including host-token holders).
  3. A valid `hostToken` bypasses lock and waiting room. Otherwise a locked room rejects with `room-locked`.
  4. If `waitingRoomEnabled` and no valid `hostToken`, add a `Waiter`, reply `waiting`, and notify moderators via updated room state. Waiters are not connected to media peers and do not count toward capacity until admitted.
  5. Otherwise admit immediately: role `host` for a valid token (demoting any previous host to `co-host`), else `participant` (with the earliest-admitted participant promoted to host if the room had no host). First admission cancels expiry.
- **Departure:** removing a participant either leaves admitted others (room stays alive indefinitely) or leaves zero admitted participants (schedule expiry at `now + ROOM_GRACE_MS`; waiting visitors, who do not keep the room alive, may remain during the grace period). If the departing participant was host and admitted others remain, promote the earliest-admitted co-host, else the earliest-admitted participant, to host; broadcast the new room state.
- **End meeting for everyone:** host-only; delete the room immediately (clear expiry timer), notify every admitted participant and waiter, and close their signaling sockets. The room no longer exists, so later joins receive `room-not-found`.
- **Expiry:** generation-guarded timer; deleting only if room is still empty of admitted participants and same generation. When an expired room still has waiters, send each waiter `error` code `room-not-found` and close with `4001` as the room is removed. Disposed on shutdown/tests.
- **Safeguards:** `MAX_ROOMS` (default 5000) → `503`; per-IP creation rate limit (default 60/min) → `429`. Capacity rejection (`room-full`) occurs only when the optional operator cap is configured and reached.
- **Alternatives considered:** database-backed rooms (unnecessary state for anonymous ephemeral rooms); trusting a client-claimed `isHost` flag (insecure — any guest could take over); rotating `hostToken` on host departure (would lock out the creator after a refresh; reclaiming host is friendlier and still keeps one host).

### D4. REST API and client configuration

All responses JSON. CORS headers are emitted only for origins in `ALLOWED_ORIGINS`.

| Method | Path | Response |
|---|---|---|
| `GET` | `/health` | `200 { status: "ok" }` |
| `POST` | `/api/rooms` | `201 { roomId, hostToken }`, `429 { error: "rate-limited" }`, `503 { error: "capacity" }` |
| `GET` | `/api/rooms/:roomId` | `200 { roomId, participantCount, maxParticipants, full, locked, waitingRoomEnabled }` (`maxParticipants` is `null` and `full` is `false` when no cap is configured), `404 { error: "room-not-found" }` |
| `GET` | `/api/ice-servers` | `200 { iceServers: RTCIceServer[] }` |

- `GET /api/rooms/:roomId` powers the "Meeting not found" state on page load and lets the lobby show "full" early; WebSocket admission remains authoritative. `locked` is informational (the host can still join a locked room with a token), so the page does not block on it; a non-host rejection produces the locked screen.
- `/api/ice-servers` returns STUN plus TURN only when configured; `Cache-Control: no-store`.
- **Host token storage (client):** `useStartNewMeeting` saves `hostToken` in `sessionStorage` under `meeting:hostToken:<roomId>` before navigating, so a refresh in the same tab keeps host authority; a shared link opened elsewhere has no token and joins as a guest. Helpers live in `client/src/lib/hostToken.ts`. The token is cleared on meeting end/not-found.
- **Client server-URL resolution:** `VITE_SERVER_URL` (optional). Empty → same origin (dev: Vite proxies `/api` and `/ws` to `http://localhost:3001` with `strictPort: true` on port 5173). Set in production → REST calls go to that origin; WebSocket URL derived (`http→ws`, `https→wss`, path `/ws`).
- **Static hosting:** checked-in `client/vercel.json` and root `vercel.json` keep SPA routes working on Vercel; static hosts must set `VITE_SERVER_URL` to the separately deployed signaling server.

### D5. Signaling WebSocket protocol

Endpoint: `/ws` on the same HTTP server. One JSON object per WebSocket text frame, validated with zod; unknown keys are stripped. Application frame limit is 64 KiB; `ws` `maxPayload` is 256 KiB.

**Client → server**

| `type` | Fields | Notes |
|---|---|---|
| `join` | `roomId`, `name`, optional `hostToken` | Must be the first valid message |
| `leave` | — | Graceful departure (admitted or waiting) |
| `offer` / `answer` | `to`, `sdp` | Targeted to another admitted participant |
| `ice-candidate` | `to`, `candidate: { candidate, sdpMid, sdpMLineIndex, usernameFragment? }` | Targeted; silently dropped if target is absent |
| `restart-request` | `to` | Targeted |
| `media-state` | `audioEnabled`, `videoEnabled` | Stored; locked device flags are enforced by the server; room state broadcast |
| `chat` | `text` | 1..2000 chars after trimming; requires chat enabled and sender not blocked |
| `participant-mute` | `participantId` | Moderator command: force audio off + lock |
| `participant-ask-unmute` | `participantId` | Moderator command: clear audio lock + prompt target |
| `participant-camera-off` | `participantId` | Moderator command: force video off (no lock; only the target can re-enable) |
| `participant-ask-camera-on` | `participantId` | Moderator command: prompt target to turn camera on (never enables it for them) |
| `mute-all` | — | Host only: mute + lock every other admitted participant, including co-hosts; host unaffected |
| `set-cohost` | `participantId`, `enabled` | Host only: grant/revoke co-host for any admitted non-self target |
| `participant-chat-block` | `participantId`, `blocked` | Moderator command: block/unblock target chat |
| `kick` | `participantId` | Moderator command: remove target from meeting |
| `lock` | `locked` | Host/co-host: lock/unlock meeting |
| `waiting-room` | `enabled` | Host/co-host: enable/disable waiting room; disabling auto-admits all waiting visitors in arrival order regardless of lock (remaining overflow only if the optional cap fills receives `room-full` and close `4002`) |
| `admit` | `waitingId` | Host/co-host: admit a waiting visitor (error `room-full` if the optional cap is full) |
| `reject` | `waitingId` | Host/co-host: reject a waiting visitor |
| `chat-enabled` | `enabled` | Host/co-host: disable/enable chat for everyone |
| `end-meeting` | — | Host only: end meeting for everyone |

**Server → client**

| `type` | Fields |
|---|---|
| `joined` | `roomId`, `self: SelfInfo`, `participants: PeerInfo[]` (all admitted, including self), `settings: RoomSettings`, `waiting: WaitingInfo[]` (only populated for hosts/co-hosts) |
| `room-state` | `self: SelfInfo`, `participants: PeerInfo[]`, `settings: RoomSettings`, `waiting: WaitingInfo[]` (only populated for hosts/co-hosts) |
| `waiting` | `roomId`, `self: WaitingInfo` |
| `offer` / `answer` | `from`, `sdp` |
| `ice-candidate` | `from`, `candidate` |
| `restart-request` | `from` |
| `chat` | `message: ChatMessage` |
| `moderation` | `action: "mute" \| "ask-unmute" \| "camera-off" \| "ask-camera-on" \| "chat-blocked" \| "chat-unblocked"`, `byName`, optional `message` |
| `removed` | `reason: "kicked" \| "meeting-ended" \| "waiting-rejected"`, `byId`, `byName` |
| `error` | `code`, `message` |

```ts
type SelfInfo = { id: string; name: string; role: Role };
type PeerInfo = SelfInfo & {
  mediaState: MediaState;
  audioLocked: boolean;
  videoLocked: boolean;
  chatBlocked: boolean;
};
type RoomSettings = { locked: boolean; waitingRoomEnabled: boolean; chatEnabled: boolean };
type WaitingInfo = { id: string; name: string };
type ChatMessage = { id: string; from: string; name: string; text: string; sentAt: number };
```

**Rules**

- **State broadcasts:** any change to admitted participants, roles, media state, locks, chat-block flags, room settings, or the waiting list triggers a fresh `room-state` snapshot to every admitted participant (waiting list filtered to moderators). The sender also receives the updated state, so clients treat `room-state` as authoritative. Newly admitted participants receive `joined` with the same shape; existing participants get `room-state`.
- **Join failures:** send `error` with `room-not-found` / `room-full` / `invalid-name` / `room-locked`, then close with app close code `4001` / `4002` / `4003` / `4004`.
- **Waiters:** after `waiting`, a connection may only send `leave`; any other valid message gets `not-joined`. Waiters are pinged/heartbeat-tracked; an abrupt close removes them from the waiting list and refreshes moderator state. Admission sends `joined` on the same socket and notifies existing participants through `room-state`. Rejection sends `removed { reason: "waiting-rejected" }` then closes with `4005`.
- **Signaling relay:** `offer`, `answer`, `ice-candidate`, and `restart-request` require an admitted sender and target `to` that is another admitted participant in the same room. Session description/restart to an unknown target → `error` code `participant-not-found`; ICE candidate to an unknown target is dropped silently. Relayed messages carry `from` (never cross rooms).
- **Media state and locks:** when `audioLocked` is true, a `media-state` requesting `audioEnabled: true` does not re-enable audio (server keeps it `false`). The camera is never locked by a moderator: camera-off sets authoritative `mediaState` false but the target may re-enable it themselves at any time, and `videoLocked` is not set by forced camera-off. Moderator force-mute/camera-off set authoritative `mediaState` false (force-mute also sets the audio lock), broadcast `room-state`, and send a targeted `moderation` event so the target disables its track. `ask-unmute` / `ask-camera-on` clear any lock, broadcast `room-state`, and send a targeted `moderation` prompt; they never enable the device on the target's behalf.
- **Chat:** broadcast to every admitted participant including the sender; blocked participants remain able to read messages but cannot send. Rejected with `error` code `chat-disabled` (global setting off) or `chat-blocked` (sender blocked); empty/over-long text is `invalid-message`. Chat is not stored for later joiners.
- **Permission checks (server-side):** every moderation command is validated against the actor's server-side role and target before any state change:
  - Host may moderate any admitted participant except themselves (including co-hosts). Host alone may `set-cohost`, `mute-all`, and `end-meeting`.
  - Co-host may moderate only admitted `participant`-role targets (never host, co-host, or self). Co-host may use `lock`, `waiting-room`, `admit`, `reject`, and `chat-enabled`, but not host-only commands.
  - Participant-role actors cannot send moderation/settings commands.
  - Violations → `permission-denied`; missing/self/unknown target → `participant-not-found` (co-host targeting host/co-host → `permission-denied`); missing waiter → `waiting-not-found`; admitting when the optional cap is full → `room-full`. Rejected commands leave room state unchanged.
- **Removal:** `kick` removes the target, sends them `removed { reason: "kicked", byId, byName }`, closes their socket with `4006`, and broadcasts updated room state to everyone else. Kicked users are not permanently banned; unless the room is locked they could rejoin through a new join. Hosts cannot be kicked.
- **End meeting:** `end-meeting` deletes the room; every admitted participant and waiter receives `removed { reason: "meeting-ended", byId, byName }` and is closed with `4007`. The host's own copy has `byId === self.id`, which the client uses to show "You ended the meeting for everyone".
- **Host transition:** when the host leaves or disconnects while admitted others remain, the server promotes the earliest co-host or else earliest participant to host and broadcasts `room-state`; if the room empties, normal grace expiry applies. A later join into a room with no host promotes the earliest-admitted participant (the newcomer if alone) to host; a host-token holder reclaims host from any current host, who becomes co-host.
- **Explicit leave:** remove participant or waiter; close with `1000`.
- **Close/cleanup:** single idempotent cleanup path for close, error, heartbeat timeout, and shutdown; removing an admitted participant triggers host transfer and `room-state`; removing a waiter refreshes moderator state. Heartbeat: ping every 10 s, terminate if no pong by next cycle (detect ≤ 20 s).
- **Malformed/oversized:** frames > 64 KiB → `message-too-large`; malformed/binary/invalid JSON/schema failure → `invalid-message`; before admission close with `4000`. Oversized hard-limit frames close with `1009`.
- **Origin enforcement:** manual HTTP upgrade; path `/ws`; `Origin` must be in `ALLOWED_ORIGINS`, otherwise `403` before upgrade; non-`/ws` path → `404`.
- **Close codes:** `4000` invalid first message, `4001` room not found, `4002` room full, `4003` invalid name, `4004` room locked, `4005` waiting rejected, `4006` removed/kicked, `4007` meeting ended; `1000` explicit leave; `1009` oversized frame.
- **Error codes:** `room-not-found`, `room-full`, `room-locked`, `invalid-name`, `not-joined`, `participant-not-found`, `waiting-not-found`, `permission-denied`, `chat-disabled`, `chat-blocked`, `invalid-message`, `message-too-large`.

### D6. Server configuration

| Env var | Default | Purpose |
|---|---|---|
| `PORT` | `3001` | HTTP + WS port |
| `ALLOWED_ORIGINS` | `http://localhost:5173` | Comma-separated exact origins for WS upgrade + CORS |
| `ROOM_GRACE_MS` | `600000` | Empty-room grace period (lowered in tests) |
| `MAX_ROOMS` | `5000` | Hard room cap |
| `ROOM_CREATE_LIMIT_PER_MINUTE` | `60` | Per-IP room creation limit |
| `MAX_PARTICIPANTS` | unset (unlimited) | Optional admitted-participant cap per room (integer ≥ 2); unset or `0` = no fixed cap |
| `STUN_URLS` | `stun:stun.l.google.com:19302` | Comma-separated STUN URLs |
| `TURN_URLS` | unset | Comma-separated TURN URLs (enables TURN when set with credentials) |
| `TURN_USERNAME`, `TURN_CREDENTIAL` | unset | TURN credentials |

`server/.env.example` documents all of them; config is parsed and validated once at startup. Integration/E2E tests set a low `MAX_PARTICIPANTS` only when exercising the optional capacity path. The default is unlimited; full mesh is not suitable for arbitrarily large calls, which is documented as a known limitation.

### D7. Client architecture: `CallSession` with per-peer mesh links

A single non-React `CallSession` class owns the WebSocket, local media, and a map of `PeerLink`s (one per remote participant). React talks to it through `useCallSession` (`useSyncExternalStore` on an immutable snapshot).

```
RoomPage
  ├─ entry: checking | not-found | full | locked | unreachable | lobby
  └─ session: joining | waiting-approval | waiting | calling | ended
       ├─ SignalingClient  (WebSocket, typed send/receive, close events)
       ├─ LocalMedia       (stream, mode, notices, mediaState)
       └─ Map<peerId, PeerLink> (RTCPeerConnection + remote MediaStream + recovery per peer)
```

**Initiator rule (glare-free):** for every pair of participants, the participant with the lexicographically smaller participant ID is the **initiator**; the other is the **answerer**. Both sides compute this from the participant list, so no offer collision is possible regardless of join order. The initiator creates offers (including ICE-restart offers); the answerer waits for offers and can send `restart-request`. When a peer leaves, both sides destroy that PeerLink; when a new peer joins, both sides create a fresh link for the pair.

**Peer sync:** on `joined` and every `room-state`, `CallSession` diffs the admitted participant list against existing links:
- destroyed/removed peers → destroy link, remove stream/status, clear pending signals;
- new peers → create PeerLink with `role = self.id < peer.id ? "initiator" : "answerer"`, `iceServers`, local stream, and target-bound send callbacks (`sendOffer(sdp) → {type:"offer", to: peer.id, sdp}`, etc.); queue incoming signals per peer until the link exists (ICE server fetch is async), then flush;
- each link has a per-peer generation counter so late async work from a destroyed link is ignored; `onRemoteStream` stores `remoteStreams[peer.id]`, `onStatusChange` stores `peerStatuses[peer.id]`.

**Aggregate status:** with no remote peers, status is `connecting` (waiting screen). With remote peers: `connected` when every link is connected; `lost` when every link is lost; `interrupted` when any link is interrupted/lost (but not all lost); otherwise `connecting`. `retry()` retries every non-connected link (fetching ICE servers again if the initial fetch failed). The connection-lost overlay appears when status is `lost`; per-tile indicators can show reconnecting peers.

**Snapshot:** `phase`, aggregate `status`, `self` (`id`, `name`, `role`), `peers: PeerInfo[]` (admitted others, including roles/media/locks/chatBlocked), `peerStreams: Record<id, MediaStream>`, `peerStatuses: Record<id, CallStatus>`, `localStream`, `mediaState`, `settings: RoomSettings`, `waiting: WaitingInfo[]`, `chatMessages: ChatMessage[]`, `notice`, `prompt: { action: "ask-unmute" | "ask-camera-on"; byName: string; message: string } | null`, `audioLocked`, `videoLocked` (derived from own PeerInfo), `rejection`, `endedReason`, `endedMessage`.

**Moderation handling in CallSession:**
- `moderation` `mute` → disable local audio track immediately, update local `mediaState`; server room-state keeps it false. `camera-off` → disable local video track similarly. Show notice naming the moderator.
- `moderation` `ask-unmute` / `ask-camera-on` → set `prompt`; `acceptPrompt()` enables the matching local track (if acquired), sends `media-state`, clears prompt; `dismissPrompt()` clears it. The server has already cleared the lock, so the participant may also use their own toggle afterwards.
- Local toggle buttons are disabled while `audioLocked` (or no track), with a visible notice ("Muted by host" for a locked microphone; a forced camera-off shows a notice but no lock).
- Server `room-state` is authoritative for roles/settings/participants; client recomputes permissions and UI from `self.role` and target roles. All actions send a command; the server validates and returns `error` (shown as a transient notice/banner) on failure.
- `removed` message → `finishEnded(reason, message)` with reasons `kicked` / `meeting-ended` / `waiting-rejected`; socket close afterward is ignored because the session is already finished. The host's `endedMessage` for `meeting-ended` with `byId === self.id` reads as ending it themselves.
- `waiting` message → phase `waiting-approval`; `leave()` from that phase still sends `leave` and closes with `1000`.
- `chat` message → append to `chatMessages` (cap at 200 most recent for memory); composer disabled when `!settings.chatEnabled` or own `chatBlocked`; server rejects with `chat-disabled` / `chat-blocked` and the error surfaces as a notice.

**Signaling socket loss while joined/waiting:** unexpected close stops local media, destroys all links, and shows the ended screen with "Connection lost" plus Rejoin/Home (unless a `removed` event already finished the session with a moderation reason). Automatic reconnect remains out of scope; Rejoin performs a fresh lobby join.

**Media handling (`media.ts`):** unchanged acquisition fallback video+audio → audio-only → receive-only, secure-context check, notices, `setTrackEnabled`, `stopAllTracks`, initial `media-state` sent immediately after admission. Local preview always muted; remote videos `playsInline` with "Tap to enable audio" fallback on rejected `play()`. `main.tsx` omits `<StrictMode>`.

### D8. Page states and UI flow

**Landing (`/`)**: unchanged behavior; creating a meeting stores the returned `hostToken` in `sessionStorage` before navigating to `/room/<roomId>`. Join input accepts invite links and room codes.

**Room page (`/room/:roomId`)** top-level states:

| State | Trigger | Screen |
|---|---|---|
| `checking` | mount | spinner |
| `not-found` | `GET` 404, join rejected `room-not-found`, or `meeting-ended`/host ended | "Meeting not found" (or ended screen for participants) + Home / New meeting |
| `full` | early check `full` (only when optional cap configured) or join rejected `room-full` | "Meeting is full" (mentions configured limit) + Home / New meeting |
| `locked` | join rejected `room-locked` | "Meeting is locked" + Home / New meeting |
| `unreachable` | GET/network failure | error + Retry / Home |
| `lobby` | room exists | name input, local preview, notices, link + copy, Join, Leave |
| `joining` | session created awaiting admission | spinner |
| `waiting-approval` | server sent `waiting` | "Waiting for the host to let you in", name, local preview, Leave; no peer media until admitted |
| `waiting` | admitted, no remote peers | waiting screen with share link + copy, local preview, controls; host/co-hosts also see participant/settings/waiting-list/chat side panels when relevant |
| `calling` | admitted, ≥1 remote peer | responsive group tile grid + participant list + settings/waiting/chat panels + status pill/overlay + control bar |
| `ended` | Leave, unexpected close, kicked, meeting ended, waiting rejected | Ended screen with reason-specific copy; Rejoin only for `left` / `connection-lost`, Home always |

- **Join rejections** stop local media and switch to `full` / `not-found` / `locked`; `invalid-name` returns to the lobby with a message. `room-full` and `room-locked` are authoritative join rejections (not just advisory GET).
- **Waiting room panel:** host/co-host see each waiting visitor's name with "Admit <name>" and "Reject <name>" buttons; a count/badge shows pending visitors. Rejecting a waiter shows them a declined ended screen. Non-moderators never receive the waiting list.
- **Participant list:** every admitted participant appears with display name, "You" tag where applicable, role badge (`Host` / `Co-host`), muted/camera-off/chat-blocked indicators. Moderators see only the actions their role permits on each target:
  - Mute / Ask to unmute (label depends on target lock state) — accessible names like "Mute Grace" / "Ask Grace to unmute".
  - Turn off camera / Ask to turn on camera — "Turn off Grace's camera" / "Ask Grace to turn on camera".
  - Block chat / Unblock chat — "Block Grace's chat" / "Unblock Grace's chat".
  - Make co-host / Remove co-host — host only, target non-host.
  - Remove from meeting — host can target any non-self; co-host only regular participants.
- **Meeting settings (host/co-host):** toggles for "Lock meeting" / "Unlock meeting", "Waiting room" (`aria-pressed`), "Disable chat" / "Enable chat"; host-only "Mute all" and "End meeting for everyone". Settings visible to moderators only; regular participants see status badges/notices (locked/waiting room state in share area; chat disabled state in composer).
- **Call tiles:** group grid auto-fits remote tiles plus local preview (responsive; side-by-side/stacked as space allows). Each tile shows name, role badge, camera-off placeholder with initial, muted indicator; local tile muted/mirrored/tagged "You". Tiles for peers currently reconnecting can show a subtle "Reconnecting…" note; the lost overlay with Retry/Leave appears when all remote links are lost.
- **Control bar:** local mic/camera toggles (disabled when no track or device locked by a moderator), Leave; accessible names flip with state as before. In the waiting/solo view, Leave acts as before (ends session/ended screen). Note: existing product returns to ended screen with Rejoin after Leave.
- **Moderation prompts/notices:** a targeted "ask to unmute/on" shows a prompt with the moderator's name and action buttons ("Unmute", "Turn on camera") plus "Dismiss"; forced mute/camera-off shows a notice and disables the matching toggle until asked. Transient notices (`role="status"`) announce participants joining/leaving, chat blocks, locks, co-host changes, and command errors; they can be dismissed.
- **Chat panel:** accessible region labelled "Chat" with message list (sender name + text), composer labelled "Message" with Send button, empty state, disabled state with explanation when chat is disabled or the user is blocked. Messages from others and own echoed messages appear in order; panel is available in waiting/calling, hidden in lobby/waiting-approval. Chat history starts empty on join.
- **Ended screen:** reason-specific titles/bodies for `left`, `connection-lost`, `kicked` ("You were removed from the meeting" + moderator name), `meeting-ended` ("The host ended the meeting for everyone" / "You ended the meeting for everyone"), `waiting-rejected` ("Your join request was declined"). Rejoin shown only for `left` / `connection-lost`; Home for all.
- **Styling/a11y:** extend single dark-theme `styles.css` with panels/drawers responsive at ≤820 px / ≤600 px, 375 px layout without horizontal overflow, focus-visible rings, `role="status"` notices, `role="alert"` for lost overlay/prompts where appropriate, and semantic buttons/labels for every control.

### D9. Testing strategy

- **Server unit tests (Vitest):** room ID/host token shape and uniqueness, defaults (`waitingRoomEnabled=false`, `locked=false`, `chatEnabled=true`), unlimited admission by default, optional `MAX_PARTICIPANTS` override, host token admission, host transfer/promotion/reclaim, lock/waiting/chat toggles, join admission order, grace-period expiry with waiters cleanup, ICE-server config.
- **Server integration tests (Vitest, real `ws` clients on ephemeral port):**
  - multi-participant admission (three or more with default unlimited config); optional cap `room-full`; `room-locked`; host token host role; guest role participant; promotion when a guest joins an empty room;
  - waiting room: `waiting` reply, moderator waiting list, non-moderators receive no waiting list, admit (existing participants get room-state, newcomer joins media), reject (removed + 4005), waiting-room disabled auto-admits all waiters in arrival order regardless of lock (or rejects overflow with `room-full` when optional cap is full), waiter leave/abrupt close cleanup, expired room notifies waiters;
  - targeted offer/answer/ICE/restart-request routing between mesh peers, unknown target errors/drops, no cross-room leakage, room-state broadcasts on media-state;
  - moderation permissions: host can mute/ask-unmute/camera-off/ask-camera-on/kick/block-chat co-host and participants; co-host can only moderate regular participants; co-host/host/participant forbidden commands → `permission-denied`; host-only `set-cohost`, `mute-all`, `end-meeting`; the audio lock prevents target re-enabling audio until ask clears it; camera-off does not lock video (only the target can re-enable their own camera); mute-all mutes all non-host; co-host grant/revoke reflected in room-state; kick removes + 4006; end-meeting removes room + 4007 to everyone + later join not found; host leave promotes co-host/participant; original host token reclaims host;
  - chat: broadcast to all admitted including sender, disabled → `chat-disabled`, blocked → `chat-blocked`, unblock works, empty/overlong → invalid-message, no history for late joiner;
  - existing validation, origin, heartbeat, malformed/oversized tests updated for new protocol.
- **Client unit tests (Vitest + Testing Library):** protocol parser for every new message/role/error; host-token storage helpers; `CallSession` mesh sync (multiple PeerLinks, initiator rule based on IDs, per-peer streams/statuses, removal, retry all), moderation event handling (forced mute/camera-off disables tracks, asks set prompt, accept enables + sends media-state), chat send/receive, waiting phase, removed/ended reasons, room-state settings/roles; permissions helper matrix; component tests for ParticipantList actions visibility, MeetingSettings toggles, WaitingList, ChatPanel states, WaitingApproval, moderation prompt, EndedScreen reasons, CallView multi-tile; RoomPage integration for waiting-approval, locked/full/ended reasons, host-token join.
- **E2E (Playwright, Chromium, fake media; a separate run with low `MAX_PARTICIPANTS` covers the optional cap):**
  1. Existing two-party call/toggles/leave/rejoin still pass with mesh protocol.
  2. Unlimited default: host plus at least two guests (three admitted participants with no cap configured) each see tiles for all others and media flows pairwise.
  3. Host starts meeting; guest joins; host sees participant list; guest cannot see host-only/moderation actions when not permitted.
  4. Host mutes guest → guest mic disabled/muted by host; guest cannot unmute until host asks; ask to unmute prompt → guest accepts → audio enabled. Host turns off guest camera → placeholder; ask camera on → guest accepts → video returns.
  5. Host promotes guest to co-host; third participant joins; co-host mutes/kicks/blocks chat on third; co-host cannot mute host, assign co-host, or end meeting (host-only controls absent and server rejects).
  6. Chat: participants exchange messages; host disables chat → composers disabled and send rejected; re-enable; host blocks guest chat → guest blocked while others chat; unblock.
  7. Waiting room: host enables waiting room; new guest waits; host/co-host admit one and reject another (declined screen); admitted guest connects.
  8. Lock meeting: host locks; new visitor sees locked; existing call unaffected; unlock allows join.
  9. Mute all mutes every non-host participant (including co-hosts); host remains unmuted.
  10. End meeting for everyone: host clicks → all participants/waiters see ended screen, link later shows not found.
  11. Optional capacity (server started with low `MAX_PARTICIPANTS`): fill cap → next visitor sees "Meeting is full" while call stays connected.
  12. Responsive/no-overflow/focus check updated for side panels on 375×667 and 1440×900.
- **Manual verification before calling it done:** deployed three-plus devices on different networks (one cellular), checking audio/video, moderation controls, waiting room, chat, refresh/rejoin, and TURN if configured.

### D10. Deployment and operations

- **Client (Vercel / Netlify / Cloudflare Pages):** root directory `client/`, build `npm run build`, output `dist/`, SPA fallback rewrite to `/index.html` (checked-in `client/vercel.json` and root `vercel.json` for Vercel), env `VITE_SERVER_URL=https://<server-host>` (and optionally `VITE_APP_NAME`). `VITE_*` is baked at build time; redeploy after changing.
- **Server (Render Web Service / Railway / Fly.io):** root directory `server/`, build `npm ci && npm run build`, start `npm start`, health check `/health`, env `ALLOWED_ORIGINS=https://<client-host>`, optional `MAX_PARTICIPANTS`, TURN vars. Must be a long-lived process with WebSockets enabled, single instance.
- HTTPS is mandatory end to end; camera/mic will not work on plain HTTP outside localhost.
- **Rollback:** stateless deploys; roll back by redeploying the previous client/server build. Rooms live in memory, so a server rollback/restart simply ends active rooms (participants see the ended/rejoin flow or "Meeting not found").
- README documents local setup, env vars, moderation behavior/limits, test commands, and deployment runbook.

## Risks / Trade-offs

- **[Full-mesh bandwidth grows quadratically]** → no fixed participant cap is imposed by default per product requirement, and each client uploads its media once per peer while rendering grows linearly with tiles. The docs state the practical browser/network limits and that very large meetings require an SFU, which is out of scope; operators who want a hard ceiling can set optional `MAX_PARTICIPANTS`.
- **[Unauthenticated link access / host token]** → anyone with the link can join (unless locked/waiting room); host token is a bearer secret in the creator's tab. Display names are not unique. Kicks are not persistent bans; locked/waiting controls are the gate. Documented limitation.
- **[No TURN by default → some real networks fail to connect]** → TURN is fully supported through env config; per-peer connection-lost UI offers Retry/Leave.
- **[In-memory, single-instance rooms]** → restart loses rooms, chat history, and moderation state; cannot scale horizontally. Acceptable for anonymous ephemeral meetings; future work could move rooms to Redis.
- **[Free-tier cold starts / idle spin-down]** → first request after idle can be slow; client shows pending states; README suggests always-on instance.
- **[Grace period keeps ended/left rooms reachable for 10 minutes]** → intentional for refresh/rejoin; configurable via `ROOM_GRACE_MS`. `end-meeting` deletes immediately.
- **[Moderation asks can be ignored]** → by design: forced mute/camera-off uses server locks; ask-unmute/ask-camera-on only prompts and clears the lock. Moderators can force again or remove the participant.
- **[Chat spam/abuse]** → message length limit and 64 KiB frame limit; no rate limiter in this version; no chat persistence. Noted for future hardening.
- **[Browser quirks: iOS Safari autoplay/playsInline, permission prompts]** → muted local preview, `playsInline`, `play()` rejection fallback, receive-only fallback. E2E runs on Chromium; manual device checks cover Safari/Firefox.
- **[Signaling frame floods]** → validated schemas, 64 KiB application limit, 256 KiB hard cap, per-IP creation limit; no per-socket message rate limit in this version.

## Migration Plan

This revision extends the existing implementation; no external data migration. Suggested implementation order (detailed in `tasks.md`, groups 9–14):

1. Server protocol/config/room-registry changes: roles, host token, unlimited admission by default with optional operator cap, waiting list, settings, chat, moderation primitives.
2. Server WebSocket integration: admission/waiting, targeted mesh relay, room-state broadcasts, moderation commands/permissions, chat, kick/end, host transfer, heartbeat cleanup; tests.
3. Client protocol + call engine: mesh `CallSession` with per-peer links, room-state sync, host token storage, moderation prompts/actions, chat, waiting/removed states; tests.
4. Client UI: participant list, meeting settings, waiting list, waiting approval, chat panel, moderation prompts, multi-tile call view, ended/locked/full screens, responsive CSS; tests.
5. E2E updates and new moderation/waiting/chat/end/lock/capacity/responsive specs.
6. Docs/env examples and final automated gate; manual real-device verification if deployable.

## Open Questions

- Final product name/branding and copy (implementation uses a neutral working title with `VITE_APP_NAME`).
- Which TURN provider (or self-hosted coturn) to use beyond STUN-only; only changes env values.
- Whether an SFU for large-scale calls, accounts, or persistent moderation come next; each would be a separate change.
