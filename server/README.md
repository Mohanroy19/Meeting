# Meeting server

HTTP API + WebSocket signaling service for the browser meeting app. It runs multi-party full-mesh meetings: participants connect directly to each other with WebRTC and this server only relays signaling, chat, presence, room state, and moderation commands. Media never passes through this server. Rooms live in memory — there is no database.

There is **no fixed participant cap by default**. Full-mesh WebRTC cost grows with every added peer (each browser uploads its media once per peer), so "unlimited" means no application-level seat limit, not a scalability guarantee. Operators who want a hard ceiling can set the optional `MAX_PARTICIPANTS` environment variable.

## Requirements

- Node.js 20 or newer to run the compiled server (`npm start`). For development and tests, Node 24 LTS (24.15 or newer) is recommended; Vitest 5's engine range also covers Node 22.12+ and 26+. Verified on Node 25.2.1, where npm prints non-fatal `EBADENGINE` warnings for dev tooling.
- npm

## Commands

```bash
npm install        # install dependencies
npm run dev        # start with file watching via tsx (default port 3001)
npm run build      # type-check and compile src/ to dist/
npm start          # run the compiled server (node dist/index.js)
npm test           # run unit and integration tests with Vitest
npm run test:watch # run tests in watch mode
```

The server reads configuration from environment variables (see below). With no variables set it listens on port `3001` and accepts browser connections from `http://localhost:5173`.

To run with an env file: `node --env-file=.env dist/index.js` (after `npm run build`), or set variables in your shell / hosting dashboard.

## Environment variables

Defined in `src/config.ts` and listed with defaults in `.env.example`. Invalid values stop the server at startup with a `Configuration error: ...` message.

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3001` | Port for the HTTP API and WebSocket server. `0` picks a free port. |
| `ALLOWED_ORIGINS` | `http://localhost:5173` | Comma-separated exact browser origins allowed for CORS and WebSocket upgrades. Entries are normalized to their origin (a trailing slash is fine; paths are rejected). |
| `ROOM_GRACE_MS` | `600000` | How long an empty room (zero admitted participants) stays joinable before removal (10 minutes). While at least one participant is admitted a room never expires; waiting visitors do not keep a room alive. |
| `MAX_ROOMS` | `5000` | Hard cap on rooms held in memory. Creation beyond the cap returns `503`. |
| `ROOM_CREATE_LIMIT_PER_MINUTE` | `60` | Per-IP fixed-window limit on room creation. Exceeding it returns `429`. |
| `MAX_PARTICIPANTS` | unset (unlimited) | Optional admitted-participant cap per room. Unset, empty, or `0` means no fixed cap. Otherwise must be an integer between `2` and `10000`. Applies to every join, including host-token holders. The waiting list has no cap. |
| `STUN_URLS` | `stun:stun.l.google.com:19302` | Comma-separated STUN URLs (`stun:` or `stuns:`) returned to browsers. |
| `TURN_URLS` | unset | Comma-separated TURN URLs (`turn:` or `turns:`). Must be set together with the two credentials below to enable TURN. |
| `TURN_USERNAME` | unset | TURN credential username. |
| `TURN_CREDENTIAL` | unset | TURN credential password. |

TURN is all-or-nothing: setting any of `TURN_URLS`, `TURN_USERNAME`, or `TURN_CREDENTIAL` without the other two is a startup error. When all three are present, `/api/ice-servers` includes the TURN entry.

## REST API

All responses are JSON with `Cache-Control: no-store`. CORS headers (`Access-Control-Allow-Origin`, `Vary: Origin`) are emitted only when the request's `Origin` is listed in `ALLOWED_ORIGINS`; `OPTIONS` preflight requests are answered with `204`.

### `GET /health`

Liveness probe used by hosting platforms.

```json
200 { "status": "ok" }
```

### `POST /api/rooms`

Creates an empty room with a random 128-bit identifier (`randomBytes(16).toString("base64url")`, 22 URL-safe characters) and a random 128-bit `hostToken` (same encoding). Defaults: unlocked, waiting room disabled, chat enabled, unlimited admitted participants unless `MAX_PARTICIPANTS` is configured. Starts the room's grace-period expiry timer.

| Status | Body | When |
|---|---|---|
| `201` | `{ "roomId": "<22 chars>", "hostToken": "<22 chars>" }` | Room created |
| `429` | `{ "error": "rate-limited" }` | Per-IP creation limit exceeded for the current one-minute window |
| `503` | `{ "error": "capacity" }` | `MAX_ROOMS` rooms already exist |

The `hostToken` is returned only here. The client stores it in `sessionStorage` (`meeting:hostToken:<roomId>`) and sends it with `join` to claim the host role. It is never exposed by any other endpoint or signaling message.

The client IP is taken from the first `X-Forwarded-For` entry when present (hosting proxies), otherwise from the socket address.

### `GET /api/rooms/:roomId`

Room availability check used when a room page loads. Does not expose names or the host token.

| Status | Body |
|---|---|
| `200` | `{ "roomId": "...", "participantCount": 0, "maxParticipants": null, "full": false, "locked": false, "waitingRoomEnabled": false }` |
| `404` | `{ "error": "room-not-found" }` |

`maxParticipants` is `null` and `full` is always `false` when no cap is configured. `full`, `locked`, and `waitingRoomEnabled` are advisory: WebSocket admission is authoritative because a room can change between this request and joining (and a valid host token bypasses lock and waiting room). Unknown paths return `404 { "error": "not-found" }`.

### `GET /api/ice-servers`

ICE server list for `RTCPeerConnection`, built from `STUN_URLS` plus TURN when configured.

```json
200 {
  "iceServers": [
    { "urls": ["stun:stun.l.google.com:19302"] },
    { "urls": ["turn:turn.example.com:3478"], "username": "alice", "credential": "s3cret" }
  ]
}
```

Credentials stay in server environment variables and are never baked into the client bundle.

## WebSocket signaling

Endpoint: `ws(s)://<server>/ws` (same host and port as the REST API). One JSON object per text frame; every frame is validated with zod and unknown keys are stripped.

### Upgrade rules

- The HTTP `upgrade` request path must be `/ws`; any other path gets `404` before upgrading.
- The request must carry an `Origin` header that exactly matches an entry in `ALLOWED_ORIGINS`; a missing or unlisted origin gets `403` before upgrading. Non-browser clients must send an allowed `Origin` header.
- The WebSocket server is configured with `maxPayload` 256 KiB as a hard backstop.

### Roles

| Role | How it is assigned |
|---|---|
| `host` | The admitted participant whose `join` carried the room's valid `hostToken`. If a host-token holder joins while another host exists, the newcomer becomes host and the previous host is demoted to `co-host`. If the room has no host when someone is admitted, the earliest-admitted participant is promoted (the first guest in an empty room becomes host). The original token stays valid so the creator can reclaim host on a later join. |
| `co-host` | Granted or revoked by the host with `set-cohost`. A demoted previous host becomes a co-host. |
| `participant` | Everyone else. |

Exactly one host exists whenever a room has at least one admitted participant. When the host leaves or disconnects, the earliest-admitted co-host is promoted, otherwise the earliest-admitted participant. Client-supplied role fields are ignored (the `join` schema has none).

### Client → server messages

| `type` | Fields | Who may send | Notes |
|---|---|---|---|
| `join` | `roomId`, `name`, optional `hostToken` | Anyone (first valid message) | `name` is trimmed and measured in Unicode code points (1–40). Waiters may not `join` again. |
| `leave` | — | Admitted participant or waiter | Graceful departure; the server closes with `1000`. |
| `offer` / `answer` | `to`, `sdp` | Admitted | Targeted to another admitted participant in the same room; relayed as `{ type, from, sdp }`. Unknown or self `to` → `participant-not-found`. |
| `ice-candidate` | `to`, `candidate: { candidate, sdpMid, sdpMLineIndex, usernameFragment? }` | Admitted | Targeted; relayed as `{ type, from, candidate }`. Unknown or self `to` is dropped silently. `sdpMid` and `sdpMLineIndex` may be `null`. |
| `restart-request` | `to` | Admitted | Targeted; relayed as `{ type, from }`. Unknown or self `to` → `participant-not-found`. |
| `media-state` | `audioEnabled`, `videoEnabled` | Admitted | Stored on the participant; re-enabling a locked audio/video device is refused (kept `false`). Broadcasts `room-state`. |
| `chat` | `text` | Admitted, chat enabled, not blocked | 1–2000 characters after trimming (Unicode code points). Broadcast to all admitted participants including the sender. |
| `participant-mute` | `participantId` | Host / co-host (per target rules) | Forces audio off and sets `audioLocked`: target must stay muted until `participant-ask-unmute`. |
| `participant-ask-unmute` | `participantId` | Host / co-host (per target rules) | Clears `audioLocked` and sends the target an `ask-unmute` prompt; never enables audio on the target's behalf. |
| `participant-camera-off` | `participantId` | Host / co-host (per target rules) | Forces video off **without locking it** (`videoLocked` stays `false`): only the target can turn their camera back on, at any time, with their own toggle. |
| `participant-ask-camera-on` | `participantId` | Host / co-host (per target rules) | Sends the target an `ask-camera-on` prompt; never enables the camera on the target's behalf. |
| `mute-all` | — | Host only | Force-mutes and locks every other admitted participant, including co-hosts; the host is unaffected. |
| `set-cohost` | `participantId`, `enabled` | Host only | Grants/revokes co-host for any admitted non-self target. Self, unknown, or host target → `participant-not-found`. |
| `participant-chat-block` | `participantId`, `blocked` | Host / co-host (per target rules) | Blocks/unblocks the target's chat. Blocked users still receive messages (read-only). Persists across global chat toggles and role changes while in the room; resets on leave/kick. |
| `kick` | `participantId` | Host / co-host (per target rules) | Removes the target: `removed { reason: "kicked", byId, byName }` then close `4006`. Not a persistent ban. |
| `lock` | `locked` | Host / co-host | Locks/unlocks the meeting. Non-host joins are rejected with `room-locked`; a valid host token bypasses; current participants and waiters are unaffected. |
| `waiting-room` | `enabled` | Host / co-host | Enables/disables the waiting room. Disabling auto-admits every waiter in arrival order regardless of lock; if the optional cap fills, the remaining waiters get `error room-full` and close `4002`. |
| `admit` | `waitingId` | Host / co-host | Admits a waiter on the same socket (`joined` sent to them, `room-state` to everyone else). Missing waiter → `waiting-not-found`; optional cap full → `room-full` and the waiter stays waiting. |
| `reject` | `waitingId` | Host / co-host | Sends the waiter `removed { reason: "waiting-rejected", byId, byName }` and closes `4005`. |
| `chat-enabled` | `enabled` | Host / co-host | Disables/enables chat for everyone. |
| `end-meeting` | — | Host only | Deletes the room immediately; every admitted participant and waiter gets `removed { reason: "meeting-ended", byId, byName }` and close `4007`. Later joins get `room-not-found`. |

### Server → client messages

| `type` | Fields |
|---|---|
| `joined` | `roomId`, `self: { id, name, role }`, `participants: PeerInfo[]` (all admitted, including self), `settings: { locked, waitingRoomEnabled, chatEnabled }`, `waiting: { id, name }[]` (non-empty only for hosts/co-hosts) |
| `room-state` | `self`, `participants`, `settings`, `waiting` (same shape as `joined` without `roomId`) |
| `waiting` | `roomId`, `self: { id, name }` (the waiting visitor; no peer media until admitted) |
| `offer` / `answer` | `from`, `sdp` |
| `ice-candidate` | `from`, `candidate` |
| `restart-request` | `from` |
| `chat` | `message: { id, from, name, text, sentAt }` |
| `moderation` | `action: "mute" \| "ask-unmute" \| "camera-off" \| "ask-camera-on" \| "chat-blocked" \| "chat-unblocked"`, `byName`, optional `message` |
| `removed` | `reason: "kicked" \| "meeting-ended" \| "waiting-rejected"`, `byId`, `byName` |
| `error` | `code`, `message` |

```ts
type MediaState = { audioEnabled: boolean; videoEnabled: boolean };
type SelfInfo = { id: string; name: string; role: "host" | "co-host" | "participant" };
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

`mediaState` starts as both `true` when a participant is admitted; the client sends its actual initial `media-state` immediately after `joined`. The host token is never included in any server message.

### Admission, waiting, and state rules

- **Join admission order:** (1) the room must exist (`room-not-found`) and the name must be valid (`invalid-name`); (2) if `MAX_PARTICIPANTS` is configured and the room is full, reject with `room-full` (this applies to host-token holders too); (3) a valid `hostToken` bypasses lock and waiting room, otherwise a locked room rejects with `room-locked`; (4) if the waiting room is enabled, add a `Waiter`, reply `waiting`, and notify moderators via `room-state`; (5) otherwise admit immediately with the role rules above, cancel expiry, send `joined` to the newcomer (full snapshot for their view), and broadcast `room-state` to the existing admitted participants (excluding the newcomer).
- **State broadcasts:** any change to admitted participants, roles, media state, locks, chat-block flags, room settings, or the waiting list sends a fresh `room-state` snapshot to every admitted participant, including the actor. Parse failures in `joined`/`room-state` are the client's bug; the server trusts its own snapshots.
- **Waiters:** after `waiting`, a connection may only send `leave`; any other valid message gets `error` `not-joined` and the connection stays open. Waiters are heartbeat-tracked; an abrupt close removes them and refreshes moderators' `room-state`. Admission sends `joined` on the same socket with the same participant id and excludes that socket from the broadcast to existing participants. If an empty room's grace period expires while waiters remain, each waiter gets `error` `room-not-found` and close `4001`.
- **Join failures:** the server sends `error` with `room-not-found` / `room-full` / `invalid-name` / `room-locked`, then closes with `4001` / `4002` / `4003` / `4004`. The room is checked before the name.
- **Valid non-`join` message before admission:** answered with `error` `not-joined` and dropped; the connection stays open and may still send a valid `join`.
- **Malformed, invalid, or unrecognized frames:** `error` `invalid-message`; if the sender has not completed a valid join (and is not waiting), the connection is closed with `4000`. A second `join` from an admitted participant gets `invalid-message`. Rejected commands never change room state.
- **Presence scope:** relays and broadcasts go only to admitted participants of the same room (plus the targeted waiter/participant for moderation removals). Nothing is ever relayed between different rooms.

### Permission matrix for moderation

Checked server-side against the actor's current role and the target before any state change:

| Command | Host | Co-host | Participant |
|---|---|---|---|
| Target actions (`participant-mute`, `participant-ask-unmute`, `participant-camera-off`, `participant-ask-camera-on`, `participant-chat-block`, `kick`) | Any admitted non-self participant, including co-hosts | Only admitted `participant`-role targets | Denied |
| `set-cohost`, `mute-all`, `end-meeting` | Allowed | Denied | Denied |
| `lock`, `waiting-room`, `admit`, `reject`, `chat-enabled` | Allowed | Allowed | Denied |

Error precedence: a `participant`-role actor sending a targeted action gets `permission-denied` first; then a self/unknown target gets `participant-not-found`; then a co-host targeting the host or another co-host gets `permission-denied`. Host-only commands check the host role first (`permission-denied`); `set-cohost` with a self/unknown/host target gets `participant-not-found`. Moderator-only settings/admit/reject check the role first (`permission-denied`); a missing waiter gets `waiting-not-found`; admitting at the optional cap gets `room-full`.

### Moderation and lock behavior

- A forced mute/camera-off sets the authoritative `mediaState` flag to `false` and the matching lock flag to `true`, broadcasts `room-state`, then sends the target a targeted `moderation` event (`message` is e.g. `` `${byName} muted you` ``) so the target disables its track immediately.
- While a device flag is locked, a `media-state` requesting that device on is refused: the server keeps it `false` (and broadcasts the refused `room-state`).
- `participant-ask-unmute` / `participant-ask-camera-on` clear the lock, broadcast `room-state`, then send the target an `ask-unmute` / `ask-camera-on` prompt naming the moderator. Accepting is up to the target's client, which then sends a normal `media-state`. The unlocked participant can also use their own toggle afterwards.
- `mute-all` force-mutes and locks every other admitted participant, including co-hosts; the host is never affected.
- Moderator state changes broadcast `room-state` before the targeted `moderation` event is sent to the target.

### Chat rules

- Messages are broadcast to every admitted participant, including the sender, as `{ type: "chat", message }`. Chat is not stored: late joiners receive no history.
- Error precedence: `chat-disabled` (global setting off) → `chat-blocked` (sender blocked) → `invalid-message` (empty after trimming or over 2000 code points).
- Blocked participants remain able to read messages. The `chatBlocked` flag survives global chat toggles and role changes while the participant stays in the room, and resets when they leave or are kicked (or if they leave and rejoin).

### Removal and host transitions

- `kick`: the target is removed from the room and receives `removed { reason: "kicked", byId, byName }`, then the socket closes with `4006`. Remaining participants receive `room-state`. A kicked user is not banned and may rejoin if room rules allow (locked/waiting/capacity permitting); removed sessions' locks and chat blocks do not follow them.
- `end-meeting`: the host's command deletes the room immediately. Every admitted participant (including the host, whose copy has `byId === self.id`) and every waiter gets `removed { reason: "meeting-ended", byId, byName }` and is closed with `4007`.
- `leave`/disconnect of the host with admitted others remaining promotes the earliest co-host, else the earliest participant, and broadcasts `room-state`.
- When the last admitted participant leaves, the room returns to its grace-period expiry timer. Waiters do not keep it alive.

### Relay routing

- `offer`, `answer`, `restart-request`: a missing, self, or non-admitted `to` target gets `error` `participant-not-found` (nothing is relayed).
- `ice-candidate`: a missing, self, or non-admitted `to` target is silently dropped (no error, sender stays connected).

### Error codes

| Code | Default message | When |
|---|---|---|
| `room-not-found` | Meeting not found | `join` for a room that does not exist (or has expired); also sent to waiters when their room expires |
| `room-full` | Meeting is full | `join`, `admit`, or waiting-room auto-admission when the optional `MAX_PARTICIPANTS` cap is reached |
| `room-locked` | Meeting is locked | Non-host `join` while the meeting is locked |
| `invalid-name` | Display name must be between 1 and 40 characters | `join` with a blank or over-long name |
| `not-joined` | Join a room before sending signaling messages | Valid non-`join` message before admission, or a waiter sending anything other than `leave` |
| `participant-not-found` | Participant not found | Self/unknown target of a moderation command; unknown/self target of `offer`/`answer`/`restart-request`; `set-cohost` with self/unknown/host target |
| `waiting-not-found` | Waiting visitor not found | `admit`/`reject` for a waiting id that is not in the waiting list |
| `permission-denied` | You do not have permission to do that | Role not allowed for the command; co-host targeting host/co-host |
| `chat-disabled` | Chat is disabled | `chat` sent while chat is disabled globally |
| `chat-blocked` | Chat is blocked for you | `chat` sent while the sender is blocked |
| `invalid-message` | Invalid signaling message | Malformed JSON, binary frame, unknown `type`, schema failure, repeated `join`, or invalid chat text |
| `message-too-large` | Signaling message exceeds the 64 KiB limit | Text frame larger than 64 KiB |

### Close codes

| Code | Meaning |
|---|---|
| `1000` | Explicit `leave` (reason `Left`) by an admitted participant or waiter. |
| `1009` | Frame exceeded the 256 KiB WebSocket hard limit; the socket is closed and the participant/waiter cleaned up. |
| `4000` | First valid frame was not a valid `join` (malformed JSON, binary, unknown type, schema failure, or oversized first frame). Error `invalid-message` or `message-too-large` is sent first. |
| `4001` | Join rejected: room not found (after `error` `room-not-found`); also sent to waiters when their room expires. |
| `4002` | Join/admission rejected: optional capacity full (after `error` `room-full`); also used for waiters overflowing when the waiting room is disabled at capacity. |
| `4003` | Join rejected: invalid name (after `error` `invalid-name`). |
| `4004` | Join rejected: room locked (after `error` `room-locked`). |
| `4005` | Waiting visitor rejected by a moderator (after `removed` `waiting-rejected`). |
| `4006` | Participant kicked (after `removed` `kicked`). |
| `4007` | Meeting ended for everyone by the host (after `removed` `meeting-ended`). |

### Size limits

- **64 KiB (`65536` bytes) application limit:** checked on the raw frame before parsing. Frames over the limit are answered with `error` `message-too-large` and never parsed or relayed; an admitted participant or waiter stays connected, while an unadmitted connection is closed with `4000`.
- **256 KiB (`262144` bytes) hard limit:** configured on `WebSocketServer` (`maxPayload`). Bigger frames close the socket with `1009`; the participant or waiter is cleaned up and the remaining participants receive `room-state`.

### Heartbeat and departure

- The server pings every 10 seconds (`heartbeatIntervalMs` in config, injectable for tests). A socket that has not sent a pong since the previous ping is terminated, so dead connections are detected in at most about 20 seconds — within the 30-second cleanup requirement. Browsers answer pings automatically. Both admitted participants and waiting visitors are tracked.
- One idempotent cleanup path handles explicit `leave`, socket `close`, socket `error`, and heartbeat termination: the participant or waiter is removed, role/host transfer and `room-state` broadcasts run for remaining admitted participants, and an emptied room (zero admitted participants) returns to its grace-period expiry timer. A removed participant receives no further room events.
- Signaling state is in memory only: restarting the server drops all rooms and connections. Clients re-check the room and show "Meeting not found" when that happens.

## Project layout

```
server/
  src/
    index.ts     bootstrap: load config, start HTTP+WS server, handle shutdown
    server.ts    createServer(config) factory (testable, ephemeral ports)
    http.ts      REST routes and CORS
    ws.ts        WebSocket upgrade handling, connection lifecycle, routing, moderation
    rooms.ts     in-memory RoomRegistry (rooms, roles, waiting list, chat, grace expiry, rate limits)
    protocol.ts  zod schemas, message types, error and close codes, size limits
    config.ts    environment parsing and validation, ICE server building
  test/          Vitest unit and integration suites
```
